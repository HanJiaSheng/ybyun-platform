import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

async function orderRecoveryApi() {
  try {
    return await import("../lib/order-accounting-recovery.mjs");
  } catch (error) {
    assert.fail(`order accounting recovery module must exist: ${error.message}`);
  }
}

test("admin deletion hard-deletes empty wallet orders and archives financial records", async () => {
  const { adminOrderDeletionDecision } = await orderRecoveryApi();

  assert.equal(adminOrderDeletionDecision(null).status, 404);
  assert.equal(adminOrderDeletionDecision({ status: "pending", channel: "wallet" }, {
    purchaseActive: true,
  }).status, 409);

  assert.deepEqual(adminOrderDeletionDecision({
    status: "pending",
    channel: "wallet",
    walletDebitedAt: null,
    packageCreditedAt: null,
  }), { allowed: true, status: 200, reason: "", mode: "hard" });

  for (const order of [
    { status: "paid", channel: "wallet", walletDebitedAt: "2026-08-03T01:00:00Z" },
    { status: "pending", channel: "alipay" },
    { status: "closed", channel: "wechat" },
  ]) {
    const decision = adminOrderDeletionDecision(order);
    assert.deepEqual(decision, { allowed: true, status: 200, reason: "", mode: "archive" });
  }

  for (const order of [
    { status: "pending", channel: "wallet", walletDebitedAt: "2026-08-03T01:00:00Z" },
    { status: "pending", channel: "wallet", packageCreditedAt: "2026-08-03T01:00:01Z" },
  ]) {
    const decision = adminOrderDeletionDecision(order);
    assert.equal(decision.allowed, false);
    assert.equal(decision.status, 409);
  }
});

test("wallet recovery credits and finalizes a debited order exactly once", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  const user = {
    id: "user_1",
    email: "demo@example.com",
    balance: 900,
    packageCredits: 1_000,
    usedCredits: 100,
    totalPurchase: 9.9,
  };
  const order = {
    id: "order_1",
    userId: user.id,
    type: "plan_purchase",
    channel: "wallet",
    status: "pending",
    amount: 99,
    credits: 30_000_000,
    walletDebitedAt: "2026-08-03T01:00:00.000Z",
    packageCreditedAt: null,
    paidAt: null,
  };
  const store = { users: [user], orders: [order] };
  const operations = new Set();
  const audits = [];
  let saves = 0;

  const dependencies = {
    activeUserIds: new Set(),
    now: () => "2026-08-03T01:00:05.000Z",
    async syncQuota(target, credits, options) {
      assert.equal(options.kind, "package_credit");
      assert.equal(options.operationId, "order:order_1:credit");
      if (!operations.has(options.operationId)) {
        operations.add(options.operationId);
        target.balance += credits;
      }
    },
    packageUsedCredits: () => 100,
    audit(_store, category, message) {
      audits.push({ category, message });
    },
    async saveStore() {
      saves += 1;
    },
  };

  const first = await recoverWalletPlanPurchases(store, dependencies);
  const second = await recoverWalletPlanPurchases(store, dependencies);

  assert.deepEqual(first, { recovered: 1, deferred: 0 });
  assert.deepEqual(second, { recovered: 0, deferred: 0 });
  assert.equal(user.balance, 30_000_900);
  assert.equal(user.packageCredits, 30_001_000);
  assert.equal(user.totalPurchase, 108.9);
  assert.equal(user.usedCredits, 100);
  assert.equal(order.status, "paid");
  assert.equal(order.packageCreditedAt, "2026-08-03T01:00:05.000Z");
  assert.equal(order.paidAt, "2026-08-03T01:00:05.000Z");
  assert.equal(operations.size, 1);
  assert.equal(audits.length, 1);
  assert.equal(saves, 1);
});

