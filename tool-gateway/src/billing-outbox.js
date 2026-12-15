import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname } from 'node:path';

const TERMINAL_ACTIONS = new Set(['settle', 'refund', 'review']);

function requiredText(value, name) {
  const text = String(value || '').trim();
  if (!text) {
    throw new Error(`${name} is required`);
  }
  return text;
}

function safeTerminalEntry(input = {}) {
  const action = String(input.action || '').trim();
  if (!TERMINAL_ACTIONS.has(action)) {
    throw new Error('outbox requires a terminal billing action');
  }
  const units = Number(input.units || 1);
  if (!Number.isFinite(units) || units <= 0) {
    throw new Error('units must be a positive number');
  }
  return {
    action,
    billingId: requiredText(input.billingId, 'billingId'),
    tool: requiredText(input.tool, 'tool'),
    units,
  };
}

function entryKey(entry) {
  return `${entry.action}\u0000${entry.billingId}`;
}

function retryDelay(config) {
  const value = Number(config.toolBillingOutboxRetryMs);
  return Number.isFinite(value) && value > 0 ? value : 5000;
}

function configuredBatchSize(config) {
  const value = Math.floor(Number(config.toolBillingOutboxBatchSize));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 100) : 25;
}

function permanentClientRejection(error) {
  const status = Number(error?.status);
  return Number.isInteger(status) && status >= 400 && status < 500;
}

function safeDeadLetter(entry, error) {
  return {
    ...safeTerminalEntry(entry),
    status: Number(error?.status),
    failedAt: new Date().toISOString(),
  };
}

function restoreDeadLetter(input = {}) {
  const entry = safeTerminalEntry(input);
  const status = Number(input.status);
  if (!Number.isInteger(status) || status < 400 || status >= 500) {
    throw new Error('dead-letter status must be an HTTP 4xx status');
  }
  return {
    ...entry,
    status,
    failedAt: String(input.failedAt || ''),
  };
}

