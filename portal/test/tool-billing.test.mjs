import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  apiKeyHash,
  findApiKeyOwner,
  quoteBillableTool,
  settledToolUsage,
} from "../lib/tool-billing.mjs";

test("Qiniu search price is converted with the same USD rate as New API", () => {
  const quote = quoteBillableTool({
    tool: "web_search",
    units: 1,
    usdCnyRate: 6.7892,
  });

  assert.equal(quote.priceCnyPerUnit, 0.036);
  assert.equal(quote.cnyCost, 0.036);
  assert.equal(quote.cost, 2652);
  assert.equal(quote.model, "qiniu/search");
});

test("unsupported or unpriced tools do not receive a billable quote", () => {
  assert.equal(quoteBillableTool({ tool: "calculator", usdCnyRate: 6.7892 }), null);
  assert.equal(quoteBillableTool({ tool: "web_search", usdCnyRate: 0 }), null);
});

test("raw New API key resolves to an active portal API key without storing the raw value", () => {
  const rawApiKey = "sk-test-billing-key";
  const users = [{
    id: "user_1",
    apiKeys: [
      { id: "key_disabled", keyHash: apiKeyHash(rawApiKey), status: "disabled" },
      { id: "key_active", keyHash: apiKeyHash(rawApiKey), status: "active", gatewayTokenId: 58 },
    ],
  }];

  const owner = findApiKeyOwner(users, rawApiKey);
  assert.equal(owner.user.id, "user_1");
  assert.equal(owner.key.id, "key_active");
  assert.equal(JSON.stringify(owner).includes(rawApiKey), false);
});

test("provider-success charges become usage records before projection finalization", () => {
  const base = {
    billingId: "bill_1",
    userId: "user_1",
    userEmail: "demo@example.com",
    gatewayTokenId: 58,
    provider: "qiniu",
    tool: "web_search",
    model: "qiniu/search",
    conversationModel: "qwen3.7-max",
    units: 1,
    unit: "request",
    rate: 2652,
    cost: 2652,
    cnyCost: 0.036,
    usdCnyRate: 6.7892,
    createdAt: "2026-07-31T03:00:00.000Z",
  };

  assert.equal(settledToolUsage({ ...base, status: "reserved" }), null);
  assert.equal(
    settledToolUsage(
      { ...base, status: "settle_pending", settledAt: "2026-07-31T03:01:00.000Z" },
      { usageId: "usage_pending" },
    ).id,
    "usage_pending",
  );
  const usage = settledToolUsage(
    { ...base, status: "settled", settledAt: "2026-07-31T03:01:00.000Z" },
    { usageId: "usage_1" },
  );
  assert.equal(usage.id, "usage_1");
  assert.equal(usage.source, "qiniu-tool");
  assert.equal(usage.model, "qwen3.7-max");
  assert.equal(usage.toolModel, "qiniu/search");
  assert.equal(usage.conversationModel, "qwen3.7-max");
  assert.equal(usage.cost, 2652);
  assert.equal(usage.promptTokens, 0);
  assert.equal(usage.completionTokens, 0);
});

test("Portal and Tool Gateway share one authenticated billing contract", async () => {
  const [server, compose, envExample] = await Promise.all([
    readFile(new URL("../server.js", import.meta.url), "utf8"),
    readFile(new URL("../../docker-compose.yml", import.meta.url), "utf8"),
    readFile(new URL("../../.env.example", import.meta.url), "utf8"),
  ]);

  assert.match(server, /pathname === "\/api\/internal\/tool-billing"/);
  assert.match(server, /findApiKeyOwner\(store\.users, rawApiKey,/);
  assert.match(server, /activeOnly: action === "reserve"/);
  assert.match(server, /processPortalToolBillingOutbox/);
  assert.match(server, /applyDurableToolBillingById/);
  assert.match(server, /source === "qiniu-tool"/);
  assert.match(server, /supplementalUsage: store\.usage/);
  assert.match(server, /QNAIGC_SEARCH_PRICE_CNY_PER_REQUEST/);
  assert.match(server, /conversationModel: model/);
  assert.equal((compose.match(/TOOL_BILLING_INTERNAL_SECRET:/g) || []).length, 2);
  assert.match(compose, /TOOL_BILLING_URL:/);
  assert.match(envExample, /^TOOL_BILLING_INTERNAL_SECRET=$/m);
});

test("Portal tool lifecycle uses the durable MySQL billing ledger", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const reserveBlock = server.slice(
    server.indexOf("async function reserveToolCharge"),
    server.indexOf("async function settleToolCharge"),
  );
  const refundBlock = server.slice(
    server.indexOf("async function refundToolCharge"),
    server.indexOf("async function applyToolBillingAction"),
  );

  assert.match(server, /applyGatewayToolBilling/);
  assert.match(server, /finalizeGatewayToolBillingProjection/);
  assert.match(server, /listGatewayToolBilling/);
  assert.match(server, /reconcileGatewayToolBillingMirror/);
  assert.match(reserveBlock, /applyDurableToolBilling\(/);
  assert.match(reserveBlock, /conversationModel/);
  assert.match(refundBlock, /applyDurableToolBillingById\(/);
  assert.doesNotMatch(reserveBlock, /syncGatewayQuota\(/);
  assert.doesNotMatch(refundBlock, /syncGatewayQuota\(/);
  assert.doesNotMatch(refundBlock, /adjustGatewayDirectQuota\(/);
});

test("New API quota cache is disabled while Portal owns direct MySQL tool charges", async () => {
  const [compose, installScript] = await Promise.all([
    readFile(new URL("../../docker-compose.yml", import.meta.url), "utf8"),
    readFile(new URL("../../scripts/install-server.sh", import.meta.url), "utf8"),
  ]);
  const newApiBlock = compose.slice(
    compose.indexOf("  new-api:"),
    compose.indexOf("\n  mysql:"),
  );
  const installerNewApiBlock = installScript.slice(
    installScript.indexOf("  new-api:"),
    installScript.indexOf("\n  mysql:"),
  );

  assert.doesNotMatch(newApiBlock, /REDIS_CONN_STRING/);
  assert.doesNotMatch(installerNewApiBlock, /REDIS_CONN_STRING/);
  assert.match(installScript, /TOOL_BILLING_INTERNAL_SECRET/);
  assert.match(installScript, /SOURCE_COMPOSE/);
  assert.match(installScript, /tool-gateway/);
  assert.match(installScript, /admin-portal/);
});