test("wallet recovery leaves the order retryable when gateway credit is unavailable", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  const user = {
    id: "user_2",
    balance: 900,
    packageCredits: 1_000,
    usedCredits: 100,
    totalPurchase: 0,
  };
  const order = {
    id: "order_2",
    userId: user.id,
    type: "plan_purchase",
    channel: "wallet",
    status: "pending",
    amount: 9.9,
    credits: 10_000,
    walletDebitedAt: "2026-08-03T01:00:00.000Z",
    packageCreditedAt: null,
    paidAt: null,
  };
  let saves = 0;

  const result = await recoverWalletPlanPurchases(
    { users: [user], orders: [order] },
    {
      activeUserIds: new Set(),
      async syncQuota() {
        throw new Error("gateway unavailable");
      },
      packageUsedCredits: () => 100,
      audit() {},
      async saveStore() {
        saves += 1;
      },
    },
  );

  assert.deepEqual(result, { recovered: 0, deferred: 1 });
  assert.equal(order.status, "pending");
  assert.equal(order.packageCreditedAt, null);
  assert.equal(user.packageCredits, 1_000);
  assert.equal(user.totalPurchase, 0);
  assert.equal(saves, 0);
});

test("wallet recovery replays an applied gateway credit after a store write failure", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  const user = {
    id: "user_3",
    balance: 900,
    packageCredits: 1_000,
    usedCredits: 100,
    totalPurchase: 0,
  };
  const order = {
    id: "order_3",
    userId: user.id,
    type: "plan_purchase",
    channel: "wallet",
    status: "pending",
    amount: 9.9,
    credits: 10_000,
    walletDebitedAt: "2026-08-03T01:00:00.000Z",
    packageCreditedAt: null,
    paidAt: null,
  };
  const operations = new Set();
  let failSave = true;
  const dependencies = {
    activeUserIds: new Set(),
    now: () => "2026-08-03T01:00:05.000Z",
    async syncQuota(target, credits, { operationId }) {
      if (!operations.has(operationId)) {
        operations.add(operationId);
        target.balance += credits;
      }
    },
    packageUsedCredits: () => 100,
    audit() {},
    async saveStore() {
      if (failSave) {
        failSave = false;
        throw new Error("disk unavailable");
      }
    },
  };

  const first = await recoverWalletPlanPurchases({ users: [user], orders: [order] }, dependencies);
  assert.deepEqual(first, { recovered: 0, deferred: 1 });
  assert.equal(order.status, "pending");
  assert.equal(user.packageCredits, 1_000);

  const second = await recoverWalletPlanPurchases({ users: [user], orders: [order] }, dependencies);
  assert.deepEqual(second, { recovered: 1, deferred: 0 });
  assert.equal(operations.size, 1);
  assert.equal(user.balance, 10_900);
  assert.equal(user.packageCredits, 11_000);
  assert.equal(order.status, "paid");
});

test("server wires protected admin deletion plus startup and periodic wallet recovery", async () => {
  const source = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const deletionStart = source.indexOf('pathname.startsWith("/api/admin/orders/") && req.method === "DELETE"');
  const deletionEnd = source.indexOf('pathname === "/api/summary"', deletionStart);
  const deletionRoute = source.slice(deletionStart, deletionEnd);

  assert.match(deletionRoute, /adminOrderDeletionDecision\(order/);
  assert.match(deletionRoute, /activePlanPurchases\.has\(order\.userId\)/);
  assert.ok(
    deletionRoute.indexOf("adminOrderDeletionDecision") < deletionRoute.indexOf("store.orders = store.orders.filter"),
  );
  assert.match(deletionRoute, /deletion\.mode === "hard"/);
  assert.match(deletionRoute, /order\.adminHiddenAt = now\(\)/);
  assert.match(source, /orders:\s*store\.orders\.filter\(\(order\) => !order\.adminHiddenAt\)/);
  assert.match(source, /\[wallet-billing\] startup recovered/);
  assert.match(source, /\[wallet-billing\] periodic recovered/);
  assert.match(source, /operationId: `order:\$\{order\.id\}:credit`/);
});

test("wallet recovery validates dependencies, skips active users and rejects malformed orders", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  await assert.rejects(
    recoverWalletPlanPurchases({}, {}),
    /requires syncQuota and saveStore/,
  );

  const order = {
    id: "order_edge",
    userId: "user_edge",
    type: "plan_purchase",
    channel: "wallet",
    status: "pending",
    credits: 10,
    amount: 1,
    walletDebitedAt: "2026-08-03T01:00:00.000Z",
    packageCreditedAt: null,
  };
  let syncCalls = 0;
  const skipped = await recoverWalletPlanPurchases(
    { users: [], orders: [order] },
    {
      activeUserIds: new Set([order.userId]),
      async syncQuota() { syncCalls += 1; },
      async saveStore() {},
    },
  );
  assert.deepEqual(skipped, { recovered: 0, deferred: 0 });
  assert.equal(syncCalls, 0);

  const malformed = await recoverWalletPlanPurchases(
    { users: [], orders: [{ ...order, userId: "missing" }] },
    {
      async syncQuota() { syncCalls += 1; },
      async saveStore() {},
    },
  );
  assert.deepEqual(malformed, { recovered: 0, deferred: 1 });
  assert.equal(syncCalls, 0);
});