export function createToolBillingOutbox(config = {}, {
  billingClient,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  const outboxPath = requiredText(
    config.toolBillingOutboxPath || '/app/data/tool-billing-outbox.json',
    'TOOL_BILLING_OUTBOX_PATH',
  );
  const deadLetterPath = requiredText(
    config.toolBillingOutboxDeadLetterPath || `${outboxPath}.dead-letter.json`,
    'TOOL_BILLING_OUTBOX_DEAD_LETTER_PATH',
  );
  if (deadLetterPath === outboxPath) {
    throw new Error('dead-letter path must differ from outbox path');
  }
  const retryMs = retryDelay(config);
  const batchSize = configuredBatchSize(config);
  let entries = [];
  let deadLetters = [];
  let loaded = false;
  let deadLettersLoaded = false;
  let interval = null;
  let serial = Promise.resolve();
  const inFlight = new Set();
  const activeFlushes = new Set();

  function withLock(operation) {
    const run = serial.then(operation, operation);
    serial = run.catch(() => {});
    return run;
  }

  async function atomicWrite(path, value) {
    await mkdir(dirname(path), { recursive: true });
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      await rename(temporaryPath, path);
    } catch (error) {
      try {
        await unlink(temporaryPath);
      } catch {
        // The temporary file may not have been created or may already be gone.
      }
      throw error;
    }
  }

  async function quarantine(path) {
    const quarantinePath = `${path}.corrupt-${Date.now()}-${randomUUID()}`;
    await rename(path, quarantinePath);
    return quarantinePath;
  }

  async function loadUnsafe() {
    if (loaded) {
      return;
    }
    let text;
    try {
      text = await readFile(outboxPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        entries = [];
        loaded = true;
        return;
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        throw new Error('tool billing outbox must contain a JSON array');
      }
      const deduplicated = new Map();
      for (const value of parsed) {
        const entry = safeTerminalEntry(value);
        if (!deduplicated.has(entryKey(entry))) {
          deduplicated.set(entryKey(entry), entry);
        }
      }
      entries = [...deduplicated.values()];
    } catch {
      await quarantine(outboxPath);
      entries = [];
    }
    loaded = true;
  }

  async function loadDeadLettersUnsafe() {
    if (deadLettersLoaded) {
      return;
    }
    let text;
    try {
      text = await readFile(deadLetterPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        deadLetters = [];
        deadLettersLoaded = true;
        return;
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        throw new Error('tool billing dead-letter file must contain a JSON array');
      }
      const deduplicated = new Map();
      for (const value of parsed) {
        const entry = restoreDeadLetter(value);
        if (!deduplicated.has(entryKey(entry))) {
          deduplicated.set(entryKey(entry), entry);
        }
      }
      deadLetters = [...deduplicated.values()];
    } catch {
      await quarantine(deadLetterPath);
      deadLetters = [];
    }
    deadLettersLoaded = true;
  }

  function persistUnsafe() {
    return atomicWrite(outboxPath, entries);
  }

  function persistDeadLettersUnsafe() {
    return atomicWrite(deadLetterPath, deadLetters);
  }

  async function enqueue(input) {
    const entry = safeTerminalEntry(input);
    return withLock(async () => {
      await loadUnsafe();
      if (entries.some((candidate) => entryKey(candidate) === entryKey(entry))) {
        return entry;
      }
      entries.push(entry);
      try {
        await persistUnsafe();
      } catch (error) {
        entries = entries.filter((candidate) => entryKey(candidate) !== entryKey(entry));
        throw error;
      }
      return entry;
    });
  }

  async function claimBatch() {
    return withLock(async () => {
      await loadUnsafe();
      const claimed = [];
      for (const entry of entries) {
        const key = entryKey(entry);
        if (inFlight.has(key)) {
          continue;
        }
        inFlight.add(key);
        claimed.push({ ...entry });
        if (claimed.length >= batchSize) {
          break;
        }
      }
      return claimed;
    });
  }

  async function finalizeBatch(claimed, outcomes) {
    return withLock(async () => {
      await loadUnsafe();
      const finished = outcomes.filter((outcome) => outcome.kind !== 'retry');
      const finishedKeys = new Set(finished.map((outcome) => entryKey(outcome.entry)));
      const previousEntries = entries;
      const previousDeadLetters = deadLetters.map((entry) => ({ ...entry }));
      let deadLetterChanged = false;
      try {
        if (finished.some((outcome) => outcome.kind === 'dead-letter')) {
          await loadDeadLettersUnsafe();
          const knownDeadLetters = new Set(deadLetters.map(entryKey));
          for (const outcome of finished) {
            if (outcome.kind !== 'dead-letter') {
              continue;
            }
            const deadLetter = safeDeadLetter(outcome.entry, outcome.error);
            const key = entryKey(deadLetter);
            if (!knownDeadLetters.has(key)) {
              deadLetters.push(deadLetter);
              knownDeadLetters.add(key);
              deadLetterChanged = true;
            }
          }
        }
        if (finishedKeys.size) {
          entries = entries.filter((entry) => !finishedKeys.has(entryKey(entry)));
        }
        if (deadLetterChanged) {
          await persistDeadLettersUnsafe();
        }
        if (finishedKeys.size) {
          await persistUnsafe();
        }
      } catch (error) {
        entries = previousEntries;
        deadLetters = previousDeadLetters;
        throw error;
      } finally {
        for (const entry of claimed) {
          inFlight.delete(entryKey(entry));
        }
      }
      return finished.length;
    });
  }

  async function runFlush() {
    const claimed = await claimBatch();
    if (!claimed.length) {
      return 0;
    }
    const outcomes = [];
    for (const entry of claimed) {
      try {
        const action = billingClient?.[entry.action];
        if (typeof action !== 'function') {
          outcomes.push({ kind: 'retry', entry });
          continue;
        }
        await action.call(billingClient, {
          billingId: entry.billingId,
          tool: entry.tool,
          units: entry.units,
        });
        outcomes.push({ kind: 'complete', entry });
      } catch (error) {
        outcomes.push({
          kind: permanentClientRejection(error) ? 'dead-letter' : 'retry',
          entry,
          error,
        });
      }
    }
    return finalizeBatch(claimed, outcomes);
  }

  function flush() {
    const running = runFlush();
    activeFlushes.add(running);
    void running.then(
      () => activeFlushes.delete(running),
      () => activeFlushes.delete(running),
    );
    return running;
  }

  async function start() {
    await withLock(loadUnsafe);
    if (!interval) {
      interval = setIntervalImpl(() => {
        void flush().catch(() => {});
      }, retryMs);
      interval?.unref?.();
    }
    // Startup recovery is background work; an unavailable Portal must never
    // delay the HTTP listener.
    const recovery = flush();
    void recovery.catch(() => {});
    // Give the first claimed batch one event-loop turn to begin without ever
    // awaiting provider/Portal network I/O.
    await Promise.race([
      recovery.catch(() => {}),
      new Promise((resolve) => setImmediate(resolve)),
    ]);
  }

  async function stop() {
    if (interval) {
      clearIntervalImpl(interval);
      interval = null;
    }
    while (activeFlushes.size) {
      await Promise.allSettled([...activeFlushes]);
    }
    await serial;
  }

  async function snapshot() {
    return withLock(async () => {
      await loadUnsafe();
      return entries.map((entry) => ({ ...entry }));
    });
  }

  return {
    enqueue,
    flush,
    start,
    stop,
    snapshot,
  };
}
