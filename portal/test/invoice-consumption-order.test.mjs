import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { pickInvoiceOrders } from "../lib/invoice.mjs";

const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const pageSource = await readFile(new URL("../public/index.html", import.meta.url), "utf8");

function paidOrder(type, id = type) {
  return { id, userId: "user-1", type, status: "paid", amount: 99, planName: "Pro" };
}

test("only paid plan consumption orders can be selected for an invoice", () => {
  const store = {
    orders: [
      paidOrder("plan_purchase", "consume-1"),
      paidOrder("wallet_recharge", "wallet-1"),
      paidOrder("manual_wallet_recharge", "manual-wallet-1"),
      paidOrder("plan_recharge", "legacy-recharge-1"),
    ],
    invoices: [],
  };

  assert.deepEqual(pickInvoiceOrders(store, "user-1", ["consume-1"]).map((order) => order.id), ["consume-1"]);
  for (const id of ["wallet-1", "manual-wallet-1", "legacy-recharge-1"]) {
    assert.throws(() => pickInvoiceOrders(store, "user-1", [id]), /充值订单不可开票/);
  }
});

test("customer invoice selector excludes recharge orders and explains the rule", () => {
  assert.match(appSource, /order\.type === "plan_purchase"/);
  assert.match(pageSource, /仅支持已付款的消费订单/);
  assert.match(pageSource, /选择要开票的消费订单/);
});

test("customer order history labels recharge and consumption orders separately", () => {
  assert.match(appSource, /orderBusinessType/);
  assert.match(appSource, /充值订单/);
  assert.match(appSource, /消费订单/);
  assert.match(appSource, /order-type-badge/);
});
