# Tool Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and deploy a Phase 1 independent `tool-gateway` service that adds OpenAI-compatible tool calling for GLM-5.2 with safe built-in tools and Docker Compose integration.

**Architecture:** Add a focused Node 20/Express service under `tool-gateway/`. It exposes `/v1/chat/completions`, `/v1/models`, `/tools/list`, and `/tools/call`, runs a controlled model-tool-model loop, and calls the existing H200 vLLM backend through `MODEL_BASE_URL`.

**Tech Stack:** Node.js 20, Express, native `fetch`, `node:test`, Docker, docker-compose v2.4.

---

## File Structure

Create:

- `tool-gateway/package.json`: Node package metadata, scripts, dependencies.
- `tool-gateway/Dockerfile`: container build for compose.
- `tool-gateway/src/server.js`: Express app bootstrap and route registration.
- `tool-gateway/src/config.js`: environment parsing and defaults.
- `tool-gateway/src/openai.js`: raw model client.
- `tool-gateway/src/agent.js`: OpenAI-compatible chat handler and agent loop.
- `tool-gateway/src/planner.js`: native/JSON/rule fallback tool intent planning.
- `tool-gateway/src/policy.js`: schema, risk, and permission checks.
- `tool-gateway/src/registry.js`: built-in tool registry.
- `tool-gateway/src/audit.js`: JSONL audit logging.
- `tool-gateway/src/tools/time.js`: `time_now` implementation.
- `tool-gateway/src/tools/calculator.js`: safe arithmetic implementation.
- `tool-gateway/src/tools/web-search.js`: configured search implementation with fallback behavior.
- `tool-gateway/src/tools/web-fetch.js`: webpage fetch/extract implementation.
- `tool-gateway/src/utils/json.js`: robust JSON extraction helpers.
- `tool-gateway/src/utils/http.js`: HTTP helpers and timeouts.
- `tool-gateway/test/*.test.js`: unit and integration-style tests with mocked model calls.
- `tool-gateway/config/tools.example.json`: example tool registry overrides.

Modify:

- `docker-compose.yml`: add `tool-gateway` service.
- `.env.example`: add tool-gateway environment variables.
- `README.md`: document model route and local test commands.

## Task 1: Scaffold Service and Health Endpoints

**Files:**
- Create: `tool-gateway/package.json`
- Create: `tool-gateway/Dockerfile`
- Create: `tool-gateway/src/config.js`
- Create: `tool-gateway/src/server.js`
- Test: `tool-gateway/test/health.test.js`

- [ ] **Step 1: Write failing health/model tests**

Create `tool-gateway/test/health.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

test('health endpoint returns ok', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  } finally {
    server.close();
  }
});

test('models endpoint exposes tool model', async () => {
  const app = createApp({ modelName: 'glm-5.2', publicModelName: 'glm-5.2-tool' });
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`);
    const body = await res.json();
    assert.equal(body.object, 'list');
    assert.equal(body.data[0].id, 'glm-5.2-tool');
  } finally {
    server.close();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd tool-gateway && npm test -- --test-name-pattern health`

Expected: FAIL because `src/server.js` does not exist.

- [ ] **Step 3: Implement service scaffold**

Create the package, Dockerfile, config parser, and Express routes:

```js
// src/config.js
export function loadConfig(overrides = {}) {
  return {
    port: Number(process.env.PORT || 3010),
    modelBaseUrl: process.env.MODEL_BASE_URL || 'http://127.0.0.1:8000/v1',
    modelName: process.env.MODEL_NAME || 'glm-5.2',
    publicModelName: process.env.PUBLIC_MODEL_NAME || 'glm-5.2-tool',
    apiKey: process.env.TOOL_GATEWAY_API_KEY || '',
    auditLogPath: process.env.AUDIT_LOG_PATH || '/app/data/tool-gateway-audit.jsonl',
    timezone: process.env.TZ || 'Asia/Shanghai',
    maxToolRounds: Number(process.env.MAX_TOOL_ROUNDS || 4),
    maxParallelTools: Number(process.env.MAX_PARALLEL_TOOLS || 4),
    maxToolResultChars: Number(process.env.MAX_TOOL_RESULT_CHARS || 12000),
    ...overrides,
  };
}
```

```js
// src/server.js
import express from 'express';
import { loadConfig } from './config.js';

export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.locals.config = config;

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/v1/models', (_req, res) => {
    res.json({
      object: 'list',
      data: [{
        id: config.publicModelName,
        object: 'model',
        created: Math.floor(Date.now() / 1000),
        owned_by: 'tool-gateway',
      }],
    });
  });

  return app;
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `cd tool-gateway && npm test -- --test-name-pattern health`

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```bash
git add tool-gateway/package.json tool-gateway/Dockerfile tool-gateway/src/config.js tool-gateway/src/server.js tool-gateway/test/health.test.js
git commit -m "feat: scaffold tool gateway service"
```

