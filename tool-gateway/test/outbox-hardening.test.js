import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

import { createToolBillingOutbox } from '../src/billing-outbox.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function entry(id) {
  return {
    action: 'settle',
    billingId: id,
    tool: 'web_search',
    units: 1,
  };
}

async function createTempOutboxDir() {
  const dir = await mkdtemp(join(tmpdir(), 'tool-billing-outbox-hardening-'));
  return {
    dir,
    path: join(dir, 'outbox.json'),
    deadLetterPath: join(dir, 'outbox.dead-letter.json'),
  };
}

test('an in-flight network flush never blocks a concurrent enqueue from reaching disk', async () => {
  const { dir, path } = await createTempOutboxDir();
  const requestStarted = deferred();
  const releaseRequest = deferred();
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxRetryMs: 1000,
  }, {
    billingClient: {
      async settle() {
        requestStarted.resolve();
        await releaseRequest.promise;
        return { cost: 25, status: 'settled' };
      },
    },
  });

  try {
    await outbox.enqueue(entry('tb_network_in_flight'));
    const flushing = outbox.flush();
    await requestStarted.promise;

    const enqueuing = outbox.enqueue(entry('tb_concurrent_enqueue'));
    const persistedBeforeNetworkFinished = await Promise.race([
      enqueuing.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 50)),
    ]);

    releaseRequest.resolve();
    await Promise.all([flushing, enqueuing]);

    assert.equal(
      persistedBeforeNetworkFinished,
      true,
      'network I/O must run outside the persistence lock',
    );
  } finally {
    releaseRequest.resolve();
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('each outbox flush processes only the configured bounded batch', async () => {
  const { dir, path } = await createTempOutboxDir();
  const calls = [];
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxBatchSize: 2,
  }, {
    billingClient: {
      async settle(payload) {
        calls.push(payload.billingId);
        return { cost: 25, status: 'settled' };
      },
    },
  });

  try {
    for (let index = 1; index <= 5; index += 1) {
      await outbox.enqueue(entry(`tb_batch_${index}`));
    }

    const completed = await outbox.flush();

    assert.equal(completed, 2);
    assert.deepEqual(calls, ['tb_batch_1', 'tb_batch_2']);
    assert.deepEqual(
      (await outbox.snapshot()).map((value) => value.billingId),
      ['tb_batch_3', 'tb_batch_4', 'tb_batch_5'],
    );
  } finally {
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('permanent Portal 4xx moves a sanitized record to dead-letter and does not starve later work', async () => {
  const { dir, path, deadLetterPath } = await createTempOutboxDir();
  const calls = [];
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxDeadLetterPath: deadLetterPath,
    toolBillingOutboxBatchSize: 10,
  }, {
    billingClient: {
      async settle(payload) {
        calls.push(payload.billingId);
        if (payload.billingId === 'tb_permanent_4xx') {
          const error = new Error('HTTP 422 response-body=sk-sensitive-provider-text');
          error.status = 422;
          throw error;
        }
        return { cost: 25, status: 'settled' };
      },
    },
  });

  try {
    await outbox.enqueue(entry('tb_permanent_4xx'));
    await outbox.enqueue(entry('tb_after_dead_letter'));
    await outbox.flush();

    assert.deepEqual(calls, ['tb_permanent_4xx', 'tb_after_dead_letter']);
    assert.deepEqual(await outbox.snapshot(), []);

    const deadLetterText = await readFile(deadLetterPath, 'utf8');
    const deadLetters = JSON.parse(deadLetterText);
    assert.equal(deadLetters.length, 1);
    assert.deepEqual(
      {
        action: deadLetters[0].action,
        billingId: deadLetters[0].billingId,
        tool: deadLetters[0].tool,
        units: deadLetters[0].units,
      },
      entry('tb_permanent_4xx'),
    );
    assert.equal(deadLetterText.includes('sk-sensitive'), false);
    assert.equal(deadLetterText.includes('response-body'), false);
  } finally {
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a corrupted outbox is quarantined and gateway recovery continues with an empty active queue', async () => {
  const { dir, path } = await createTempOutboxDir();
  const corrupted = '{"action":"settle","billingId":';
  await writeFile(path, corrupted, 'utf8');
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxRetryMs: 1000,
  }, {
    billingClient: {},
  });

  try {
    await outbox.start();
    assert.deepEqual(await outbox.snapshot(), []);

    const files = await readdir(dir);
    const quarantined = [];
    for (const file of files) {
      if (file === basename(path)) {
        continue;
      }
      if (await readFile(join(dir, file), 'utf8') === corrupted) {
        quarantined.push(file);
      }
    }
    assert.equal(quarantined.length, 1, 'the exact damaged payload must be preserved outside the active path');

    await outbox.enqueue(entry('tb_after_corruption'));
    assert.deepEqual(
      JSON.parse(await readFile(path, 'utf8')).map((value) => value.billingId),
      ['tb_after_corruption'],
    );
  } finally {
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
