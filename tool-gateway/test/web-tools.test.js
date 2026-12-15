import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { appendAuditLog } from '../src/audit.js';
import { getToolRegistry } from '../src/registry.js';

test('registry exposes web tools', () => {
  const registry = getToolRegistry();
  assert.ok(registry.get('web_search'));
  assert.ok(registry.get('web_fetch'));
});

test('web_search returns disabled result when provider is not configured', async () => {
  const tool = getToolRegistry().get('web_search');
  const result = await tool.execute({ query: '上海天气' }, { config: { qnaigcKey: '' } });
  assert.equal(result.disabled, true);
  assert.match(result.message, /not configured/);
});

test('web_search maps provider items', async () => {
  const tool = getToolRegistry().get('web_search');
  const fetchImpl = async () => new Response(JSON.stringify({
    data: [
      { title: 'Result A', url: 'https://example.com/a', snippet: 'Alpha', published_at: '2026-07-03' },
    ],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const result = await tool.execute(
    { query: 'GLM', max_results: 3 },
    { config: { qnaigcKey: 'key', qnaigcSearchUrl: 'https://search.local' }, fetchImpl },
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'Result A');
});

test('web_search refunds only explicit HTTP rejections and reviews ambiguous responses', async () => {
  const tool = getToolRegistry().get('web_search');
  const context = {
    config: { qnaigcKey: 'key', qnaigcSearchUrl: 'https://search.local' },
  };
  const cases = [
    {
      name: 'HTTP 402',
      fetchImpl: async () => new Response('provider balance exhausted', { status: 402 }),
      outcome: 'rejected',
    },
    {
      name: 'HTTP 429',
      fetchImpl: async () => new Response('rate limited', { status: 429 }),
      outcome: 'rejected',
    },
    {
      name: 'HTTP 408',
      fetchImpl: async () => new Response('request timeout', { status: 408 }),
      outcome: 'unknown',
    },
    {
      name: 'HTTP 425',
      fetchImpl: async () => new Response('too early', { status: 425 }),
      outcome: 'unknown',
    },
    {
      name: 'HTTP 499',
      fetchImpl: async () => new Response('client closed request', { status: 499 }),
      outcome: 'unknown',
    },
    {
      name: 'HTTP 503',
      fetchImpl: async () => new Response('temporarily unavailable', { status: 503 }),
      outcome: 'unknown',
    },
    {
      name: 'transport',
      fetchImpl: async () => {
        throw new Error('connection reset');
      },
      outcome: 'unknown',
    },
    {
      name: 'response body transport',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async text() {
          throw new Error('response body interrupted');
        },
      }),
      outcome: 'unknown',
    },
  ];

  for (const scenario of cases) {
    await assert.rejects(
      () => tool.execute(
        { query: 'GLM' },
        { ...context, fetchImpl: scenario.fetchImpl },
      ),
      (error) => {
        assert.equal(error.providerOutcome, scenario.outcome, scenario.name);
        return true;
      },
    );
  }
});

test('web_fetch extracts readable text and rejects non-http URLs', async () => {
  const tool = getToolRegistry().get('web_fetch');
  const fetchImpl = async () => new Response('<html><script>x()</script><body><h1>Hello</h1><p>World</p></body></html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  });
  const result = await tool.execute({ url: 'https://example.com', max_chars: 20 }, { fetchImpl });
  assert.equal(result.url, 'https://example.com/');
  assert.match(result.text, /Hello World/);

  await assert.rejects(
    () => tool.execute({ url: 'file:///etc/passwd' }, { fetchImpl }),
    /only supports http and https/,
  );
});

test('appendAuditLog writes JSONL record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-gateway-audit-'));
  const path = join(dir, 'audit.jsonl');
  try {
    await appendAuditLog(path, { event: 'tool_call', tool: 'time_now', status: 'ok' });
    const text = await readFile(path, 'utf8');
    const parsed = JSON.parse(text.trim());
    assert.equal(parsed.event, 'tool_call');
    assert.equal(parsed.tool, 'time_now');
    assert.ok(parsed.at);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