## Task 2: Add Tool Registry, Policy, and Built-In Tools

**Files:**
- Create: `tool-gateway/src/registry.js`
- Create: `tool-gateway/src/policy.js`
- Create: `tool-gateway/src/tools/time.js`
- Create: `tool-gateway/src/tools/calculator.js`
- Test: `tool-gateway/test/tools.test.js`

- [ ] **Step 1: Write failing tool tests**

Create tests that call `time_now`, `calculator`, `/tools/list`, and `/tools/call`. The calculator test must reject non-arithmetic input such as `process.exit()`.

- [ ] **Step 2: Implement built-in tools**

Implement tools with definitions:

```js
export const timeTool = {
  name: 'time_now',
  description: 'Return current date and time for a timezone.',
  riskLevel: 'L0',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: { timezone: { type: 'string' } },
  },
  async execute(args, context) {
    const timezone = args.timezone || context.config.timezone;
    const now = new Date();
    return {
      iso: now.toISOString(),
      timezone,
      local: new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'medium',
      }).format(now),
    };
  },
};
```

Calculator must allow only digits, whitespace, `+ - * / % ( ) .`, reject division by zero, and evaluate through a tiny parser or a strict `Function` guard with the regex gate.

- [ ] **Step 3: Implement `/tools/list` and `/tools/call`**

Routes should use the registry and policy guard. `/tools/call` returns:

```json
{
  "tool_call_id": "call_xxx",
  "tool": "calculator",
  "status": "ok",
  "duration_ms": 3,
  "result": {"value": 42},
  "risk_level": "L0"
}
```

- [ ] **Step 4: Run tests**

Run: `cd tool-gateway && npm test -- --test-name-pattern tools`

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```bash
git add tool-gateway/src/registry.js tool-gateway/src/policy.js tool-gateway/src/tools/time.js tool-gateway/src/tools/calculator.js tool-gateway/test/tools.test.js
git commit -m "feat: add safe built-in tools"
```

## Task 3: Implement Model Client and Tool Planner

**Files:**
- Create: `tool-gateway/src/openai.js`
- Create: `tool-gateway/src/planner.js`
- Create: `tool-gateway/src/utils/json.js`
- Test: `tool-gateway/test/planner.test.js`

- [ ] **Step 1: Write failing planner tests**

Cover:

- native OpenAI `tool_calls`
- JSON fallback object like `{"action":"tool_call","tool":"time_now","arguments":{}}`
- rule fallback for `今天`, `现在`, `最新`, `搜索`, and arithmetic text
- no tool for ordinary chat

- [ ] **Step 2: Implement planner**

`planToolCalls({ modelMessage, userText, registry })` returns:

```js
{
  needsTools: true,
  calls: [{ id: 'call_...', name: 'time_now', arguments: {} }],
  source: 'native' | 'json' | 'rule'
}
```

- [ ] **Step 3: Implement OpenAI model client**

`callChatModel(config, payload)` POSTs to `${MODEL_BASE_URL}/chat/completions`, forwards Authorization when `MODEL_API_KEY` exists, and throws a concise error for non-2xx responses.

