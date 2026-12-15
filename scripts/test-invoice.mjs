// 发票模块纯逻辑单测。运行:node --test scripts/test-invoice.mjs(从仓库根)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isValidTaxNo,
  sumOrderAmount,
  migrateInvoice,
  hasOpenInvoice,
  pickInvoiceOrders,
} from "../portal/lib/invoice.mjs";

// ---------- isValidTaxNo ----------
test("isValidTaxNo: 个人抬头税号可空,任意值都接受", () => {
  assert.equal(isValidTaxNo("", "personal"), true);
  assert.equal(isValidTaxNo(undefined, "personal"), true);
  assert.equal(isValidTaxNo(null, "personal"), true);
  assert.equal(isValidTaxNo("随便填", "personal"), true);
});

test("isValidTaxNo: 单位抬头必须 18 位统一社会信用代码(字符集内)", () => {
  // 18 位、全在字符集内 → 合法
  assert.equal(isValidTaxNo("91110108MA00ABCDEF", "enterprise"), true);
  // 小写应被归一化接受
  assert.equal(isValidTaxNo("91110108ma00abcdef", "enterprise"), true);
  // 含前导/尾随空格也应接受(trim)
  assert.equal(isValidTaxNo(" 91110108MA00ABCDEF ", "enterprise"), true);
});

test("isValidTaxNo: 单位抬头非法情况", () => {
  assert.equal(isValidTaxNo("", "enterprise"), false); // 空
  assert.equal(isValidTaxNo("91110108MA00ABCDE", "enterprise"), false); // 17 位
  assert.equal(isValidTaxNo("91110108MA00ABCDEFF", "enterprise"), false); // 19 位
  assert.equal(isValidTaxNo("91110108MA00ABCDEI", "enterprise"), false); // 含 I(禁)
  assert.equal(isValidTaxNo("91110108MA00ABCDEO", "enterprise"), false); // 含 O(禁)
  assert.equal(isValidTaxNo("91110108MA00ABCDVS", "enterprise"), false); // 含 S/V(禁)
});

// ---------- sumOrderAmount ----------
test("sumOrderAmount: 求和 + 2 位小数修正浮点误差", () => {
  assert.equal(sumOrderAmount([{ amount: 29 }, { amount: 99 }, { amount: 1 }]), 129);
  assert.equal(sumOrderAmount([{ amount: 0.1 }, { amount: 0.2 }]), 0.3);
  assert.equal(sumOrderAmount([{ amount: 29.99 }, { amount: 99.01 }]), 129);
  assert.equal(sumOrderAmount([]), 0);
  assert.equal(sumOrderAmount(null), 0);
  assert.equal(sumOrderAmount([{}]), 0);
  assert.equal(sumOrderAmount([{ amount: undefined }, { amount: "10" }]), 10);
});

// ---------- migrateInvoice ----------
test("migrateInvoice: 老 orderId → orderIds[orderId]", () => {
  assert.deepEqual(migrateInvoice({ orderId: "o1" }), { orderIds: ["o1"], orderId: "o1" });
});

test("migrateInvoice: 已有 orderIds 保留并去空,orderId 取首项", () => {
  assert.deepEqual(migrateInvoice({ orderIds: ["a", "b"] }), { orderIds: ["a", "b"], orderId: "a" });
  assert.deepEqual(migrateInvoice({ orderIds: ["a", null, "b"] }), { orderIds: ["a", "b"], orderId: "a" });
});

test("migrateInvoice: 空发票 → 空数组", () => {
  assert.deepEqual(migrateInvoice({}), { orderIds: [], orderId: null });
  assert.deepEqual(migrateInvoice({ orderIds: [] }), { orderIds: [], orderId: null });
});

test("migrateInvoice: orderIds 优先于 legacy orderId", () => {
  assert.deepEqual(migrateInvoice({ orderIds: ["x"], orderId: "y" }), { orderIds: ["x"], orderId: "x" });
});

// ---------- hasOpenInvoice ----------
test("hasOpenInvoice: pending/approved/issued 算占用,rejected 不算", () => {
  const store = {
    invoices: [
      { orderIds: ["o1"], status: "pending" },
      { orderId: "o2", status: "rejected" }, // 旧模型 + 驳回 → 不占用
      { orderIds: ["o3"], status: "issued" },
    ],
  };
  assert.equal(hasOpenInvoice(store, "o1"), true);
  assert.equal(hasOpenInvoice(store, "o2"), false); // 驳回可重申
  assert.equal(hasOpenInvoice(store, "o3"), true);
  assert.equal(hasOpenInvoice(store, "oX"), false);
});

// ---------- pickInvoiceOrders ----------
const makeStore = (orders, invoices = []) => ({ orders, invoices });

test("pickInvoiceOrders: 合法多单选择 → 返回订单数组", () => {
  const store = makeStore([
    { id: "o1", userId: "u1", status: "paid", amount: 29 },
    { id: "o2", userId: "u1", status: "paid", amount: 99 },
  ]);
  const picked = pickInvoiceOrders(store, "u1", ["o1", "o2"]);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].id, "o1");
});

test("pickInvoiceOrders: 去重", () => {
  const store = makeStore([{ id: "o1", userId: "u1", status: "paid", amount: 29 }]);
  assert.equal(pickInvoiceOrders(store, "u1", ["o1", "o1"]).length, 1);
});

test("pickInvoiceOrders: 空选择抛错", () => {
  const store = makeStore([]);
  assert.throws(() => pickInvoiceOrders(store, "u1", []), /未选择/);
  assert.throws(() => pickInvoiceOrders(store, "u1", [null, ""]), /未选择/);
});

test("pickInvoiceOrders: 订单不存在抛错", () => {
  const store = makeStore([]);
  assert.throws(() => pickInvoiceOrders(store, "u1", ["nope"]), /不存在/);
});

test("pickInvoiceOrders: 非本人订单抛错", () => {
  const store = makeStore([{ id: "o1", userId: "other", status: "paid", amount: 29 }]);
  assert.throws(() => pickInvoiceOrders(store, "u1", ["o1"]), /不属于当前用户/);
});

test("pickInvoiceOrders: 未支付订单抛错", () => {
  const store = makeStore([{ id: "o1", userId: "u1", status: "pending", amount: 29 }]);
  assert.throws(() => pickInvoiceOrders(store, "u1", ["o1"]), /未支付/);
});

test("pickInvoiceOrders: 金额为 0 抛错", () => {
  const store = makeStore([{ id: "o1", userId: "u1", status: "paid", amount: 0 }]);
  assert.throws(() => pickInvoiceOrders(store, "u1", ["o1"]), /金额为 0/);
});

test("pickInvoiceOrders: 已有未驳回发票抛错", () => {
  const store = makeStore(
    [{ id: "o1", userId: "u1", status: "paid", amount: 29 }],
    [{ orderIds: ["o1"], status: "approved" }],
  );
  assert.throws(() => pickInvoiceOrders(store, "u1", ["o1"]), /已有/);
});

test("pickInvoiceOrders: 混入一条非法,整单抛错(不会部分成功)", () => {
  const store = makeStore([
    { id: "o1", userId: "u1", status: "paid", amount: 29 },
    { id: "o2", userId: "u1", status: "pending", amount: 99 },
  ]);
  assert.throws(() => pickInvoiceOrders(store, "u1", ["o1", "o2"]), /未支付/);
});
