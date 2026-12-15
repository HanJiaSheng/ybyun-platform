import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildCustomerApiKeyUsage } from "../lib/api-key-usage.mjs";

test("customer API Key usage aggregates lifetime totals and a bounded trend for only the signed-in gateway user", async () => {
  const captured = [];
  const pool = {
    async execute(sql, params) {
      captured.push({ sql, params });
      if (/GROUP BY token_id/.test(sql)) {
        return [[
          { tokenId: 31, tokenName: "生产 Key", model: "qwen3.7-max", calls: 2, quota: 200, promptTokens: 120, completionTokens: 30, lastCalledAt: 1785326400 },
          { tokenId: 31, tokenName: "生产 Key", model: "minimax-m3", calls: 1, quota: 30, promptTokens: 10, completionTokens: 5, lastCalledAt: 1785412800 },
          { tokenId: 31, tokenName: "生产 Key", model: "deepseek-v4-flash", calls: 1, quota: 100, promptTokens: 50, completionTokens: 10, lastCalledAt: 1784635200 },
          { tokenId: 99, tokenName: "legacy-key", model: "qwen3.7-max", calls: 2, quota: 70, promptTokens: 30, completionTokens: 8, lastCalledAt: 1785240000 },
        ]];
      }
      return [[
        { model: "qwen3.7-max", day: "2026-07-28", calls: 2, quota: 70, promptTokens: 30, completionTokens: 8 },
        { model: "qwen3.7-max", day: "2026-07-29", calls: 2, quota: 200, promptTokens: 120, completionTokens: 30 },
        { model: "minimax-m3", day: "2026-07-30", calls: 1, quota: 30, promptTokens: 10, completionTokens: 5 },
      ]];
    },
  };

  const result = await buildCustomerApiKeyUsage(pool, {
    gatewayUserId: 7,
    days: 7,
    now: new Date("2026-07-30T23:00:00+08:00"),
    apiKeys: [
      { id: "key_prod", gatewayTokenId: 31, name: "生产 Key", prefix: "sk-prod", status: "active" },
      { id: "key_unused", gatewayTokenId: 88, name: "备用 Key", prefix: "sk-back", status: "active" },
    ],
    supplementalUsage: [
      {
        id: "usage_tool_recent",
        source: "qiniu-tool",
        gatewayTokenId: 31,
        model: "tool/web_search",
        conversationModel: "qwen3.7-max",
        tool: "web_search",
        cost: 25,
        promptTokens: 900,
        completionTokens: 800,
        createdAt: "2026-07-30T21:00:00+08:00",
      },
      {
        id: "usage_tool_recent",
        source: "qiniu-tool",
        gatewayTokenId: 31,
        model: "tool/web_search",
        conversationModel: "qwen3.7-max",
        cost: 999,
        createdAt: "2026-07-30T22:00:00+08:00",
      },
      {
        id: "usage_tool_old",
        source: "qiniu-tool",
        gatewayTokenId: 31,
        model: "tool/web_search",
        conversationModel: "qwen3.7-max",
        cost: 40,
        createdAt: "2026-07-20T09:00:00+08:00",
      },
      {
        id: "usage_media_ignored",
        source: "qiniu-media",
        gatewayTokenId: 31,
        model: "qiniu/kling-v2-1-image",
        cost: 500,
        createdAt: "2026-07-30T10:00:00+08:00",
      },
      {
        id: "usage_missing_token",
        source: "qiniu-tool",
        model: "tool/web_search",
        cost: 500,
        createdAt: "2026-07-30T10:00:00+08:00",
      },
    ],
  });

  assert.equal(captured.length, 2);
  assert.match(captured[0].sql, /WHERE type = 2 AND user_id = \?/);
  assert.match(captured[0].sql, /token_id AS tokenId/);
  assert.doesNotMatch(captured[0].sql, /created_at >=/);
  assert.deepEqual(captured[0].params, [7]);
  assert.match(captured[1].sql, /TIMESTAMPADD\(SECOND, created_at/);
  assert.match(captured[1].sql, /created_at >= \?/);
  assert.equal(captured[1].params[0], 7);
  assert.equal(result.available, true);
  assert.deepEqual(result.billingPolicy, {
    source: "combined",
    quotaAuthoritative: true,
    completionIncludesReasoning: true,
    toolChargesAttributedToConversationModel: true,
    toolResultsCountAsNextPrompt: true,
  });
  assert.deepEqual(result.summary, {
    calls: 6,
    quota: 465,
    promptTokens: 210,
    completionTokens: 53,
    totalTokens: 263,
    keyCount: 3,
    activeKeyCount: 2,
    modelCount: 3,
  });
  assert.deepEqual(result.windowSummary, {
    calls: 5,
    quota: 325,
    promptTokens: 160,
    completionTokens: 43,
    totalTokens: 203,
    modelCount: 2,
  });
  assert.deepEqual(result.keys.map(({ id, gatewayTokenId, name, status, calls, quota, totalTokens }) => ({ id, gatewayTokenId, name, status, calls, quota, totalTokens })), [
    { id: "key_prod", gatewayTokenId: 31, name: "生产 Key", status: "active", calls: 4, quota: 395, totalTokens: 225 },
    { id: "gateway-99", gatewayTokenId: 99, name: "legacy-key", status: "deleted", calls: 2, quota: 70, totalTokens: 38 },
    { id: "key_unused", gatewayTokenId: 88, name: "备用 Key", status: "active", calls: 0, quota: 0, totalTokens: 0 },
  ]);
  assert.deepEqual(result.keys[0].models, [
    { name: "qwen3.7-max", calls: 2, quota: 265, promptTokens: 120, completionTokens: 30, totalTokens: 150 },
    { name: "deepseek-v4-flash", calls: 1, quota: 100, promptTokens: 50, completionTokens: 10, totalTokens: 60 },
    { name: "minimax-m3", calls: 1, quota: 30, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  ]);
  assert.deepEqual(result.models, [
    { name: "qwen3.7-max", calls: 4, quota: 335, promptTokens: 150, completionTokens: 38, totalTokens: 188 },
    { name: "deepseek-v4-flash", calls: 1, quota: 100, promptTokens: 50, completionTokens: 10, totalTokens: 60 },
    { name: "minimax-m3", calls: 1, quota: 30, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  ]);
  assert.deepEqual(result.windowModels, [
    { name: "qwen3.7-max", calls: 4, quota: 295, promptTokens: 150, completionTokens: 38, totalTokens: 188 },
    { name: "minimax-m3", calls: 1, quota: 30, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  ]);
  assert.deepEqual(result.trend.filter((item) => item.calls > 0), [
    { day: "2026-07-28", calls: 2, quota: 70, promptTokens: 30, completionTokens: 8, totalTokens: 38 },
    { day: "2026-07-29", calls: 2, quota: 200, promptTokens: 120, completionTokens: 30, totalTokens: 150 },
    { day: "2026-07-30", calls: 1, quota: 55, promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  ]);
  assert.equal(result.keys[0].lastUsedAt, new Date("2026-07-30T21:00:00+08:00").toISOString());
  assert.deepEqual(result.includedUsageIds, ["usage_tool_recent", "usage_tool_old"]);
});

test("customer API Key usage keeps a zero-usage key visible when gateway logs are unavailable", async () => {
  const result = await buildCustomerApiKeyUsage(null, {
    gatewayUserId: 7,
    days: 7,
    now: new Date("2026-07-30T12:00:00+08:00"),
    apiKeys: [{ id: "key_unused", gatewayTokenId: 88, name: "备用 Key", prefix: "sk-back", status: "active" }],
  });

  assert.equal(result.available, false);
  assert.equal(result.keys.length, 1);
  assert.equal(result.keys[0].calls, 0);
  assert.equal(result.trend.length, 7);
  assert.deepEqual(result.includedUsageIds, []);
});

test("legacy tool charges without a conversation model affect quota but never create a tool model or call", async () => {
  const result = await buildCustomerApiKeyUsage(null, {
    gatewayUserId: 7,
    apiKeys: [{ id: "key_prod", gatewayTokenId: 31, name: "Production Key", status: "active" }],
    supplementalUsage: [{
      id: "legacy_search",
      source: "qiniu-tool",
      gatewayTokenId: 31,
      model: "qiniu/search",
      cost: 25,
      createdAt: "2026-07-30T21:00:00+08:00",
    }],
    now: new Date("2026-07-30T23:00:00+08:00"),
  });

  assert.equal(result.summary.calls, 0);
  assert.equal(result.summary.quota, 25);
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.keys[0].models, []);
});

test("customer usage dashboard embeds API Key usage instead of splitting it into a tab", async () => {
  const [index, admin, app, server] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/admin.html", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../server.js", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(index, /data-tab="usage-api-keys"/);
  assert.doesNotMatch(admin, /data-tab="usage-api-keys"/);
  assert.match(index, /data-panel="usage-records"[\s\S]*?id="cUsageDashboard"[\s\S]*?id="cApiKeyUsageDashboard"/);
  assert.match(admin, /data-panel="usage-records"[\s\S]*?id="cUsageDashboard"[\s\S]*?id="cApiKeyUsageDashboard"/);
  assert.match(index, /id="cApiKeyUsageDashboard"/);
  assert.match(index, /id="apiKeyUsageRefresh"/);
  assert.match(app, /function loadCustomerApiKeyUsage\(/);
  assert.match(app, /renderCustomerApiKeyUsage\(/);
  assert.match(app, /历史累计已扣额度/);
  assert.match(app, /已包含搜索工具费用/);
  assert.match(app, /\/api\/customer\/api-key-usage\?days=7/);
  assert.match(app, /if \(view === "usage"\) loadCustomerApiKeyUsage\(\);/);
  assert.doesNotMatch(app, /tab\.dataset\.tab === "usage-api-keys"/);
  assert.match(server, /pathname === "\/api\/customer\/api-key-usage" && req\.method === "GET"/);
  assert.match(server, /gatewayUserId: user\.gatewayUserId/);
  assert.match(server, /apiKeyUsageRateLimiter/);
  assert.doesNotMatch(app, /source === "qiniu-tool"\) return/);
});
