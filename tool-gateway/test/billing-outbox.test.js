import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

import { createToolBillingOutbox } from '../src/billing-outbox.js';

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('condition was not met before timeout');
}

test('outbox atomically persists only safe terminal fields and deduplicates action plus billing id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-billing-outbox-'));
  const path = join(dir, 'outbox.json');
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxRetryMs: 1000,
  }, {
    billingClient: {},
  });

  try {
    const unsafe = {
      action: 'settle',
      billingId: 'tb_safe',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer-must-not-be-written',
      internalSecret: 'portal-secret-must-not-be-written',
    };
    await outbox.enqueue(unsafe);
    await outbox.enqueue({ ...unsafe, units: 9 });
    await outbox.enqueue({ ...unsafe, action: 'review' });

    const persistedText = await readFile(path, 'utf8');
    const persisted = JSON.parse(persistedText);
    assert.deepEqual(persisted, [
      { action: 'settle', billingId: 'tb_safe', tool: 'web_search', units: 1 },
      { action: 'review', billingId: 'tb_safe', tool: 'web_search', units: 1 },
    ]);
    assert.equal(persistedText.includes('sk-customer'), false);
    assert.equal(persistedText.includes('portal-secret'), false);
    assert.deepEqual(await readdir(dir), [basename(path)]);
  } finally {
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('outbox restores at startup and retries terminal actions until Portal succeeds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-billing-outbox-'));
  const path = join(dir, 'outbox.json');
  const writer = createToolBillingOutbox({
    toolBillingOutboxPath: path,
    toolBillingOutboxRetryMs: 10,
  }, {
    billingClient: {},
  });

  try {
    await writer.enqueue({
      action: 'review',
      billingId: 'tb_restore',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-never-persist',
    });
    await writer.stop();

    let attempts = 0;
    const payloads = [];
    const restored = createToolBillingOutbox({
      toolBillingOutboxPath: path,
      toolBillingOutboxRetryMs: 10,
    }, {
      billingClient: {
        async review(payload) {
          attempts += 1;
          payloads.push(payload);
          if (attempts < 2) {
            throw new Error('Portal temporarily unavailable');
          }
          return { cost: 25, status: 'review_pending' };
        },
      },
    });

    await restored.start();
    await waitFor(async () => JSON.parse(await readFile(path, 'utf8')).length === 0);
    await restored.stop();

    assert.equal(attempts, 2);
    assert.deepEqual(payloads, [
      { billingId: 'tb_restore', tool: 'web_search', units: 1 },
      { billingId: 'tb_restore', tool: 'web_search', units: 1 },
    ]);
  } finally {
    await writer.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('outbox recovery never delays gateway startup while Portal is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-billing-outbox-'));
  const path = join(dir, 'outbox.json');
  const writer = createToolBillingOutbox({
    toolBillingOutboxPath: path,
  }, {
    billingClient: {},
  });

  try {
    await writer.enqueue({
      action: 'settle',
      billingId: 'tb_nonblocking_start',
      tool: 'web_search',
      units: 1,
    });
    let release;
    const restored = createToolBillingOutbox({
      toolBillingOutboxPath: path,
      toolBillingOutboxRetryMs: 1000,
    }, {
      billingClient: {
        async settle() {
          return new Promise((resolve) => {
            release = resolve;
          });
        },
      },
    });

    const started = Promise.race([
      restored.start().then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 25)),
    ]);
    assert.equal(await started, true);
    release({ cost: 25, status: 'settled' });
    await restored.stop();
  } finally {
    await writer.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('outbox rejects reserve records so customer credentials can never enter terminal storage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-billing-outbox-'));
  const path = join(dir, 'outbox.json');
  const outbox = createToolBillingOutbox({
    toolBillingOutboxPath: path,
  }, {
    billingClient: {},
  });

  try {
    await assert.rejects(
      () => outbox.enqueue({
        action: 'reserve',
        billingId: 'tb_reserve',
        tool: 'web_search',
        units: 1,
        apiKey: 'sk-customer',
      }),
      /terminal billing action/i,
    );
  } finally {
    await outbox.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
