import test from 'node:test';
import assert from 'node:assert/strict';

import { getToolRegistry } from '../src/registry.js';

function searchContext(fetchImpl, overrides = {}) {
  return {
    config: {
      qnaigcKey: 'test-provider-key',
      qnaigcSearchUrl: 'https://search.local',
      qnaigcTimeoutMs: 20,
      ...overrides,
    },
    fetchImpl,
  };
}

async function captureOutcome(promise, timeoutMs = 150) {
  return Promise.race([
    promise.then(
      (value) => ({ kind: 'value', value }),
      (error) => ({ kind: 'error', error }),
    ),
    new Promise((resolve) => {
      setTimeout(() => resolve({ kind: 'deadline' }), timeoutMs);
    }),
  ]);
}

test('Qiniu HTTP 200 with success false is an explicit rejection eligible for refund', async () => {
  const tool = getToolRegistry().get('web_search');

  await assert.rejects(
    () => tool.execute(
      { query: 'billing rejection' },
      searchContext(async () => new Response(JSON.stringify({
        success: false,
        code: 'InvalidArgument',
        message: 'the provider rejected this request',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    ),
    (error) => {
      assert.equal(error.providerOutcome, 'rejected');
      return true;
    },
  );
});

test('Qiniu HTTP 200 non-JSON or structurally invalid bodies are unknown outcomes requiring review', async () => {
  const tool = getToolRegistry().get('web_search');
  const scenarios = [
    {
      name: 'non-JSON response',
      body: '<html>upstream proxy page</html>',
    },
    {
      name: 'missing result structure',
      body: JSON.stringify({ success: true }),
    },
    {
      name: 'invalid result collection',
      body: JSON.stringify({ success: true, data: { results: 'not-an-array' } }),
    },
  ];

  for (const scenario of scenarios) {
    await assert.rejects(
      () => tool.execute(
        { query: scenario.name },
        searchContext(async () => new Response(scenario.body, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })),
      ),
      (error) => {
        assert.equal(error.providerOutcome, 'unknown', scenario.name);
        return true;
      },
    );
  }
});

test('Qiniu provider timeout is bounded and classified as unknown instead of rejected', async () => {
  const tool = getToolRegistry().get('web_search');
  let receivedSignal = null;
  const fetchImpl = async (_url, options = {}) => {
    receivedSignal = options.signal || null;
    return new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => {
        const error = new Error('provider request timed out');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    });
  };

  const outcome = await captureOutcome(tool.execute(
    { query: 'provider timeout' },
    searchContext(fetchImpl),
  ));

  assert.notEqual(outcome.kind, 'deadline', 'provider call must have a configured timeout');
  assert.equal(outcome.kind, 'error');
  assert.ok(receivedSignal, 'provider fetch must receive an abort signal');
  assert.equal(outcome.error.providerOutcome, 'unknown');
});
