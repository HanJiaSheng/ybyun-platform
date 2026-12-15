import test from "node:test";
import assert from "node:assert/strict";

import {
  enqueueToolBillingRecovery,
  removeToolBillingRecovery,
  toolFailureBillingAction,
} from "../lib/tool-recovery.mjs";

test("tool recovery outbox is idempotent and never stores credentials", () => {
  const store = {};
  const first = enqueueToolBillingRecovery(store, {
    action: "settle",
    billingId: "tb_provider_success_001",
    tool: "web_search",
    units: 1,
    apiKey: "sk-must-not-persist",
    internalSecret: "must-not-persist",
  }, { now: "2026-07-31T10:00:00.000Z" });
  const retry = enqueueToolBillingRecovery(store, {
    action: "settle",
    billingId: "tb_provider_success_001",
    tool: "web_search",
    units: 1,
  }, { now: "2026-07-31T10:00:01.000Z" });

  assert.equal(first.id, retry.id);
  assert.equal(store.toolBillingOutbox.length, 1);
  assert.equal(JSON.stringify(store.toolBillingOutbox).includes("sk-must-not-persist"), false);
  assert.equal(JSON.stringify(store.toolBillingOutbox).includes("must-not-persist"), false);
  removeToolBillingRecovery(store, first);
  assert.deepEqual(store.toolBillingOutbox, []);
});

test("only explicit provider rejection is refundable; transport and 5xx remain for review", () => {
  assert.equal(toolFailureBillingAction({ status: 400, providerOutcome: "rejected" }), "refund");
  assert.equal(toolFailureBillingAction({ status: 429, providerOutcome: "rejected" }), "refund");
  assert.equal(toolFailureBillingAction({ status: 500 }), "review");
  assert.equal(toolFailureBillingAction(new TypeError("socket closed")), "review");
});
