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

test('anthropic messages route translates to OpenAI chat response', async () => {
  const seenPayloads = [];
  const app = createApp({
    allowAnonymous: true,
    modelName: 'glm-5.2',
    publicModelName: 'glm-5.2-tool',
    callModel: async (_config, payload) => {
      seenPayloads.push(payload);
      return {
        choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      };
    },
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        system: 'You are concise.',
        max_tokens: 64,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.type, 'message');
    assert.equal(body.role, 'assistant');
    assert.deepEqual(body.content, [{ type: 'text', text: 'pong' }]);
    assert.equal(body.model, 'claude-3-5-sonnet-20241022');
    assert.deepEqual(body.usage, { input_tokens: 7, output_tokens: 3 });
    assert.equal(seenPayloads[0].messages.at(-1).content, 'ping');
  });
});

test('anthropic messages route supports one-shot SSE streaming', async () => {
  const app = createApp({
    allowAnonymous: true,
    callModel: async () => ({
      choices: [{ message: { role: 'assistant', content: 'stream pong' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 },
    }),
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        stream: true,
        max_tokens: 64,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });

    const text = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    assert.match(text, /event: message_start/);
    assert.match(text, /event: content_block_delta/);
    assert.match(text, /stream pong/);
    assert.match(text, /event: message_stop/);
  });
});

test('anthropic messages route accepts JSON with XSSI prefix', async () => {
  const app = createApp({
    allowAnonymous: true,
    callModel: async () => ({
      choices: [{ message: { role: 'assistant', content: 'prefixed pong' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 2, completion_tokens: 4, total_tokens: 6 },
    }),
  });

  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages?beta=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: `)]}'\n${JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'ping' }],
      })}`,
    });

    const body = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(body.content, [{ type: 'text', text: 'prefixed pong' }]);
  });
});

test('anthropic count tokens route returns an estimate', async () => {
  const app = createApp({ allowAnonymous: true });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-3-5-sonnet-20241022',
        messages: [{ role: 'user', content: 'hello world' }],
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.type, 'count_tokens');
    assert.equal(typeof body.input_tokens, 'number');
    assert.ok(body.input_tokens > 0);
  });
});
