import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFinanceMonitor,
  buildProfitAnalysis,
  buildTechDailyReport,
  buildTokenLogDetail,
  dayKey,
  quotaToCNY,
} from "../lib/finance-monitor.mjs";

const NOW = new Date("2026-07-16T04:00:00.000Z");

test("dayKey uses the platform Asia/Shanghai accounting day", () => {
  assert.equal(dayKey("2026-07-15T16:30:00.000Z"), "2026-07-16");
  assert.equal(dayKey("2026-07-15T15:59:59.000Z"), "2026-07-15");
});

test("buildFinanceMonitor reconciles orders, receipts, invoices and live gateway usage", () => {
  const result = buildFinanceMonitor({
    now: NOW,
    days: 3,
    orders: [
      {
        id: "paid-today",
        amount: 199,
        status: "paid",
        tradeNo: "WX-001",
        createdAt: "2026-07-16T01:00:00.000Z",
        paidAt: "2026-07-16T02:00:00.000Z",
      },
      {
        id: "pending-today",
        amount: 99,
        status: "pending",
        createdAt: "2026-07-16T03:00:00.000Z",
      },
      {
        id: "paid-before",
        amount: 100,
        status: "paid",
        tradeNo: "ALI-001",
        createdAt: "2026-07-14T01:00:00.000Z",
        paidAt: "2026-07-15T02:00:00.000Z",
      },
    ],
    invoices: [
      {
        id: "invoice-1",
        amount: 199,
        status: "issued",
        orderIds: ["paid-today"],
        createdAt: "2026-07-16T02:30:00.000Z",
      },
    ],
    usageRows: [
      {
        day: "2026-07-16",
        calls: 6,
        promptTokens: 458,
        completionTokens: 2960,
        cacheTokens: 100,
        quota: 6181,
        unmappedCalls: 2,
      },
      {
        day: "2026-07-15",
        calls: 4,
        promptTokens: 200,
        completionTokens: 300,
        cacheTokens: 20,
        quota: 900,
        unmappedCalls: 0,
      },
    ],
  });

  assert.deepEqual(result.today, {
    receivable: 298,
    received: 199,
    cashIn: 199,
    walletConsumption: 0,
    invoiced: 199,
    difference: 99,
    calls: 6,
    promptTokens: 458,
    completionTokens: 2960,
    totalTokens: 3418,
    cacheHitTokens: 100,
    cacheMissTokens: 358,
    billedQuota: 6181,
  });
  assert.equal(result.month.received, 299);
  assert.equal(result.month.invoiced, 199);
  assert.equal(result.month.collectionRate, 299 / 398);
  assert.equal(result.month.invoiceRate, 199 / 299);
  assert.deepEqual(result.risks, {
    pendingOrders: 1,
    overduePendingOrders: 0,
    paidWithoutTradeNo: 0,
    unmappedUsageCalls: 2,
    uninvoicedPaidOrders: 1,
  });
  assert.deepEqual(result.series.map((item) => item.day), [
    "2026-07-14",
    "2026-07-15",
    "2026-07-16",
  ]);
});

test("buildFinanceMonitor returns safe zero values for an empty period", () => {
  const result = buildFinanceMonitor({ now: NOW, days: 1 });

  assert.equal(result.today.receivable, 0);
  assert.equal(result.month.collectionRate, 0);
  assert.equal(result.month.invoiceRate, 0);
  assert.equal(result.series.length, 1);
  assert.deepEqual(result.risks, {
    pendingOrders: 0,
    overduePendingOrders: 0,
    paidWithoutTradeNo: 0,
    unmappedUsageCalls: 0,
    uninvoicedPaidOrders: 0,
  });
});

test("rejected invoices do not count as invoiced and stale pending orders are flagged", () => {
  const result = buildFinanceMonitor({
    now: NOW,
    days: 2,
    orders: [
      {
        id: "stale",
        amount: 50,
        status: "pending",
        createdAt: "2026-07-14T01:00:00.000Z",
      },
      {
        id: "paid-no-trade",
        amount: 80,
        status: "paid",
        createdAt: "2026-07-16T01:00:00.000Z",
        paidAt: "2026-07-16T01:01:00.000Z",
      },
    ],
    invoices: [
      {
        id: "rejected",
        amount: 80,
        status: "rejected",
        orderId: "paid-no-trade",
        createdAt: "2026-07-16T02:00:00.000Z",
      },
    ],
  });

  assert.equal(result.today.invoiced, 0);
  assert.equal(result.risks.overduePendingOrders, 1);
  assert.equal(result.risks.paidWithoutTradeNo, 1);
  assert.equal(result.risks.uninvoicedPaidOrders, 1);
});

