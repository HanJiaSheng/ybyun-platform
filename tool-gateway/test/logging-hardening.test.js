import test from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../src/server.js';

async function withServer(app, fn) {
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('malformed JSON diagnostics never log a request body prefix or customer secret', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...values) => {
    warnings.push(values.map(String).join(' '));
  };

  try {
    const app = createApp({
      apiKey: 'edge-key',
      upstreamAuthMode: 'static',
    });
    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': 'edge-key',
        },
        body: '{"apiKey":"sk-live-customer-secret","messages":[',
      });
      assert.equal(response.status, 400);
    });
  } finally {
    console.warn = originalWarn;
  }

  const diagnostic = warnings.join('\n');
  assert.match(diagnostic, /malformed JSON/i);
  assert.doesNotMatch(diagnostic, /sk-live-customer-secret/);
  assert.doesNotMatch(diagnostic, /body_prefix/i);
  assert.doesNotMatch(diagnostic, /"apiKey"/i);
});