- [ ] **Step 4: Run tests**

Run: `cd tool-gateway && npm test -- --test-name-pattern planner`

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```bash
git add tool-gateway/src/openai.js tool-gateway/src/planner.js tool-gateway/src/utils/json.js tool-gateway/test/planner.test.js
git commit -m "feat: add tool planning and model client"
```

## Task 4: Implement Agent Loop and Chat Completions

**Files:**
- Create: `tool-gateway/src/agent.js`
- Modify: `tool-gateway/src/server.js`
- Test: `tool-gateway/test/chat.test.js`

- [ ] **Step 1: Write failing chat tests**

Use a mocked model client. Cover:

- normal chat returns model answer without tools
- current-time prompt triggers `time_now` then final model call
- `tool_trace=true` returns tool trace
- `max_tool_rounds` stops looping

- [ ] **Step 2: Implement agent loop**

`runChatCompletion(config, requestBody, deps)` should:

1. map public model to raw `MODEL_NAME`
2. inject tool instructions and current time
3. call model
4. plan tool calls
5. execute allowed tools
6. append tool results
7. call model for final answer
8. return OpenAI-compatible response

- [ ] **Step 3: Wire `/v1/chat/completions`**

Add route to `server.js` that calls `runChatCompletion` and returns errors as OpenAI-style JSON:

```json
{"error":{"message":"...","type":"tool_gateway_error"}}
```

- [ ] **Step 4: Run tests**

Run: `cd tool-gateway && npm test -- --test-name-pattern chat`

Expected: PASS.

- [ ] **Step 5: Commit**

Run:

```bash
git add tool-gateway/src/agent.js tool-gateway/src/server.js tool-gateway/test/chat.test.js
git commit -m "feat: add OpenAI compatible tool chat"
```

## Task 5: Add Web Tools, Audit Logs, and Config Examples

**Files:**
- Create: `tool-gateway/src/tools/web-search.js`
- Create: `tool-gateway/src/tools/web-fetch.js`
- Create: `tool-gateway/src/audit.js`
- Create: `tool-gateway/src/utils/http.js`
- Create: `tool-gateway/config/tools.example.json`
- Test: `tool-gateway/test/web-tools.test.js`

- [ ] **Step 1: Write failing web/audit tests**

Mock `fetch` for `web_search` and `web_fetch`. Verify result truncation, URL validation, and JSONL audit record shape.

- [ ] **Step 2: Implement web search**

Support qnaigc search when `QNAIGC_KEY` and `QNAIGC_SEARCH_URL` are set. If missing, return a clear configured-disabled result instead of crashing.

- [ ] **Step 3: Implement web fetch**

Allow only `http:` and `https:`. Strip scripts/styles with regex, collapse whitespace, limit output to `max_chars`.

- [ ] **Step 4: Implement audit logger**

Append one JSON object per line to `AUDIT_LOG_PATH`. If the path is not writable, log to console without failing the user request.

- [ ] **Step 5: Run tests and commit**

Run: `cd tool-gateway && npm test`

Expected: PASS.

Commit:

```bash
git add tool-gateway/src/tools/web-search.js tool-gateway/src/tools/web-fetch.js tool-gateway/src/audit.js tool-gateway/src/utils/http.js tool-gateway/config/tools.example.json tool-gateway/test/web-tools.test.js
git commit -m "feat: add web tools and audit logs"
```

## Task 6: Compose Integration and Documentation

**Files:**
- Modify: `docker-compose.yml`
- Modify: `.env.example`
- Modify: `README.md`
- Test: `tool-gateway/test/config.test.js`

- [ ] **Step 1: Write config test**

Verify env defaults and override parsing for `MODEL_BASE_URL`, `PUBLIC_MODEL_NAME`, `MAX_TOOL_ROUNDS`, and `AUDIT_LOG_PATH`.

- [ ] **Step 2: Update Docker Compose**

Add service:

