import test from "node:test";
import assert from "node:assert/strict";

import { executeToolCall, getToolRegistry } from "../lib/agent-tools.mjs";

function searchResponse({ ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async text() {
      return JSON.stringify(ok
        ? { data: { results: [{ title: "result", url: "https://example.com" }] } }
        : { error: { message: "search failed" } });
    },
  };
}

test("portal web_search reserves before execution and settles after success", async () => {
  const events = [];
  const result = await executeToolCall(
    getToolRegistry(),
    "web_search",
    { query: "today" },
    {
      billingScope: "test",
      config: {
        qnaigcKey: "provider-key",
        qnaigcSearchUrl: "https://api.qnaigc.com/v1/search/web",
      },
      billTool: async (input) => {
        events.push(input.action);
        return { charge: { status: input.action === "settle" ? "settled" : "reserved", cost: 2652 } };
      },
      fetchImpl: async () => {
        events.push("fetch");
        return searchResponse();
      },
    },
  );

  assert.deepEqual(events, ["reserve", "fetch", "settle"]);
  assert.equal(result.status, "ok");
  assert.equal(result.billing.status, "settled");
  assert.equal(result.billing.cost, 2652);
});

test("portal web_search refunds only when provider explicitly rejects the request", async () => {
  const events = [];
  await assert.rejects(
    executeToolCall(
      getToolRegistry(),
      "web_search",
      { query: "today" },
      {
        config: {
          qnaigcKey: "provider-key",
          qnaigcSearchUrl: "https://api.qnaigc.com/v1/search/web",
        },
        billTool: async (input) => {
          events.push(input.action);
          return { charge: { status: input.action, cost: 2652 } };
        },
        fetchImpl: async () => {
          events.push("fetch");
          return searchResponse({ ok: false, status: 400 });
        },
      },
    ),
    /search failed/,
  );

  assert.deepEqual(events, ["reserve", "fetch", "refund"]);
});

test("portal web_search keeps an unknown transport or 5xx result for reconciliation", async () => {
  for (const fetchImpl of [
    async () => searchResponse({ ok: false, status: 502 }),
    async () => { throw new TypeError("socket closed"); },
  ]) {
    const events = [];
    await assert.rejects(
      executeToolCall(
        getToolRegistry(),
        "web_search",
        { query: "today" },
        {
          config: {
            qnaigcKey: "provider-key",
            qnaigcSearchUrl: "https://api.qnaigc.com/v1/search/web",
          },
          billTool: async (input) => {
            events.push(input.action);
            return { charge: { status: input.action, cost: 2652 } };
          },
          fetchImpl,
        },
      ),
    );
    assert.deepEqual(events, ["reserve", "review"]);
  }
});

test("portal web_search never reaches Qiniu when reservation fails", async () => {
  let fetched = false;
  await assert.rejects(
    executeToolCall(
      getToolRegistry(),
      "web_search",
      { query: "today" },
      {
        config: {
          qnaigcKey: "provider-key",
          qnaigcSearchUrl: "https://api.qnaigc.com/v1/search/web",
        },
        billTool: async () => {
          const error = new Error("insufficient balance");
          error.status = 402;
          throw error;
        },
        fetchImpl: async () => {
          fetched = true;
          return searchResponse();
        },
      },
    ),
    /insufficient balance/,
  );
  assert.equal(fetched, false);
});

test("portal web_search does not refund a settlement failure", async () => {
  const events = [];
  await assert.rejects(
    executeToolCall(
      getToolRegistry(),
      "web_search",
      { query: "today" },
      {
        config: {
          qnaigcKey: "provider-key",
          qnaigcSearchUrl: "https://api.qnaigc.com/v1/search/web",
        },
        billTool: async (input) => {
          events.push(input.action);
          if (input.action === "settle") throw new Error("settlement unavailable");
          return { charge: { status: "reserved", cost: 2652 } };
        },
        fetchImpl: async () => {
          events.push("fetch");
          return searchResponse();
        },
      },
    ),
    /settlement unavailable/,
  );

  assert.deepEqual(events, ["reserve", "fetch", "settle"]);
});
