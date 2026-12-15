#!/usr/bin/env node

const baseUrl = (process.argv[2] || 'http://127.0.0.1:3010').replace(/\/$/, '');

async function request(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, options);
  const body = await res.text();
  let parsed;
  try {
    parsed = body ? JSON.parse(body) : {};
  } catch {
    parsed = body;
  }
  if (!res.ok) {
    throw new Error(`${path} failed with HTTP ${res.status}: ${body}`);
  }
  return parsed;
}

async function main() {
  const health = await request('/health');
  console.log('health:', health.status);

  const models = await request('/v1/models');
  console.log('models:', models.data.map((model) => model.id).join(', '));

  const time = await request('/tools/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'time_now', arguments: {} }),
  });
  console.log('time_now:', time.status, time.result.local);

  const calc = await request('/tools/call', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool: 'calculator', arguments: { expression: '(18+6)/3' } }),
  });
  console.log('calculator:', calc.result.value);

  console.log('tool-gateway smoke passed');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
