import test from "node:test";
import assert from "node:assert/strict";
import { canPurchasePlan, hasPurchasedExperiencePlan } from "../lib/plan-eligibility.mjs";

const experiencePlan = { id: "plan_trial", code: "trial", name: "体验单" };
const litePlan = { id: "plan_lite", code: "lite", name: "Lite 基础版" };

test("experience plan can be purchased when only other plans were bought", () => {
  const orders = [{ userId: "user_1", planId: "plan_lite", planCode: "lite", type: "plan_purchase", status: "paid" }];
  assert.equal(canPurchasePlan(orders, "user_1", experiencePlan), true);
});

test("experience plan is unavailable after one successful purchase", () => {
  const orders = [{ userId: "user_1", planId: "plan_trial", planCode: "trial", type: "plan_purchase", status: "paid" }];
  assert.equal(hasPurchasedExperiencePlan(orders, "user_1", experiencePlan), true);
  assert.equal(canPurchasePlan(orders, "user_1", experiencePlan), false);
});

test("failed, pending and other users' orders do not consume eligibility", () => {
  const orders = [
    { userId: "user_1", planId: "plan_trial", planCode: "trial", type: "plan_purchase", status: "pending" },
    { userId: "user_2", planId: "plan_trial", planCode: "trial", type: "plan_purchase", status: "paid" },
  ];
  assert.equal(canPurchasePlan(orders, "user_1", experiencePlan), true);
  assert.equal(canPurchasePlan(orders, "user_1", litePlan), true);
});

test("legacy paid experience orders still consume eligibility", () => {
  const orders = [{ userId: "user_1", planName: "新人首单引流", type: "plan_purchase", status: "paid" }];
  assert.equal(canPurchasePlan(orders, "user_1", experiencePlan), false);
});
