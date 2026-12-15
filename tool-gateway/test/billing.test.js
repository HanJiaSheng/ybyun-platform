import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPortalToolBillingClient,
  createToolBillingId,
  ToolBillingClientError,
} from '../src/billing.js';
import { runChatCompletion } from '../src/agent.js';
import { executeToolCall, ToolPolicyError } from '../src/policy.js';
import { getToolRegistry, listToolDefinitions } from '../src/registry.js';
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

function billableRegistry(execute) {
  return new Map([[
    'web_search',
    {
      name: 'web_search',
      riskLevel: 'L0',
      parameters: { type: 'object', properties: {} },
      billing: { mode: 'fixed', unit: 'call', units: 1 },
      execute,
    },
  ]]);
}

test('web_search is publicly marked as fixed per-call billing without exposing a price', () => {
  const definition = listToolDefinitions(getToolRegistry())
    .find((tool) => tool.name === 'web_search');

  assert.deepEqual(definition.billing, {
    mode: 'fixed',
    unit: 'call',
    units: 1,
  });
  assert.equal(Object.hasOwn(definition.billing, 'cost'), false);
});

test('stable billing ids are opaque and bind request, customer, round, call and tool', () => {
  const input = {
    internalSecret: 'portal-internal-secret',
    apiKey: 'sk-customer-secret',
    requestId: 'request-17',
    round: 2,
    toolCallId: 'call-search-4',
    tool: 'web_search',
  };

  const first = createToolBillingId(input);
  const second = createToolBillingId(input);
  const differentRound = createToolBillingId({ ...input, round: 3 });

  assert.equal(first, second);
  assert.notEqual(first, differentRound);
  assert.match(first, /^tb_[a-f0-9]{40}$/);
  assert.equal(first.includes(input.apiKey), false);
  assert.equal(first.includes(input.toolCallId), false);
});

