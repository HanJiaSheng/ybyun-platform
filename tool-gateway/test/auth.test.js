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

test('health remains public when api key is configured', async () => {
  const app = createApp({ apiKey: 'secret-key', upstreamAuthMode: 'static' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('protected endpoints reject missing api key', async () => {
  const app = createApp({ apiKey: 'secret-key', upstreamAuthMode: 'static' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-3-5-sonnet-20241022', messages: [] }),
    });
    const body = await res.json();
    assert.equal(res.status, 401);
    assert.equal(body.error.type, 'authentication_error');
  });
});

test('protected endpoints accept x-api-key and bearer token', async () => {
  const app = createApp({
    apiKey: 'secret-key',
    upstreamAuthMode: 'static',
    modelApiKey: 'upstream-secret',
    callModel: async () => ({
      choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
  });

  await withServer(app, async (baseUrl) => {
    const messagesRes = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-key' },
      body: JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });
    assert.equal(messagesRes.status, 200);

    const chatRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' },
      body: JSON.stringify({ model: 'glm-5.2-tool', messages: [{ role: 'user', content: 'ping' }] }),
    });
    assert.equal(chatRes.status, 200);
  });
});

test('user-key mode rejects missing api key', async () => {
  const app = createApp({ apiKey: '' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-3-5-sonnet-20241022', messages: [] }),
    });
    const body = await res.json();
    assert.equal(res.status, 401);
    assert.equal(body.error.type, 'authentication_error');
  });
});

test('anonymous mode is explicit for local probes', async () => {
  const app = createApp({ apiKey: '', allowAnonymous: true });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/models`);
    assert.equal(res.status, 200);
  });
});

test('models endpoint remains public for Claude Code model probes', async () => {
  const app = createApp({ apiKey: '' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/models`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.data[0].id, 'GLM-5.2');
  });
});

test('configured body size limit allows long coding context', async () => {
  const seen = {};
  const app = createApp({
    apiKey: 'secret-key',
    upstreamAuthMode: 'static',
    modelApiKey: 'upstream-secret',
    bodySizeLimit: '3mb',
    callModel: async (_config, payload) => {
      seen.promptLength = payload.messages.at(-1).content.length;
      return {
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
    },
  });

  await withServer(app, async (baseUrl) => {
    const longPrompt = 'x'.repeat(2.2 * 1024 * 1024);
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-key' },
      body: JSON.stringify({
        model: 'GLM-5.2',
        max_tokens: 16,
        messages: [{ role: 'user', content: longPrompt }],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(seen.promptLength, longPrompt.length);
  });
});

test('anthropic user api key is forwarded to upstream model gateway', async () => {
  const seen = {};
  const app = createApp({
    apiKey: '',
    upstreamAuthMode: 'new-api-passthrough',
    modelBaseUrl: 'http://new-api:3000/v1',
    callModel: async (_config, _payload, options = {}) => {
      seen.apiKey = options.apiKey;
      return {
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
    },
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'user-generated-key' },
      body: JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(seen.apiKey, 'user-generated-key');
  });
});

test('malformed JSON returns a JSON error body', async () => {
  const app = createApp({ apiKey: 'secret-key', upstreamAuthMode: 'static' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-key' },
      body: ')',
    });
    const body = await res.json();
    assert.equal(res.status, 400);
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'invalid_request_error');
  });
});

test('static edge authentication never forwards the edge key upstream', async () => {
  const seen = {};
  const app = createApp({
    apiKey: 'edge-secret',
    modelApiKey: 'upstream-secret',
    upstreamAuthMode: 'static',
    callModel: async (_config, _payload, options = {}) => {
      seen.apiKey = options.apiKey;
      return {
        choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
    },
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer edge-secret' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'ping' }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(seen.apiKey, 'upstream-secret');
  });
});

test('direct tool execution is disabled for customer New API keys', async () => {
  const app = createApp({ upstreamAuthMode: 'new-api-passthrough' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer customer-key' },
      body: JSON.stringify({ tool: 'calculator', arguments: { expression: '1+1' } }),
    });
    const body = await res.json();
    assert.equal(res.status, 403);
    assert.equal(body.error.type, 'permission_error');
  });
});