test("cash receipts follow payment time and only issued invoices count as invoiced", () => {
  const result = buildFinanceMonitor({
    now: NOW,
    days: 3,
    orders: [
      {
        id: "created-before-paid-today",
        amount: 120,
        status: "paid",
        tradeNo: "WX-120",
        createdAt: "2026-07-14T01:00:00.000Z",
        paidAt: "2026-07-16T01:00:00.000Z",
      },
    ],
    invoices: [
      {
        id: "approved-not-issued",
        amount: 120,
        status: "approved",
        orderIds: ["created-before-paid-today"],
        createdAt: "2026-07-16T02:00:00.000Z",
      },
    ],
  });

  assert.equal(result.today.receivable, 0);
  assert.equal(result.today.received, 120);
  assert.equal(result.today.invoiced, 0);
  assert.equal(result.risks.uninvoicedPaidOrders, 1);
});

test("wallet funding and wallet spending are separated instead of doubling external cash receipts", () => {
  const orders = [
    {
      id: "wallet-funding-100",
      userId: "user_wallet",
      userEmail: "wallet@example.com",
      type: "wallet_recharge",
      channel: "alipay",
      amount: 100,
      status: "paid",
      tradeNo: "ALI-WALLET-100",
      createdAt: "2026-07-16T01:00:00.000Z",
      paidAt: "2026-07-16T01:01:00.000Z",
    },
    {
      id: "wallet-plan-spend-99",
      userId: "user_wallet",
      userEmail: "wallet@example.com",
      type: "plan_purchase",
      channel: "wallet",
      amount: 99,
      status: "paid",
      walletDebitedAt: "2026-07-16T02:00:00.000Z",
      packageCreditedAt: "2026-07-16T02:00:01.000Z",
      createdAt: "2026-07-16T02:00:00.000Z",
      paidAt: "2026-07-16T02:00:01.000Z",
    },
  ];

  const result = buildFinanceMonitor({ now: NOW, days: 1, orders });

  assert.equal(result.today.receivable, 100);
  assert.equal(result.today.received, 100);
  assert.equal(result.today.cashIn, 100);
  assert.equal(result.today.walletConsumption, 99);
  assert.equal(result.today.difference, 0);
  assert.equal(result.month.receivable, 100);
  assert.equal(result.month.received, 100);
  assert.equal(result.month.walletConsumption, 99);
  assert.equal(result.month.collectionRate, 1);
  assert.equal(result.series[0].receivable, 100);
  assert.equal(result.series[0].received, 100);
  assert.equal(result.series[0].walletConsumption, 99);
  assert.equal(result.risks.paidWithoutTradeNo, 0);
  assert.equal(result.risks.uninvoicedPaidOrders, 1);
});

test("profit analysis recognizes the wallet consumption once and excludes wallet funding", async () => {
  const result = await buildProfitAnalysis(null, {
    users: [{ id: "user_wallet", email: "wallet@example.com" }],
    orders: [
      {
        id: "wallet-funding-100",
        userId: "user_wallet",
        userEmail: "wallet@example.com",
        type: "wallet_recharge",
        channel: "alipay",
        amount: 100,
        status: "paid",
        tradeNo: "ALI-WALLET-100",
        createdAt: "2026-07-16T01:00:00.000Z",
        paidAt: "2026-07-16T01:01:00.000Z",
      },
      {
        id: "wallet-plan-spend-99",
        userId: "user_wallet",
        userEmail: "wallet@example.com",
        type: "plan_purchase",
        channel: "wallet",
        amount: 99,
        status: "paid",
        createdAt: "2026-07-16T02:00:00.000Z",
        paidAt: "2026-07-16T02:00:01.000Z",
      },
    ],
  }, {
    startDate: "2026-07-16",
    endDate: "2026-07-16",
  });

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].email, "wallet@example.com");
  assert.equal(result.rows[0].orderCount, 1);
  assert.equal(result.rows[0].received, 99);
  assert.equal(result.rows[0].profit, 99);
  assert.equal(result.totalReceived, 99);
  assert.equal(result.totalProfit, 99);
});