test("wallet recovery rejects unsafe frozen billing before gateway credit", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  let syncCalls = 0;
  const invalidSnapshots = [
    { amount: 0, credits: 10 },
    { amount: -1, credits: 10 },
    { amount: 1.001, credits: 10 },
    { amount: 1_000_000_000, credits: 10 },
    { amount: true, credits: 10 },
    { amount: 1, credits: true },
    { amount: 1, credits: 0 },
    { amount: 1, credits: 1.5 },
    { amount: 1, credits: Number.MAX_SAFE_INTEGER + 1 },
  ];

  for (const [index, snapshot] of invalidSnapshots.entries()) {
    const user = { id: `unsafe-user-${index}`, packageCredits: 0, totalPurchase: 0, usedCredits: 0 };
    const order = {
      id: `unsafe-order-${index}`,
      userId: user.id,
      type: "plan_purchase",
      channel: "wallet",
      status: "pending",
      walletDebitedAt: "2026-08-03T01:00:00.000Z",
      packageCreditedAt: null,
      ...snapshot,
    };
    const result = await recoverWalletPlanPurchases({ users: [user], orders: [order] }, {
      async syncQuota() { syncCalls += 1; },
      async saveStore() {},
    });
    assert.deepEqual(result, { recovered: 0, deferred: 1 });
    assert.equal(order.status, "pending");
    assert.equal(user.packageCredits, 0);
  }
  assert.equal(syncCalls, 0);
});

test("wallet recovery default projections work and failed audit entries roll back", async () => {
  const { recoverWalletPlanPurchases } = await orderRecoveryApi();
  const baseOrder = {
    id: "order_defaults",
    userId: "user_defaults",
    type: "plan_purchase",
    channel: "wallet",
    status: "pending",
    amount: 1,
    credits: 10,
    walletDebitedAt: "2026-08-03T01:00:00.000Z",
    packageCreditedAt: null,
    paidAt: null,
  };
  const user = {
    id: baseOrder.userId,
    balance: 90,
    packageCredits: 100,
    totalPurchase: 0,
    usedCredits: 10,
  };
  const success = await recoverWalletPlanPurchases(
    { users: [user], orders: [baseOrder] },
    {
      async syncQuota(target, credits) { target.balance += credits; },
      async saveStore() {},
    },
  );
  assert.deepEqual(success, { recovered: 1, deferred: 0 });
  assert.equal(user.usedCredits, 10);
  assert.ok(baseOrder.paidAt);

  const failedOrder = { ...baseOrder, id: "order_audit_rollback", status: "pending", packageCreditedAt: null, paidAt: null };
  const failedUser = { ...user, packageCredits: 100, totalPurchase: 0, usedCredits: 10 };
  const store = { users: [failedUser], orders: [failedOrder], auditLogs: [{ id: "existing" }] };
  const failed = await recoverWalletPlanPurchases(store, {
    async syncQuota() {},
    packageUsedCredits: () => 10,
    audit(target) { target.auditLogs.push({ id: "temporary" }); },
    async saveStore() { throw new Error("disk unavailable"); },
  });
  assert.deepEqual(failed, { recovered: 0, deferred: 1 });
  assert.deepEqual(store.auditLogs, [{ id: "existing" }]);
});
