import test from 'node:test';
import assert from 'node:assert/strict';

import * as serverModule from '../src/server.js';

test('shutdown helper stops new HTTP work, flushes the outbox, then closes persistence', async () => {
  assert.equal(
    typeof serverModule.shutdownToolGateway,
    'function',
    'server must export a SIGTERM-testable shutdown helper',
  );

  const events = [];
  const server = {
    close(callback) {
      events.push('listener:close');
      callback();
    },
  };
  const billingOutbox = {
    async flush() {
      events.push('outbox:flush');
    },
    async stop() {
      events.push('outbox:stop');
    },
  };

  await serverModule.shutdownToolGateway({
    server,
    billingOutbox,
    timeoutMs: 100,
  });

  assert.deepEqual(events, [
    'listener:close',
    'outbox:flush',
    'outbox:stop',
  ]);
});
