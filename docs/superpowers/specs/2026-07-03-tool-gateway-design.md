# Tool Gateway Design for GLM-5.2

Date: 2026-07-03
Project: my-model-hub
Status: Approved design draft

## Goal

Build an independent `tool-gateway` service for the locally deployed GLM-5.2-FP8 H200 model. The service adds reliable Tool Calling / Function Calling capabilities for web search, webpage fetch, database query, knowledge-base retrieval, code execution, file reading, and business system APIs.

The service must work with the existing my-model-hub deployment:

- New API remains the public OpenAI-compatible model gateway and billing layer.
- portal remains the commercial user/admin console.
- H200 vLLM remains the raw GLM-5.2 inference backend.
- Existing `glm-proxy` can remain as a compatibility path, but new tool logic should live in `tool-gateway`.

## Existing Context

Current deployment has:

- `new-api` as the public OpenAI-compatible gateway.
- `portal` as the commercial control plane.
- H200 vLLM serving `glm-5.2` on port 8000 through a reverse SSH tunnel.
- `glm-proxy` on H200 port 8001 for time injection and search-enhanced requests.

The H200 deployment notes state that GLM-5.2-FP8 native tool calling is not stable enough to rely on as the only mechanism. Therefore `tool-gateway` must support native `tool_calls` when available, but also provide JSON instruction and rule-based fallback paths.

## Architecture

`tool-gateway` is an independent Docker service deployed alongside `new-api`, `portal`, `mysql`, and `redis` in `my-model-hub`.

Primary request flow:

```text
OpenAI SDK / external client / portal
  -> New API
  -> tool-gateway /v1/chat/completions
  -> H200 vLLM /v1/chat/completions
  -> tool planning
  -> policy guard
  -> tool execution
  -> H200 vLLM final answer
  -> client
```

Direct internal flow:

```text
portal / admin tools / business system
  -> tool-gateway /tools/list
  -> tool-gateway /tools/call
  -> tool-gateway /sessions/:id/run
```

Core modules:

| Module | Responsibility |
|---|---|
| Chat Gateway | OpenAI-compatible `/v1/chat/completions` entrypoint. |
| Tool Planner | Decides whether tools are needed; parses native tool calls and fallback JSON. |
| Tool Registry | Stores tool definitions, JSON schemas, risk levels, policies, and config. |
| Policy Guard | Validates permissions, risk level, argument schema, confirmation, tenant/user access. |
| Tool Executor | Executes built-in and configured tools with timeouts and result limits. |
| Agent Loop | Runs controlled multi-step model-tool-model cycles. |
| Audit Logger | Records model calls, tool calls, traces, errors, and timing. |

## Interfaces

### OpenAI-Compatible Chat

```http
POST /v1/chat/completions
```

The endpoint accepts OpenAI-compatible fields:

- `model`
- `messages`
- `tools`
- `tool_choice`
- `stream`
- `temperature`
- `max_tokens`
- `tool_trace`

For first implementation, streaming can return only the final answer stream. Tool-call delta streaming can be added later.

### Tool List

```http
GET /tools/list
```

Returns tools available to the current caller, after role and tenant filtering.

### Direct Tool Call

```http
POST /tools/call
```

Executes one tool through the same policy guard used by the agent loop. Intended for portal admin testing, internal jobs, and debugging.

### Session Run

```http
POST /sessions/:id/run
```

Runs a stateful agent session with preserved tool trace and confirmation state. This is useful for longer workflows and can be kept internal in the first release.

### Confirmation

```http
POST /confirmations/:id/approve
POST /confirmations/:id/reject
```

Used for write operations and sensitive actions.

## Tool Risk Levels

Tools are classified by execution risk:

| Level | Meaning | Default behavior | Examples |
|---|---|---|---|
| L0 | Safe read-only tools | Auto-call allowed | time, calculator, web search, web fetch, KB search |
| L1 | Sensitive read-only tools | Requires role/tenant authorization | database SELECT, business lookup, file read |
| L2 | Sandboxed compute | Isolated execution required | Python/JS code execution, CSV analysis |
| L3 | Write operations | Explicit confirmation required | send notification, create order, update CRM |
| L4 | High-risk operations | Disabled by default/admin approval | delete data, permission changes, production deploy |

## First Tool Set

| Tool | First implementation scope |
|---|---|
| `time_now` | Return current date/time, timezone, weekday, relative date helpers. |
| `calculator` | Deterministic arithmetic and business calculations. |
| `web_search` | Search current web information through configured search provider. |
| `web_fetch` | Fetch and extract webpage text from allowlisted URL schemes. |
| `kb_search` | Query configured knowledge base or vector store; initially pluggable stub if no KB exists. |
| `db_query` | Read-only SQL SELECT with table whitelist, row limit, timeout, and SQL safety checks. |
| `file_read` | Read only configured safe directories and file types. |
| `code_run` | Execute Python/JS in a restricted sandbox with timeout, memory limit, and no host secrets. |
| `business_api_call` | Call allowlisted business APIs from declarative config; write APIs require confirmation. |
| `handoff_required` | Return structured human-confirmation requests when policy blocks automatic execution. |

## Agent Loop

The gateway runs a controlled loop:

1. Receive `/v1/chat/completions`.
2. Inject system context: current time, available tools, schema rules, security rules.
3. Call GLM-5.2.
4. Parse tool intent through three layers:
   - Native OpenAI-style `tool_calls`.
   - JSON instruction fallback.
   - Rule fallback for obvious real-time or data-access questions.
