import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { webFetchTool } from '../src/tools/web-fetch.js';

const blockedTargets = [
  ['localhost hostname', 'http://localhost/admin'],
  ['IPv4 loopback', 'http://127.0.0.1/admin'],
  ['RFC1918 10/8', 'http://10.20.30.40/internal'],
  ['RFC1918 172.16/12', 'http://172.20.0.1/internal'],
  ['RFC1918 192.168/16', 'http://192.168.1.1/internal'],
  ['IPv4 link-local', 'http://169.254.1.2/internal'],
  ['cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
  ['IPv6 loopback', 'http://[::1]/admin'],
  ['IPv6 compatible address', 'http://[::2]/admin'],
  ['IPv4-mapped IPv6', 'http://[::ffff:127.0.0.1]/admin'],
  ['local-use NAT64', 'http://[64:ff9b:1::a00:1]/internal'],
  ['IPv6 protocol-assignment space', 'http://[2001::1]/internal'],
  ['IPv6 documentation space', 'http://[3fff::1]/internal'],
  ['IPv6 unique-local', 'http://[fc00::1]/internal'],
  ['IPv6 link-local', 'http://[fe80::1]/internal'],
  ['deprecated IPv6 site-local', 'http://[fec0::1]/internal'],
];

for (const [label, url] of blockedTargets) {
  test(`tool gateway web_fetch rejects ${label} before making a request`, async () => {
    let fetched = false;
    await assert.rejects(() => webFetchTool.execute({ url }, {
      fetchImpl: async () => {
        fetched = true;
        return new Response('private data', { status: 200 });
      },
    }));
    assert.equal(fetched, false, 'a forbidden target must never reach fetch');
  });
}

test('tool gateway web_fetch validates every redirect target before following it', async () => {
  const fetchedTargets = [];
  const fetchImpl = async (input, init = {}) => {
    const target = String(input);
    fetchedTargets.push(target);
    if (target === 'https://public.example/start' && init.redirect === 'manual') {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });
    }
    // Simulate the platform fetch default of automatically following redirects.
    // A hardened implementation must opt out and inspect Location itself.
    return new Response('metadata-secret', { status: 200 });
  };

  await assert.rejects(() => webFetchTool.execute(
    { url: 'https://public.example/start' },
    { fetchImpl },
  ));
  assert.deepEqual(fetchedTargets, ['https://public.example/start']);
});

test('tool gateway web_fetch rejects a hostname when DNS resolves to a private address', async () => {
  let fetched = false;
  await assert.rejects(() => webFetchTool.execute(
    { url: 'https://attacker.example/' },
    {
      lookupImpl: async () => [{ address: '10.0.0.7', family: 4 }],
      fetchImpl: async () => {
        fetched = true;
        return new Response('private data', { status: 200 });
      },
    },
  ));
  assert.equal(fetched, false);
});

test('tool gateway web_fetch rejects DNS answers that mix public and private addresses', async () => {
  let fetched = false;
  await assert.rejects(() => webFetchTool.execute(
    { url: 'https://attacker.example/' },
    {
      lookupImpl: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '192.168.50.5', family: 4 },
      ],
      fetchImpl: async () => {
        fetched = true;
        return new Response('private data', { status: 200 });
      },
    },
  ));
  assert.equal(fetched, false);
});

test('tool gateway production transport connects through the already validated DNS record', async () => {
  const observed = {};
  let dnsCalls = 0;
  const requestImpl = (url, options, onResponse) => {
    observed.url = url;
    observed.options = options;
    const request = new EventEmitter();
    request.end = () => {
      options.lookup(url.hostname, { family: 0 }, (error, address, family) => {
        if (error) {
          request.emit('error', error);
          return;
        }
        observed.address = address;
        observed.family = family;
        const response = Readable.from(['<h1>Pinned public response</h1>']);
        response.statusCode = 200;
        response.headers = { 'content-type': 'text/html' };
        onResponse(response);
      });
    };
    return request;
  };

  const result = await webFetchTool.execute(
    { url: 'https://pinned.example/page' },
    {
      lookupImpl: async () => {
        dnsCalls += 1;
        return dnsCalls === 1
          ? [{ address: '93.184.216.34', family: 4 }]
          : [{ address: '10.0.0.7', family: 4 }];
      },
      requestImpl,
    },
  );

  assert.equal(dnsCalls, 1, 'the connection must not resolve the hostname a second time');
  assert.equal(observed.address, '93.184.216.34');
  assert.equal(observed.family, 4);
  assert.equal(observed.options.headers.Host, 'pinned.example');
  assert.equal(observed.options.servername, 'pinned.example');
  assert.match(result.text, /Pinned public response/);
});

test('tool gateway web_fetch releases a non-success response body', async () => {
  let released = false;
  await assert.rejects(() => webFetchTool.execute(
    { url: 'https://public.example/error' },
    {
      fetchImpl: async () => ({
        status: 503,
        ok: false,
        headers: { get: () => null },
        body: { cancel: async () => { released = true; } },
      }),
    },
  ), /HTTP 503/);
  assert.equal(released, true);
});

test('tool gateway web_fetch applies a request timeout', async () => {
  const fetchImpl = async (_input, init = {}) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      const error = new Error('request aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });

  const outcome = await Promise.race([
    webFetchTool.execute(
      { url: 'https://public.example/slow' },
      { config: { webFetchTimeoutMs: 20 }, fetchImpl },
    ).then(
      () => ({ kind: 'resolved' }),
      (error) => ({ kind: 'rejected', error }),
    ),
    new Promise((resolve) => setTimeout(() => resolve({ kind: 'deadline' }), 150)),
  ]);

  assert.equal(outcome.kind, 'rejected', 'web_fetch must abort instead of waiting indefinitely');
});

test('tool gateway web_fetch rejects a response larger than the configured byte limit', async () => {
  await assert.rejects(() => webFetchTool.execute(
    { url: 'https://public.example/large' },
    {
      config: { webFetchMaxBytes: 64 },
      fetchImpl: async () => new Response('x'.repeat(65), {
        status: 200,
        headers: { 'content-length': '65' },
      }),
    },
  ));
});
