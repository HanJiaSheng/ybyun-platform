import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

import {
  buildCashierDetail,
  buildFinanceMonitor,
} from "../lib/finance-monitor.mjs";

const NOW = new Date("2026-07-16T04:00:00.000Z");

function accountingOrders() {
  return [
    {
      id: "wallet-recharge-100",
      userId: "user_1",
      userEmail: "demo@example.com",
      type: "wallet_recharge",
      channel: "alipay",
      amount: 100,
      status: "paid",
      tradeNo: "ALI-100",
      createdAt: "2026-07-16T01:00:00.000Z",
      paidAt: "2026-07-16T01:01:00.000Z",
    },
    {
      id: "wallet-plan-99",
      userId: "user_1",
      userEmail: "demo@example.com",
      type: "plan_purchase",
      channel: "wallet",
      amount: 99,
      status: "paid",
      walletDebitedAt: "2026-07-16T02:00:00.000Z",
      packageCreditedAt: "2026-07-16T02:00:01.000Z",
      createdAt: "2026-07-16T02:00:00.000Z",
      paidAt: "2026-07-16T02:00:01.000Z",
    },
    {
      id: "manual-adjustment-50",
      userId: "user_1",
      userEmail: "demo@example.com",
      type: "manual_wallet_recharge",
      channel: "manual",
      amount: 50,
      status: "paid",
      createdAt: "2026-07-16T03:00:00.000Z",
      paidAt: "2026-07-16T03:00:01.000Z",
    },
    {
      id: "manual-offline-cash-40",
      userId: "user_1",
      userEmail: "demo@example.com",
      type: "manual_wallet_recharge",
      channel: "offline_payment",
      fundingSource: "offline_payment",
      cashReceived: true,
      amount: 40,
      status: "paid",
      tradeNo: "OFFLINE-40",
      createdAt: "2026-07-16T03:10:00.000Z",
      paidAt: "2026-07-16T03:10:01.000Z",
    },
    {
      id: "pending-recharge-500",
      userId: "user_1",
      userEmail: "demo@example.com",
      type: "wallet_recharge",
      channel: "alipay",
      amount: 500,
      status: "pending",
      createdAt: "2026-07-16T03:30:00.000Z",
    },
  ];
}

async function orderAccountingApi() {
  try {
    return await import("../lib/order-accounting.mjs");
  } catch (error) {
    assert.fail(`order accounting module must exist: ${error.message}`);
  }
}

test("order accounting separates external cash, revenue, wallet consumption and adjustments", async () => {
  const {
    summarizeOrderAccounting,
    isExternalCashOrder,
    isConsumptionOrder,
  } = await orderAccountingApi();
  const orders = accountingOrders();

  assert.deepEqual(summarizeOrderAccounting(orders), {
    externalCashReceived: 140,
    recognizedRevenue: 99,
    walletConsumption: 99,
    manualAdjustments: 50,
  });

  assert.equal(isExternalCashOrder(orders[0]), true);
  assert.equal(isConsumptionOrder(orders[0]), false);
  assert.equal(isExternalCashOrder(orders[1]), false);
  assert.equal(isConsumptionOrder(orders[1]), true);
  assert.equal(isExternalCashOrder(orders[2]), false);
  assert.equal(isConsumptionOrder(orders[2]), false);
  assert.equal(isExternalCashOrder(orders[3]), true);
  assert.equal(isConsumptionOrder(orders[3]), false);
  assert.equal(isExternalCashOrder(orders[4]), true);
});

test("cashier totals paid ledger entries only and returns accounting subtotals", () => {
  const [funding, consumption, adjustment, , pending] = accountingOrders();
  const result = buildCashierDetail({
    orders: [funding, consumption, adjustment, pending],
  }, {
    startDate: "2026-07-16",
    endDate: "2026-07-16",
  });

  assert.equal(result.rows.length, 4);
  assert.equal(result.totalAmount, 249);
  assert.notEqual(result.totalAmount, 749);
  assert.equal(result.externalCashReceived, 100);
  assert.equal(result.recognizedRevenue, 99);
  assert.equal(result.walletConsumption, 99);
  assert.equal(result.manualAdjustments, 50);
});

test("finance monitor excludes default manual adjustments from cash and missing-trade risks", () => {
  const result = buildFinanceMonitor({
    now: NOW,
    days: 1,
    orders: accountingOrders(),
  });

  assert.equal(result.today.received, 140);
  assert.equal(result.today.cashIn, 140);
  assert.equal(result.today.walletConsumption, 99);
  assert.equal(result.risks.paidWithoutTradeNo, 0);
});

test("admin quick recharge form records the funding source and payment reference", async () => {
  const [indexHtml, adminHtml] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/admin.html", import.meta.url), "utf8"),
  ]);

  for (const source of [indexHtml, adminHtml]) {
    const form = source.match(/<form id="rechargeForm"[\s\S]*?<\/form>/)?.[0] || "";
    assert.match(form, /<select[^>]*name="fundingSource"[^>]*>\s*<option[^>]*value="adjustment"/);
    assert.match(form, /<input[^>]*name="tradeNo"/);
  }
});

