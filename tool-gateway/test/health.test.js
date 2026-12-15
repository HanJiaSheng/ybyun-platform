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

test('health endpoint returns ok', async () => {
  const app = createApp({ allowAnonymous: true });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('root endpoint returns health JSON for API probes', async () => {
  const app = createApp({ apiKey: 'secret' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

test('models endpoint exposes tool model', async () => {
  const app = createApp({ allowAnonymous: true, modelName: 'glm-5.2', publicModelName: 'glm-5.2-tool' });
  await withServer(app, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/v1/models`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.object, 'list');
    assert.equal(body.data[0].id, 'glm-5.2-tool');
  });
});
