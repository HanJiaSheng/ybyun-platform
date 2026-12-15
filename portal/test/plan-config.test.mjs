import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import * as planConfig from "../lib/plan-config.mjs";

const {
  mergeDefaultPlans,
  normalizePlanInput,
  normalizeRechargeAmount,
} = planConfig;
const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");

function requiredPlanConfigFunction(name) {
  assert.equal(typeof planConfig[name], "function", `${name} must be exported by plan-config.mjs`);
  return planConfig[name];
}

function sourceBetween(startMarker, endMarker, label) {
  const start = serverSource.indexOf(startMarker);
  const end = serverSource.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `${label} source block must exist`);
  return serverSource.slice(start, end);
}

const defaults = [
  {
    name: "Lite 基础版",
    code: "lite",
    price: 99,
    credits: 30_000_000,
    group: "Lite",
    description: "默认说明",
  },
];

test("restart migration preserves administrator-edited default plan fields", () => {
  const existing = [{
    id: "plan_lite",
    name: "Lite 企业试用",
    code: "lite",
    price: 129,
    credits: 25_000_000,
    group: "Enterprise-Lite",
    status: "inactive",
    description: "管理员自定义说明",
    createdAt: "2026-08-20T00:00:00.000Z",
  }];

  const result = mergeDefaultPlans(existing, defaults, {
    createId: () => "unused",
    createdAt: "2026-08-20T01:00:00.000Z",
  });

  assert.deepEqual(result, existing);
});

test("restart migration creates a missing default without rewriting custom plans", () => {
  const custom = [{
    id: "plan_custom",
    name: "自定义套餐",
    code: "custom",
    price: 8,
    credits: 1000,
    group: "Custom",
    status: "active",
  }];

  const result = mergeDefaultPlans(custom, defaults, {
    createId: () => "plan_lite",
    createdAt: "2026-08-20T01:00:00.000Z",
  });

  assert.equal(result.length, 2);
  assert.equal(result[0], custom[0]);
  assert.deepEqual(result[1], {
    id: "plan_lite",
    ...defaults[0],
    status: "active",
    createdAt: "2026-08-20T01:00:00.000Z",
  });
});

