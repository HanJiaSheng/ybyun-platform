import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPackageQuotaSummary } from "../lib/package-quota.mjs";

test("package quota cards reconcile issued, used and remaining credits", () => {
  const summary = buildPackageQuotaSummary(
    { packageCredits: 1_100_000, balance: 1_039_161 },
    [{ cost: 60_589 }],
  );

  assert.deepEqual(summary, {
    total: 1_100_000,
    used: 60_839,
    remaining: 1_039_161,
    detailed: 60_589,
    unitemized: 250,
  });
  assert.equal(summary.total, summary.used + summary.remaining);
});

test("legacy gateway history cannot make package usage exceed issued credits", () => {
  const summary = buildPackageQuotaSummary(
    { packageCredits: 100_000, balance: 120_000, usedCredits: 9_999_999 },
    [],
  );

  assert.deepEqual(summary, {
    total: 120_000,
    used: 0,
    remaining: 120_000,
    detailed: 0,
    unitemized: 0,
  });
});

test("customer usage screen separates the current package ledger from the seven-day model window", async () => {
  const [app, server] = await Promise.all([
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../server.js", import.meta.url), "utf8"),
  ]);

  assert.match(app, /data\.quotaSummary/);
  assert.match(app, /renderCustomerUsageDashboard\(data\.usage,\s*data\.quotaSummary\)/);
  assert.match(app, /gatewayUsage = state\.apiKeyUsage/);
  assert.match(app, /gatewayUsage\?\.windowSummary/);
  assert.match(app, /gatewayUsage\?\.windowModels/);
  assert.match(app, /for \(const it of recentItems\)/);
  assert.match(app, /for \(let i = windowDays - 1; i >= 0; i--\)/);
  assert.match(app, /const avg = total \/ windowDays/);
  assert.match(app, /x: n === 1 \?/);
  assert.match(app, /gatewaySummary\.promptTokens/);
  assert.match(app, /gatewaySummary\.completionTokens/);
  assert.match(app, /\$\("#cMetricUsage"\)\.textContent = cny\(data\.quotaSummary\.used\)/);
  assert.match(app, /totalCalls === 0 && billedCost === 0/);
  assert.match(app, /以 New API 额度账本为准/);
  assert.match(server, /quotaSummary:[^\n]*buildPackageQuotaSummary\(user, usage\)/);
  assert.match(server, /const usedCredits = buildPackageQuotaSummary\(\{ \.\.\.user, balance \}\)\.used/);

  const start = server.indexOf('if (pathname === "/api/customer/me" && req.method === "GET")');
  const end = server.indexOf('if (pathname.startsWith("/api/customer/orders/")', start);
  assert.ok(start >= 0 && end > start, "customer profile route should be present");
  const customerMeRoute = server.slice(start, end);
  assert.match(customerMeRoute, /const usage = store\.usage\.filter\(\(item\) => item\.userId === user\.id\)/);
  assert.match(customerMeRoute, /quotaSummary:[^\n]*buildPackageQuotaSummary\(user, usage\)/);
});

test("an in-progress wallet order cannot be deleted after fulfillment starts", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const start = server.indexOf('pathname.startsWith("/api/customer/orders/") && req.method === "DELETE"');
  const end = server.indexOf('pathname === "/api/customer/me" && req.method === "PATCH"', start);
  assert.ok(start >= 0 && end > start, "customer order deletion route should be present");
  const route = server.slice(start, end);
  assert.match(route, /activePlanPurchases\.has\(user\.id\)/);
  assert.match(route, /order\.channel\s*!==\s*"wallet"/);
  assert.match(route, /order\.walletDebitedAt\s*\|\|\s*order\.packageCreditedAt/);
  assert.ok(
    route.indexOf("activePlanPurchases.has(user.id)") < route.indexOf("store.orders.find"),
    "the user-level purchase lock must be checked before reading a deletable order",
  );
  assert.ok(
    route.indexOf('order.channel !== "wallet"') < route.indexOf("store.orders = store.orders.filter"),
    "external payment orders must never be deleted before payment reconciliation",
  );
  assert.ok(
    route.indexOf("order.walletDebitedAt") < route.indexOf("store.orders = store.orders.filter"),
    "fulfillment markers must be checked before deletion",
  );
});