5. Validate each planned call through Policy Guard.
6. Execute allowed tools, possibly in parallel.
7. Append tool results as structured messages.
8. Call GLM-5.2 again for final answer.
9. Repeat until no more tools are needed or limits are reached.
10. Return OpenAI-compatible response, optionally with `tool_trace`.

Default limits:

| Setting | Default |
|---|---:|
| `max_tool_rounds` | 4 |
| `max_parallel_tools` | 4 |
| `default_tool_timeout_ms` | 10000 |
| `max_tool_result_chars` | 12000 |
| `max_total_tool_context_chars` | 40000 |

## Deployment Topology

`tool-gateway` should run on the relay/server hosting `new-api` and `portal`, not on the H200 server. H200 should stay focused on inference.

Target topology:

```text
External client
  -> New API
  -> tool-gateway
  -> H200 vLLM raw endpoint

portal
  -> New API for user chat billing
  -> tool-gateway direct APIs for admin testing/config

tool-gateway
  -> search provider
  -> MySQL readonly account
  -> Redis
  -> KB/vector store
  -> safe file volume
  -> code sandbox
  -> business APIs
```

Recommended raw model backend for `tool-gateway`:

```text
MODEL_BASE_URL=http://DOCKER_BRIDGE_GATEWAY:8000/v1
MODEL_NAME=glm-5.2
```

Do not route `tool-gateway` through `glm-proxy` by default, because time/search/tool logic would be duplicated. Keep `glm-proxy` as a compatibility endpoint.

## New API Integration

Add a new OpenAI-compatible New API channel:

| Field | Value |
|---|---|
| Name | `glm-5.2-tool-gateway` |
| Base URL | `http://tool-gateway:3010` |
| Model mapping | `{"z-ai/glm-5.2-tool":"glm-5.2-tool"}` |
| Groups | Pro, Max initially; optionally Lite later |
| Auto ban | Off or conservative |

Model naming:

| Model | Route |
|---|---|
| `z-ai/glm-5.2` | New API -> H200 vLLM |
| `z-ai/glm-5.2-search` | Existing proxy/search path, later migrate into tool-gateway |
| `z-ai/glm-5.2-tool` | New API -> tool-gateway -> H200 vLLM |
| `z-ai/glm-5.2-agent` | Future longer-running session workflows |

## Portal Integration

Portal user chat should route through New API with `z-ai/glm-5.2-tool` so billing, quota, user tokens, and groups remain centralized.

Portal admin features can call `tool-gateway` directly:

- list tools
- test a tool
- inspect tool traces
- inspect confirmation requests

Admin UI is optional for the first implementation. Config files and logs are enough for MVP.

## Security Requirements

- All direct `tool-gateway` APIs require service API key or trusted internal network.
- Tool execution never trusts model output directly.
- Every tool argument is JSON-schema validated.
- Database tool uses read-only credentials and enforces SELECT-only queries.
- File tool restricts access to configured safe directories.
- Code execution is isolated from service process and host secrets.
- Business write APIs require confirmation.
- L4 operations are disabled unless explicitly enabled by administrator config.
- Tool results are truncated before being sent back to the model.
- Secrets never appear in tool traces or final responses.

## Audit and Storage

MVP can write JSONL logs to disk. Production can add MySQL tables later.

Log records:

- agent run ID
- tenant ID
- user ID
- model
- selected tools
- argument summary
- risk level
- duration
- status
- result summary
- error summary
- confirmation status

## Implementation Phases

### Phase 1: Safe MVP

- Add `tool-gateway` service.
- Implement `/health`, `/v1/models`, `/v1/chat/completions`, `/tools/list`, `/tools/call`.
- Implement `time_now`, `calculator`, `web_search`, `web_fetch`.
- Implement native + JSON fallback tool planning.
- Add New API route for `z-ai/glm-5.2-tool`.

### Phase 2: Private Data Tools

- Add `kb_search`.
- Add read-only `db_query`.
- Add `file_read`.
- Add stronger audit logs.

### Phase 3: Sandboxed Compute

- Add `code_run` with strict runtime isolation.
- Add file/result size limits.
- Add admin-only enable switch.

### Phase 4: Business APIs and Confirmations

- Add declarative `business_api_call`.
- Add confirmation APIs.
- Add portal admin testing surfaces if needed.

### Phase 5: Consolidation

- Migrate current `glm-proxy` time/search behavior into `tool-gateway`.
- Keep compatibility routes until existing clients are migrated.
- Add richer streaming support for tool call deltas.

## Validation Plan

MVP validation must cover:

- Health endpoint returns OK.
- `/v1/models` returns `glm-5.2-tool`.
- Normal chat without tools still works.
- Current-time question triggers `time_now`.
- Arithmetic question triggers `calculator`.
- Real-time/latest question triggers `web_search`.
- URL summary triggers `web_fetch`.
- Tool failures produce safe final answers.
- Invalid tool arguments are rejected or repaired once.
- Direct `/tools/call` respects risk and schema policy.
- New API can route `z-ai/glm-5.2-tool` to `tool-gateway`.

## Non-Goals for First Release

- Full portal UI for tool registry management.
- Public exposure of `/tools/call`.
- Unrestricted code execution.
- Write database access.
- Fully OpenAI-compatible streaming tool-call deltas.
- Automatic production deployment without explicit operator command.