test("cashier and profit copy distinguish cash, revenue and manual adjustments", async () => {
  const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const profitStart = appSource.indexOf('} else if (tab === "profit")');
  const cashierStart = appSource.indexOf('} else if (tab === "cashier")', profitStart);
  const invoiceStart = appSource.indexOf('} else if (tab === "invoices")', cashierStart);
  assert.ok(profitStart >= 0 && cashierStart > profitStart && invoiceStart > cashierStart);

  const profitBlock = appSource.slice(profitStart, cashierStart);
  const cashierBlock = appSource.slice(cashierStart, invoiceStart);
  assert.match(profitBlock, /消费确认/);
  assert.doesNotMatch(profitBlock, /实收/);
  assert.match(cashierBlock, /外部实收/);
  assert.match(cashierBlock, /消费确认/);
  assert.match(cashierBlock, /人工调账/);
});

test("dashboard revenue is sourced from the shared recognized-revenue ledger", async () => {
  const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const start = serverSource.indexOf("function summarize(store)");
  const end = serverSource.indexOf("function fallbackFinanceUsageRows", start);
  assert.ok(start >= 0 && end > start);
  const block = serverSource.slice(start, end);

  assert.match(block, /summarizeOrderAccounting\(store\.orders\)/);
  assert.match(block, /totalRevenue:\s*accounting\.recognizedRevenue/);
});

test("manual balance entry persists an explicit adjustment or evidenced offline payment", async () => {
  const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const start = serverSource.indexOf('pathname === "/api/recharges" && req.method === "POST"');
  const end = serverSource.indexOf('pathname.startsWith("/api/orders/")', start);
  assert.ok(start >= 0 && end > start);
  const block = serverSource.slice(start, end);

  assert.match(block, /fundingSource/);
  assert.match(block, /offline_payment/);
  assert.match(block, /cashReceived/);
  assert.match(block, /tradeNo/);
});

test("offline payment references are idempotent and cannot credit two ledger entries", async () => {
  const { manualCashReceiptDecision } = await orderAccountingApi();
  assert.equal(typeof manualCashReceiptDecision, "function");
  const existing = accountingOrders()[3];

  assert.equal(manualCashReceiptDecision([existing], {
    userId: existing.userId,
    amount: existing.amount,
    tradeNo: " offline-40 ",
  }).kind, "replay");
  assert.equal(manualCashReceiptDecision([existing], {
    userId: "other-user",
    amount: existing.amount,
    tradeNo: "OFFLINE-40",
  }).kind, "conflict");
  assert.equal(manualCashReceiptDecision([existing], {
    userId: existing.userId,
    amount: 41,
    tradeNo: "OFFLINE-40",
  }).kind, "conflict");
  assert.equal(manualCashReceiptDecision([existing], {
    userId: existing.userId,
    amount: existing.amount,
    tradeNo: "OFFLINE-NEW",
  }).kind, "new");

  const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
  const start = serverSource.indexOf('pathname === "/api/recharges" && req.method === "POST"');
  const end = serverSource.indexOf('pathname.startsWith("/api/orders/")', start);
  const block = serverSource.slice(start, end);
  assert.match(block, /manualCashReceiptDecision\s*\(/);
  assert.ok(
    block.indexOf("manualCashReceiptDecision") < block.indexOf("user.walletBalance ="),
    "duplicate evidence must be rejected before changing the wallet",
  );
});

test("legacy direct plan recharge orders migrate once into consumption orders", async () => {
  const { migrateLegacyPlanRechargeOrders, isConsumptionOrder } = await orderAccountingApi();
  const order = {
    id: "legacy-plan-1",
    userId: "user-1",
    planId: "plan-lite",
    type: "plan_recharge",
    channel: "epay",
    amount: 29,
    credits: 500_000,
    status: "paid",
  };
  const first = migrateLegacyPlanRechargeOrders([order], "2026-08-20T00:00:00.000Z");
  const second = migrateLegacyPlanRechargeOrders([order], "2026-08-21T00:00:00.000Z");

  assert.equal(first.migrated, 1);
  assert.equal(second.migrated, 0);
  assert.equal(order.type, "plan_purchase");
  assert.equal(order.legacyType, "plan_recharge");
  assert.equal(order.accountingMigratedAt, "2026-08-20T00:00:00.000Z");
  assert.equal(isConsumptionOrder(order), true);

  const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(serverSource, /migrateLegacyPlanRechargeOrders\(store\.orders/);
});

test("cashier periods use payment time for paid orders and creation time for pending orders", () => {
  const result = buildCashierDetail({
    orders: [
      {
        id: "paid-next-day",
        type: "wallet_recharge",
        status: "paid",
        amount: 10,
        createdAt: "2026-07-15T10:00:00.000Z",
        paidAt: "2026-07-16T02:00:00.000Z",
      },
      {
        id: "pending-today",
        type: "wallet_recharge",
        status: "pending",
        amount: 20,
        createdAt: "2026-07-16T03:00:00.000Z",
      },
      {
        id: "paid-yesterday",
        type: "wallet_recharge",
        status: "paid",
        amount: 30,
        createdAt: "2026-07-16T03:00:00.000Z",
        paidAt: "2026-07-15T04:00:00.000Z",
      },
    ],
  }, { startDate: "2026-07-16", endDate: "2026-07-16" });

  assert.deepEqual(result.rows.map((row) => row.orderId), ["paid-next-day", "pending-today"]);
  assert.equal(result.totalAmount, 10);
});
