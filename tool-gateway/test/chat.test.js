import test from 'node:test';
import assert from 'node:assert/strict';

import { runChatCompletion } from '../src/agent.js';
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

test('runChatCompletion returns normal model answer without tools', async () => {
  const calls = [];
  const response = await runChatCompletion(
    { modelName: 'glm-5.2', publicModelName: 'glm-5.2-tool', maxToolRounds: 4, timezone: 'Asia/Shanghai' },
    { model: 'glm-5.2-tool', messages: [{ role: 'user', content: '你好' }] },
    {
      callModel: async (_config, payload) => {
        calls.push(payload);
        return {
          id: 'chatcmpl_1',
          object: 'chat.completion',
          model: 'glm-5.2',
          choices: [{ message: { role: 'assistant', content: '你好！' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        };
      },
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(response.choices[0].message.content, '你好！');
  assert.equal(response.model, 'glm-5.2-tool');
});

test('runChatCompletion executes tool and returns final answer with trace', async () => {
  const responses = [
    {
      choices: [{
        message: {
          role: 'assistant',
          content: '{"action":"tool_call","tool":"time_now","arguments":{}}',
        },
        finish_reason: 'stop',
      }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    },
    {
      choices: [{ message: { role: 'assistant', content: '现在是北京时间。' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 30,
        completion_tokens: 8,
        total_tokens: 38,
        prompt_tokens_details: { cached_tokens: 6 },
        completion_tokens_details: { reasoning_tokens: 3 },
      },
    },
  ];
  const response = await runChatCompletion(
    { modelName: 'glm-5.2', publicModelName: 'glm-5.2-tool', maxToolRounds: 4, timezone: 'Asia/Shanghai' },
    { model: 'glm-5.2-tool', messages: [{ role: 'user', content: '现在几点' }], tool_trace: true },
    { callModel: async () => responses.shift() },
  );
  assert.equal(response.choices[0].message.content, '现在是北京时间。');
  assert.equal(response.tool_trace.length, 1);
  assert.equal(response.tool_trace[0].tool, 'time_now');
  assert.deepEqual(response.usage, {
    prompt_tokens: 40,
    completion_tokens: 13,
    total_tokens: 53,
    prompt_tokens_details: { cached_tokens: 10 },
    completion_tokens_details: { reasoning_tokens: 5 },
  });
});

test('runChatCompletion respects max tool rounds', async () => {
  const response = await runChatCompletion(
    { modelName: 'glm-5.2', publicModelName: 'glm-5.2-tool', maxToolRounds: 0, timezone: 'Asia/Shanghai' },
    { model: 'glm-5.2-tool', messages: [{ role: 'user', content: '今天几号' }] },
    {
      callModel: async () => ({
        choices: [{ message: { role: 'assistant', content: '{"action":"tool_call","tool":"time_now","arguments":{}}' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    },
  );
  assert.match(response.choices[0].message.content, /工具调用轮次已达到上限/);
});

test('chat completions route returns OpenAI-style response', async () => {
  const app = createApp({
    allowAnonymous: true,
    callModel: async () => ({
      choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
  });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'glm-5.2-tool', messages: [{ role: 'user', content: 'ping' }] }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.choices[0].message.content, 'pong');
  });
});