test("normalizes gateway field variants, clamps cache tokens and ignores closed orders", () => {
  assert.equal(dayKey(), "");
  assert.equal(dayKey("not-a-date"), "");
  const result = buildFinanceMonitor({
    now: NOW,
    days: 999,
    orders: [
      { id: "closed", amount: 999, status: "closed", createdAt: "2026-07-16T01:00:00.000Z" },
      { id: "paid", amount: 10, status: "paid", tradeNo: "T-10", createdAt: "2026-07-16T01:00:00.000Z" },
    ],
    invoices: [
      { id: "issued", orderId: "paid", amount: 10, status: "issued", createdAt: "2026-07-16T02:00:00.000Z" },
    ],
    usageRows: [
      { day: "2026-07-16T00:00:00Z", calls: 1, prompt_tokens: 10, completion_tokens: 5, cache_tokens: 20, quota: 3, unmapped_calls: 1 },
      { day: "2026-07-16", calls: 2, promptTokens: 4, completionTokens: 1, cacheTokens: -2, quota: 2 },
    ],
  });

  assert.equal(result.series.length, 366);
  assert.equal(result.today.receivable, 10);
  assert.equal(result.today.received, 10);
  assert.equal(result.today.totalTokens, 20);
  assert.equal(result.today.cacheHitTokens, 10);
  assert.equal(result.today.cacheMissTokens, 4);
  assert.equal(result.risks.unmappedUsageCalls, 1);
  assert.equal(result.risks.uninvoicedPaidOrders, 0);
});

test("request-level quota conversion keeps enough precision for reconciliation", () => {
  assert.equal(quotaToCNY(190, 6.7892), 0.00258);
  assert.equal(quotaToCNY(2652, 6.7892), 0.03601);
});

test("token log detail merges settled Qiniu tool service fees without inventing model tokens", async () => {
  const pool = {
    async execute() {
      return [[{
        id: 1,
        user_id: 7,
        username: "demo@example.com",
        token_name: "default",
        model_name: "doubao-seed-1.6-flash",
        prompt_tokens: 843,
        completion_tokens: 1637,
        quota: 190,
        use_time: 1200,
        channel_id: 6,
        ip: "127.0.0.1",
        created_at: Math.floor(new Date("2026-07-31T10:51:48+08:00").getTime() / 1000),
      }]];
    },
  };
  const result = await buildTokenLogDetail(pool, {
    startDate: "2026-07-31",
    endDate: "2026-07-31",
    usdRate: 6.7892,
    channels: [{ id: 6, name: "七牛", base_url: "https://api.qnaigc.com" }],
    supplementalUsage: [{
      id: "usage_search",
      source: "qiniu-tool",
      userId: "user_1",
      userEmail: "demo@example.com",
      model: "qiniu/search",
      promptTokens: 999,
      completionTokens: 888,
      cost: 2652,
      cnyCost: 0.036,
      createdAt: "2026-07-31T10:51:34+08:00",
    }],
  });

  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[1].model, "qiniu/search");
  assert.equal(result.rows[1].channelType, "七牛直连");
  assert.equal(result.rows[1].promptTokens, 0);
  assert.equal(result.rows[1].completionTokens, 0);
  assert.equal(result.rows[1].costCNY, 0.036);
  assert.equal(result.totalCost, 0.04);
});

test("technical daily and profit analysis include direct Qiniu tool fees once", async () => {
  const timestamp = new Date();
  const today = dayKey(timestamp);
  const pool = {
    async execute(sql) {
      if (/GROUP BY user_id/.test(sql)) {
        return [[{ user_id: 7, totalQuota: 190, calls: 1 }]];
      }
      return [[{
        day: today,
        calls: 1,
        successCalls: 1,
        failCalls: 0,
        avgMs: 100,
        p99Ms: 100,
        promptTokens: 10,
        completionTokens: 5,
        quota: 190,
      }]];
    },
  };
  const toolUsage = {
    id: "usage_search",
    source: "qiniu-tool",
    userId: "user_1",
    userEmail: "demo@example.com",
    model: "qiniu/search",
    cost: 2652,
    cnyCost: 0.036,
    createdAt: timestamp.toISOString(),
  };

  const technical = await buildTechDailyReport(pool, {
    days: 7,
    usdRate: 6.7892,
    supplementalUsage: [toolUsage],
  });
  assert.equal(technical.days[0].calls, 2);
  assert.equal(technical.days[0].successCalls, 2);
  assert.equal(technical.days[0].totalTokens, 15);
  assert.equal(technical.days[0].costCNY, 0.03858);

  const profit = await buildProfitAnalysis(pool, {
    users: [{ id: "user_1", gatewayUserId: 7, email: "demo@example.com" }],
    orders: [],
    usage: [toolUsage],
  }, {
    usdRate: 6.7892,
  });
  assert.equal(profit.rows[0].email, "demo@example.com");
  assert.equal(profit.rows[0].calls, 2);
  assert.equal(profit.rows[0].costCNY, 0.04);
});