test('portal billing client sends only the agreed lifecycle payload and internal authorization', async () => {
  const requests = [];
  const billingClient = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
  }, {
    fetchImpl: async (url, init) => {
      requests.push({
        url,
        method: init.method,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(JSON.stringify({
        charge: { cost: 321, status: init.body.includes('"refund"') ? 'refunded' : 'reserved' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const charge = await billingClient.reserve({
    billingId: 'tb_123',
    tool: 'web_search',
    units: 1,
    apiKey: 'sk-customer',
  });

  assert.deepEqual(charge, { cost: 321, status: 'reserved' });
  assert.deepEqual(requests, [{
    url: 'http://portal:3002/api/internal/tool-billing',
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer internal-secret',
    },
    body: {
      action: 'reserve',
      billingId: 'tb_123',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer',
    },
  }]);
});

test('portal billing client retries network failures at most three times with the same payload', async () => {
  const requests = [];
  const client = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
  }, {
    fetchImpl: async (_url, init) => {
      requests.push(init.body);
      if (requests.length < 3) {
        throw new Error('temporary network failure');
      }
      return new Response(JSON.stringify({
        charge: { cost: 321, status: 'reserved' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    sleepImpl: async () => {},
  });
  const input = {
    billingId: 'tb_network_retry',
    tool: 'web_search',
    units: 1,
    apiKey: 'sk-customer',
  };

  assert.deepEqual(await client.reserve(input), { cost: 321, status: 'reserved' });
  assert.equal(requests.length, 3);
  assert.ok(requests.every((body) => body === requests[0]));
  assert.equal(JSON.parse(requests[0]).billingId, input.billingId);
});

test('portal billing client retries HTTP 5xx at most three times with the same billing id', async () => {
  const billingIds = [];
  const client = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
  }, {
    fetchImpl: async (_url, init) => {
      billingIds.push(JSON.parse(init.body).billingId);
      if (billingIds.length < 3) {
        return new Response('temporary failure', { status: 503 });
      }
      return new Response(JSON.stringify({
        charge: { cost: 25, status: 'settled' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    sleepImpl: async () => {},
  });

  const result = await client.settle({
    billingId: 'tb_http_retry',
    tool: 'web_search',
    units: 1,
    apiKey: 'sk-customer',
  });

  assert.deepEqual(result, { cost: 25, status: 'settled' });
  assert.deepEqual(billingIds, [
    'tb_http_retry',
    'tb_http_retry',
    'tb_http_retry',
  ]);
});

test('portal billing client does not retry HTTP 4xx responses', async () => {
  let attempts = 0;
  const client = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
  }, {
    fetchImpl: async () => {
      attempts += 1;
      return new Response('insufficient quota', { status: 402 });
    },
    sleepImpl: async () => {},
  });

  await assert.rejects(
    () => client.reserve({
      billingId: 'tb_no_client_retry',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer',
    }),
    (error) => error instanceof ToolBillingClientError
      && error.status === 402
      && /HTTP 402/.test(error.message),
  );
  assert.equal(attempts, 1);
});

test('portal billing client fails closed when internal configuration or customer identity is missing', async () => {
  const unconfigured = createPortalToolBillingClient({});
  assert.equal(unconfigured.configured, false);
  await assert.rejects(
    () => unconfigured.reserve({
      billingId: 'tb_missing_config',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer',
    }),
    (error) => error instanceof ToolBillingClientError
      && error.status === 503
      && /not configured/i.test(error.message),
  );

  assert.throws(
    () => createToolBillingId({
      internalSecret: 'internal-secret',
      requestId: 'request',
      toolCallId: 'call',
      tool: 'web_search',
    }),
    /customer API key is required/i,
  );
});

test('portal billing client never reflects response bodies or credentials in transport errors', async () => {
  const customerKey = 'sk-sensitive-customer-key';
  const internalSecret = 'sensitive-internal-secret';
  const config = {
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: internalSecret,
  };
  const input = {
    billingId: 'tb_transport_failure',
    tool: 'web_search',
    units: 1,
    apiKey: customerKey,
  };
  const cases = [
    {
      name: 'network',
      fetchImpl: async () => {
        throw new Error(`upstream accidentally echoed ${customerKey}`);
      },
      message: /request failed/,
    },
    {
      name: 'http',
      fetchImpl: async () => new Response(
        JSON.stringify({ error: `do not expose ${customerKey} or ${internalSecret}` }),
        { status: 402, headers: { 'content-type': 'application/json' } },
      ),
      message: /HTTP 402/,
    },
    {
      name: 'json',
      fetchImpl: async () => new Response('not-json', { status: 200 }),
      message: /invalid JSON/,
    },
    {
      name: 'charge',
      fetchImpl: async () => new Response(
        JSON.stringify({ charge: { status: 'reserved' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      message: /invalid charge/,
    },
  ];

  for (const scenario of cases) {
    const client = createPortalToolBillingClient(config, { fetchImpl: scenario.fetchImpl });
    await assert.rejects(
      () => client.reserve(input),
      (error) => {
        assert.match(error.message, scenario.message, scenario.name);
        assert.equal(error.message.includes(customerKey), false, scenario.name);
        assert.equal(error.message.includes(internalSecret), false, scenario.name);
        return true;
      },
    );
  }
});

test('portal billing client sends the customer key only for reserve, never terminal actions', async () => {
  const actions = [];
  const client = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
  }, {
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      actions.push(body);
      return new Response(JSON.stringify({
        charge: {
          cost: 25,
          status: body.action === 'refund' ? 'refunded' : 'settled',
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const input = {
    billingId: 'tb_same_lifecycle',
    tool: 'web_search',
    units: 1,
    apiKey: 'sk-customer',
  };

  await client.reserve(input);
  await client.settle(input);
  await client.refund(input);
  await client.review(input);

  assert.deepEqual(actions, [
    { action: 'reserve', ...input },
    {
      action: 'settle',
      billingId: input.billingId,
      tool: input.tool,
      units: input.units,
    },
    {
      action: 'refund',
      billingId: input.billingId,
      tool: input.tool,
      units: input.units,
    },
    {
      action: 'review',
      billingId: input.billingId,
      tool: input.tool,
      units: input.units,
    },
  ]);
});

test('portal billing client times out every lifecycle request', async () => {
  let attempts = 0;
  const client = createPortalToolBillingClient({
    toolBillingUrl: 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: 'internal-secret',
    toolBillingTimeoutMs: 5,
  }, {
    fetchImpl: async (_url, init) => {
      attempts += 1;
      assert.ok(init.signal);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      });
    },
    sleepImpl: async () => {},
  });

  await assert.rejects(
    () => client.settle({
      billingId: 'tb_timeout',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer',
    }),
    (error) => error instanceof ToolBillingClientError
      && error.status === 502
      && /request failed/.test(error.message),
  );
  assert.equal(attempts, 3);
});

test('executeToolCall reserves before execution and settles the same billing id after success', async () => {
  const events = [];
  const billingClient = {
    async reserve(payload) {
      events.push(['reserve', payload]);
      return { cost: 25, status: 'reserved' };
    },
    async settle(payload) {
      events.push(['settle', payload]);
      return { cost: 25, status: 'settled' };
    },
    async refund(payload) {
      events.push(['refund', payload]);
    },
  };
  const registry = billableRegistry(async () => {
    events.push(['execute']);
    return { items: [{ title: 'result' }] };
  });

  const result = await executeToolCall(registry, 'web_search', { query: 'news' }, {
    billingClient,
    billingId: 'tb_stable',
    apiKey: 'sk-customer',
  });

  assert.equal(result.status, 'ok');
  assert.deepEqual(events, [
    ['reserve', {
      billingId: 'tb_stable',
      tool: 'web_search',
      units: 1,
      apiKey: 'sk-customer',
    }],
    ['execute'],
    ['settle', {
      billingId: 'tb_stable',
      tool: 'web_search',
      units: 1,
    }],
  ]);
});

test('executeToolCall refunds only when the provider explicitly rejects the request', async () => {
  const events = [];
  const billingClient = {
    async reserve(payload) {
      events.push(['reserve', payload]);
      return { cost: 25, status: 'reserved' };
    },
    async settle(payload) {
      events.push(['settle', payload]);
    },
    async refund(payload) {
      events.push(['refund', payload]);
      return { cost: 25, status: 'refunded' };
    },
  };
  const registry = billableRegistry(async () => {
    events.push(['execute']);
    const error = new Error('provider rejected request');
    error.providerOutcome = 'rejected';
    throw error;
  });

  await assert.rejects(
    () => executeToolCall(registry, 'web_search', { query: 'news' }, {
      billingClient,
      billingId: 'tb_stable',
      apiKey: 'sk-customer',
    }),
    /provider rejected/,
  );

  assert.deepEqual(events.map(([event]) => event), ['reserve', 'execute', 'refund']);
  assert.deepEqual(events[2][1], {
    billingId: 'tb_stable',
    tool: 'web_search',
    units: 1,
  });
});

test('executeToolCall queues settlement without refund when provider succeeds but Portal is unavailable', async () => {
  const events = [];
  const queued = [];
  const registry = billableRegistry(async () => {
    events.push('execute');
    return { items: [] };
  });

  const result = await executeToolCall(registry, 'web_search', {}, {
    billingClient: {
      async reserve() {
        events.push('reserve');
        return { cost: 25, status: 'reserved' };
      },
      async settle(payload) {
        events.push('settle');
        assert.equal(Object.hasOwn(payload, 'apiKey'), false);
        throw new Error('portal settlement unavailable');
      },
      async refund() {
        events.push('refund');
      },
    },
    billingOutbox: {
      async enqueue(entry) {
        queued.push(entry);
      },
    },
    billingId: 'tb_stable',
    apiKey: 'sk-customer',
  });

  assert.deepEqual(events, ['reserve', 'execute', 'settle']);
  assert.equal(result.status, 'ok');
  assert.deepEqual(queued, [{
    action: 'settle',
    billingId: 'tb_stable',
    tool: 'web_search',
    units: 1,
  }]);
});

test('executeToolCall queues review and never refunds when provider outcome is unknown', async () => {
  const events = [];
  const queued = [];
  const registry = billableRegistry(async () => {
    events.push('execute');
    const error = new Error('provider connection interrupted');
    error.providerOutcome = 'unknown';
    throw error;
  });

  await assert.rejects(
    () => executeToolCall(registry, 'web_search', {}, {
      billingClient: {
        async reserve() {
          events.push('reserve');
          return { cost: 25, status: 'reserved' };
        },
        async review(payload) {
          events.push('review');
          assert.equal(Object.hasOwn(payload, 'apiKey'), false);
          throw new Error('Portal review unavailable');
        },
        async refund() {
          events.push('refund');
        },
      },
      billingOutbox: {
        async enqueue(entry) {
          queued.push(entry);
        },
      },
      billingId: 'tb_unknown',
      apiKey: 'sk-customer',
    }),
    /provider connection interrupted/,
  );

  assert.deepEqual(events, ['reserve', 'execute', 'review']);
  assert.deepEqual(queued, [{
    action: 'review',
    billingId: 'tb_unknown',
    tool: 'web_search',
    units: 1,
  }]);
});

test('executeToolCall queues a failed refund and still returns the explicit provider rejection', async () => {
  const queued = [];
  const registry = billableRegistry(async () => {
    const error = new Error('provider rejected request');
    error.providerOutcome = 'rejected';
    throw error;
  });

  await assert.rejects(
    () => executeToolCall(registry, 'web_search', {}, {
      billingClient: {
        async reserve() {
          return { cost: 25, status: 'reserved' };
        },
        async refund() {
          throw new Error('Portal refund unavailable');
        },
      },
      billingOutbox: {
        async enqueue(entry) {
          queued.push(entry);
        },
      },
      billingId: 'tb_rejected',
      apiKey: 'sk-customer',
    }),
    /provider rejected request/,
  );

  assert.deepEqual(queued, [{
    action: 'refund',
    billingId: 'tb_rejected',
    tool: 'web_search',
    units: 1,
  }]);
});

test('executeToolCall fails closed before provider execution when reserve fails', async () => {
  let executed = false;
  const registry = billableRegistry(async () => {
    executed = true;
    return {};
  });

  await assert.rejects(
    () => executeToolCall(registry, 'web_search', {}, {
      billingClient: {
        async reserve() {
          throw new Error('insufficient quota');
        },
      },
      billingId: 'tb_stable',
      apiKey: 'sk-customer',
    }),
    /insufficient quota/,
  );
  assert.equal(executed, false);
});

test('direct execution of a billable tool requires a customer passthrough key', async () => {
  const registry = billableRegistry(async () => ({ items: [] }));

  await assert.rejects(
    () => executeToolCall(registry, 'web_search', {}, {
      billingClient: {
        async reserve() {
          assert.fail('reserve must not run without a customer key');
        },
      },
      billingId: 'tb_stable',
    }),
    (error) => error instanceof ToolPolicyError
      && error.status === 403
      && /customer API key/i.test(error.message),
  );
});

test('/tools/call admin route refuses billable web_search without a customer passthrough key', async () => {
  const app = createApp({
    adminApiKey: 'admin-secret',
    qnaigcKey: 'qiniu-secret',
    billingClient: {
      async reserve() {
        assert.fail('direct route must not reserve against the admin key');
      },
    },
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/tools/call`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer admin-secret',
      },
      body: JSON.stringify({
        tool: 'web_search',
        arguments: { query: 'news' },
      }),
    });
    const body = await response.json();

    assert.equal(response.status, 403);
    assert.match(body.error.message, /customer API key/i);
  });
});

test('/tools/call bills the supplied customer key with a unique id for each execution', async () => {
  const identities = [];
  const lifecycle = [];
  const billingClient = {
    billingIdFor(payload) {
      identities.push(payload);
      return `tb_${payload.requestId}`;
    },
    async reserve(payload) {
      lifecycle.push(['reserve', payload]);
      return { cost: 25, status: 'reserved' };
    },
    async settle(payload) {
      lifecycle.push(['settle', payload]);
      return { cost: 25, status: 'settled' };
    },
  };
  const app = createApp({
    adminApiKey: 'admin-secret',
    qnaigcKey: 'qiniu-secret',
    billingClient,
  });
  app.locals.registry = billableRegistry(async () => ({ items: [{ title: 'result' }] }));

  await withServer(app, async (baseUrl) => {
    for (let index = 0; index < 2; index += 1) {
      const response = await fetch(`${baseUrl}/tools/call`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer admin-secret',
          'x-customer-api-key': 'sk-customer',
        },
        body: JSON.stringify({
          tool: 'web_search',
          arguments: { query: 'news' },
        }),
      });
      assert.equal(response.status, 200);
    }
  });

  assert.equal(identities.length, 2);
  assert.ok(identities.every((identity) => identity.apiKey === 'sk-customer'));
  assert.ok(identities.every((identity) => identity.requestId));
  assert.notEqual(identities[0].requestId, identities[1].requestId);
  assert.deepEqual(lifecycle.map(([action]) => action), [
    'reserve',
    'settle',
    'reserve',
    'settle',
  ]);
  assert.equal(lifecycle[0][1].apiKey, 'sk-customer');
  assert.equal(Object.hasOwn(lifecycle[1][1], 'apiKey'), false);
  assert.equal(lifecycle[2][1].apiKey, 'sk-customer');
  assert.equal(Object.hasOwn(lifecycle[3][1], 'apiKey'), false);
  assert.notEqual(lifecycle[0][1].billingId, lifecycle[2][1].billingId);
});

test('model tool loop derives one stable billing id and passes the original customer key', async () => {
  const lifecycle = [];
  const billingClient = {
    billingIdFor(payload) {
      lifecycle.push(['id', payload]);
      return 'tb_model_loop';
    },
    async reserve(payload) {
      lifecycle.push(['reserve', payload]);
      return { cost: 25, status: 'reserved' };
    },
    async settle(payload) {
      lifecycle.push(['settle', payload]);
      return { cost: 25, status: 'settled' };
    },
    async refund(payload) {
      lifecycle.push(['refund', payload]);
    },
  };
  const registry = billableRegistry(async () => ({ items: [{ title: 'Current result' }] }));
  const responses = [
    {
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'provider_call_9',
            type: 'function',
            function: { name: 'web_search', arguments: '{"query":"news"}' },
          }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
    {
      choices: [{ message: { role: 'assistant', content: 'Final answer' } }],
      usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
    },
  ];

  await runChatCompletion(
    {
      modelName: 'glm-5.2',
      publicModelName: 'glm-5.2-tool',
      maxToolRounds: 2,
      maxParallelTools: 1,
      maxToolResultChars: 1000,
    },
    { messages: [{ role: 'user', content: 'Search current news' }] },
    {
      registry,
      billingClient,
      billingRequestId: 'incoming-request-4',
      apiKey: 'sk-original-customer',
      callModel: async () => responses.shift(),
    },
  );

  assert.deepEqual(lifecycle[0], ['id', {
    requestId: 'incoming-request-4',
    round: 1,
    toolCallId: 'provider_call_9',
    tool: 'web_search',
    apiKey: 'sk-original-customer',
  }]);
  assert.equal(lifecycle[1][1].billingId, 'tb_model_loop');
  assert.equal(lifecycle[1][1].apiKey, 'sk-original-customer');
  assert.equal(lifecycle[2][1].billingId, 'tb_model_loop');
  assert.equal(Object.hasOwn(lifecycle[2][1], 'apiKey'), false);
  assert.equal(lifecycle.some(([event]) => event === 'refund'), false);
});