test("plan input rejects non-finite, negative, fractional and unsafe credit values", () => {
  const base = { name: "套餐", code: "safe", price: 10, credits: 1000, group: "Lite", status: "active" };
  for (const patch of [
    { price: "NaN" },
    { price: -1 },
    { price: 1.001 },
    { credits: "NaN" },
    { credits: -1 },
    { credits: 1.5 },
    { credits: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => normalizePlanInput({ ...base, ...patch }), /price|credits/i);
  }
});

test("plan input normalizes safe money and integer credits", () => {
  assert.deepEqual(normalizePlanInput({
    name: "  专业版  ",
    code: " pro ",
    price: "199.90",
    credits: "70000000",
    group: " Pro ",
    status: "active",
    description: " 说明 ",
  }), {
    name: "专业版",
    code: "pro",
    price: 199.9,
    credits: 70_000_000,
    group: "Pro",
    status: "active",
    description: "说明",
  });
});

test("manual recharge amount must be finite, positive and limited to cents", () => {
  for (const value of [undefined, "NaN", Infinity, 0, -1, 0.001, 1_000_000_000]) {
    assert.throws(() => normalizeRechargeAmount(value), /amount/i);
  }
  assert.equal(normalizeRechargeAmount("99.90"), 99.9);
});

test("plan and recharge numeric fields reject booleans, arrays and objects instead of coercing them", () => {
  const base = { name: "套餐", code: "strict", price: 10, credits: 1000, group: "Lite", status: "active" };
  const structuralValues = [true, false, [], [1], {}, { value: 1 }];

  for (const value of structuralValues) {
    assert.throws(
      () => normalizePlanInput({ ...base, price: value }),
      /price/i,
      `price must reject ${JSON.stringify(value)}`,
    );
    assert.throws(
      () => normalizePlanInput({ ...base, credits: value }),
      /credits/i,
      `credits must reject ${JSON.stringify(value)}`,
    );
    assert.throws(
      () => normalizeRechargeAmount(value),
      /amount/i,
      `recharge amount must reject ${JSON.stringify(value)}`,
    );
  }
});

test("active plan price and credits must both be strictly positive", () => {
  const base = { name: "套餐", code: "positive", price: 10, credits: 1000, group: "Lite", status: "active" };

  assert.throws(() => normalizePlanInput({ ...base, price: 0 }), /price/i);
  assert.throws(() => normalizePlanInput({ ...base, credits: 0 }), /credits/i);
});

test("default plan matching is code-only and case-insensitive", () => {
  const existing = [{
    id: "plan_existing",
    name: "Lite 管理员版本",
    code: "LITE",
    group: "Enterprise-Lite",
    price: 129,
    credits: 25_000_000,
    status: "inactive",
  }];

  const result = mergeDefaultPlans(existing, defaults, {
    createId: () => "must_not_be_created",
    createdAt: "2026-08-20T01:00:00.000Z",
  });

  assert.equal(result.length, 1);
  assert.equal(result[0], existing[0]);
});

test("a custom plan sharing the Lite group cannot suppress the missing default lite code", () => {
  const custom = [{
    id: "plan_custom_lite_group",
    name: "自定义轻量套餐",
    code: "custom-lite",
    group: "Lite",
    price: 19,
    credits: 2000,
    status: "active",
  }];

  const result = mergeDefaultPlans(custom, defaults, {
    createId: () => "plan_lite",
    createdAt: "2026-08-20T01:00:00.000Z",
  });

  assert.equal(result.length, 2);
  assert.equal(result[0], custom[0]);
  assert.equal(result[1].code, "lite");
});

test("startup quarantine disables invalid active legacy plans and preserves a valid plan exactly", () => {
  const quarantineInvalidPlans = requiredPlanConfigFunction("quarantineInvalidPlans");
  const valid = {
    id: "valid",
    name: "Pro",
    code: "pro",
    group: "Pro",
    price: 199,
    credits: 70_000_000,
    status: "active",
    description: "valid plan",
  };
  const validSnapshot = structuredClone(valid);
  const plans = [
    valid,
    { id: "negative-price", code: "bad-a", price: -1, credits: 1000, status: "active" },
    { id: "zero-price", code: "bad-b", price: 0, credits: 1000, status: "active" },
    { id: "zero-credits", code: "bad-c", price: 1, credits: 0, status: "active" },
    { id: "fractional-credits", code: "bad-d", price: 1, credits: 1.5, status: "active" },
    { id: "unsafe-credits", code: "bad-e", price: 1, credits: Number.MAX_SAFE_INTEGER + 1, status: "active" },
  ];

  const result = quarantineInvalidPlans(plans);
  const byId = new Map(result.map((plan) => [plan.id, plan]));

  assert.deepEqual(byId.get("valid"), validSnapshot);
  for (const id of ["negative-price", "zero-price", "zero-credits", "fractional-credits", "unsafe-credits"]) {
    assert.equal(byId.get(id).status, "disabled", `${id} must be disabled`);
    assert.match(String(byId.get(id).quarantineReason || ""), /price|credits/i, `${id} must record its reason`);
  }
});

test("purchase billing rejects unsafe order snapshots and returns normalized frozen values", () => {
  const normalizePurchaseBilling = requiredPlanConfigFunction("normalizePurchaseBilling");

  for (const input of [
    { amount: -1, credits: 1000 },
    { amount: 0, credits: 1000 },
    { amount: 1.001, credits: 1000 },
    { amount: 1_000_000_000, credits: 1000 },
    { amount: 1, credits: -1 },
    { amount: 1, credits: 0 },
    { amount: 1, credits: 1.5 },
    { amount: 1, credits: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => normalizePurchaseBilling(input), /amount|credits/i);
  }

  assert.deepEqual(normalizePurchaseBilling({ amount: "99.90", credits: "30000000" }), {
    amount: 99.9,
    credits: 30_000_000,
  });
});

test("server quarantines legacy plans during store normalization", () => {
  const block = sourceBetween("function normalizeStore(store)", "async function loadStore", "normalizeStore");
  assert.match(block, /quarantineInvalidPlans\(store\.plans\)/);
});

test("customer purchase validates frozen amount and credits before wallet debit", () => {
  const block = sourceBetween(
    'pathname === "/api/customer/purchases" && req.method === "POST"',
    'pathname === "/api/customer/recharges" && req.method === "POST"',
    "customer purchase",
  );
  assert.match(block, /normalizePurchaseBilling\s*\(/);
  assert.ok(
    block.indexOf("normalizePurchaseBilling") < block.indexOf("user.walletBalance ="),
    "purchase billing must be validated before wallet debit",
  );
});

test("external order fulfillment validates the frozen billing snapshot before applying credits", () => {
  const block = sourceBetween("async function fulfillOrder(store, order)", "// 易支付异步通知", "fulfillOrder");
  assert.match(block, /normalizePurchaseBilling\s*\(/);
  assert.ok(
    block.indexOf("normalizePurchaseBilling") < block.indexOf("syncGatewayQuota"),
    "fulfillment billing must be validated before gateway credit",
  );
});
