import test from 'node:test';
import assert from 'node:assert/strict';

import { createApp } from '../src/server.js';
import { getToolRegistry } from '../src/registry.js';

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

test('registry exposes safe built-in tools', () => {
  const registry = getToolRegistry();
  assert.ok(registry.get('time_now'));
  assert.ok(registry.get('calculator'));
  assert.equal(registry.get('time_now').riskLevel, 'L0');
});

test('tools list returns public tool definitions', async () => {
  const app = createApp({ allowAnonymous: true });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/tools/list`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(body.tools.some((tool) => tool.name === 'time_now'));
    assert.ok(body.tools.some((tool) => tool.name === 'calculator'));
    assert.equal(body.tools.find((tool) => tool.name === 'calculator').requires_confirmation, false);
  });
});

test('tools call executes time_now with the dedicated admin key', async () => {
  const app = createApp({ adminApiKey: 'admin-secret', timezone: 'Asia/Shanghai' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
      body: JSON.stringify({ tool: 'time_now', arguments: {} }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.tool, 'time_now');
    assert.equal(body.result.timezone, 'Asia/Shanghai');
  });
});

test('calculator evaluates arithmetic and rejects unsafe input', async () => {
  const app = createApp({ adminApiKey: 'admin-secret' });
  await withServer(app, async (baseUrl) => {
    const ok = await fetch(`${baseUrl}/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
      body: JSON.stringify({ tool: 'calculator', arguments: { expression: '(18 + 6) / 3' } }),
    });
    const okBody = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(okBody.result.value, 8);

    const bad = await fetch(`${baseUrl}/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-secret' },
      body: JSON.stringify({ tool: 'calculator', arguments: { expression: 'process.exit()' } }),
    });
    const badBody = await bad.json();
    assert.equal(bad.status, 400);
    assert.equal(badBody.error.type, 'tool_policy_error');
  });
});