```yaml
  tool-gateway:
    build:
      context: ./tool-gateway
    container_name: my-model-hub-tool-gateway
    restart: unless-stopped
    depends_on:
      - redis
      - mysql
    environment:
      PORT: "3010"
      TZ: "${TZ:-Asia/Shanghai}"
      MODEL_BASE_URL: "${TOOL_GATEWAY_MODEL_BASE_URL:-http://DOCKER_BRIDGE_GATEWAY:8000/v1}"
      MODEL_NAME: "${TOOL_GATEWAY_MODEL_NAME:-glm-5.2}"
      PUBLIC_MODEL_NAME: "${TOOL_GATEWAY_PUBLIC_MODEL_NAME:-glm-5.2-tool}"
      TOOL_GATEWAY_API_KEY: "${TOOL_GATEWAY_API_KEY:-}"
      QNAIGC_KEY: "${QNAIGC_CHAT_API_KEY:-}"
      AUDIT_LOG_PATH: "/app/data/tool-gateway-audit.jsonl"
    volumes:
      - ./tool-gateway/data:/app/data
      - ./tool-gateway/config:/app/config:ro
    networks:
      - model-hub
```

- [ ] **Step 3: Update `.env.example`**

Add:

```text
TOOL_GATEWAY_MODEL_BASE_URL=http://DOCKER_BRIDGE_GATEWAY:8000/v1
TOOL_GATEWAY_MODEL_NAME=glm-5.2
TOOL_GATEWAY_PUBLIC_MODEL_NAME=glm-5.2-tool
TOOL_GATEWAY_API_KEY=change-this-tool-gateway-key
```

- [ ] **Step 4: Update README**

Document:

- `tool-gateway` service purpose
- local endpoints
- New API channel mapping for `z-ai/glm-5.2-tool`
- smoke test curl commands

- [ ] **Step 5: Run tests and compose config**

Run:

```bash
cd tool-gateway && npm test
cd .. && docker compose config
```

Expected: tests PASS; compose config renders with `tool-gateway`.

- [ ] **Step 6: Commit**

Run:

```bash
git add docker-compose.yml .env.example README.md tool-gateway/test/config.test.js
git commit -m "chore: wire tool gateway into compose"
```

## Task 7: Local and Server Smoke Validation

**Files:**
- Create: `scripts/test-tool-gateway.js`

- [ ] **Step 1: Add smoke script**

The script should call:

- `GET /health`
- `GET /v1/models`
- `POST /tools/call` for `time_now`
- `POST /tools/call` for `calculator`
- `POST /v1/chat/completions` with `tool_trace=true`

- [ ] **Step 2: Run local tests**

Run:

```bash
cd tool-gateway && npm test
node ../scripts/test-tool-gateway.js http://127.0.0.1:3010
```

Expected: all smoke calls return 2xx when a local server is running.

- [ ] **Step 3: Deploy to server**

Use the repository's existing sync/deploy flow. On the server:

```bash
cd /opt/my-model-hub
docker-compose up -d --build tool-gateway
docker-compose logs --tail 80 tool-gateway
curl -s http://127.0.0.1:3010/health
curl -s http://127.0.0.1:3010/v1/models
```

Expected: health returns `{"status":"ok"}` and models includes `glm-5.2-tool`.

- [ ] **Step 4: Commit smoke script**

Run:

```bash
git add scripts/test-tool-gateway.js
git commit -m "test: add tool gateway smoke script"
```

## Self-Review

Spec coverage:

- Independent service: Task 1, Task 6.
- OpenAI chat endpoint: Task 4.
- Tools list/call APIs: Task 2.
- Safe tools: Task 2 and Task 5.
- Planner fallback: Task 3.
- Agent loop: Task 4.
- Deployment topology: Task 6 and Task 7.
- Validation: Task 7.

No planned Phase 1 task implements `kb_search`, `db_query`, `file_read`, `code_run`, or `business_api_call`; the approved design explicitly places those in later phases after the safe MVP.
