const FUNDING_ORDER_TYPES = new Set([
  "wallet_recharge",
  "manual_wallet_recharge",
]);

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function money(value) {
  return Math.round((number(value) + Number.EPSILON) * 100) / 100;
}

function orderType(order) {
  return String(order?.type || "").trim().toLowerCase();
}

function orderChannel(order) {
  return String(order?.channel || "").trim().toLowerCase();
}

function fundingSource(order) {
  return String(order?.fundingSource || "").trim().toLowerCase();
}

function paymentReference(value) {
  return String(value || "").trim().toLowerCase();
}

export function isConsumptionOrder(order) {
  const type = orderType(order);
  if (type === "plan_purchase" || type === "plan_recharge") return true;
  if (FUNDING_ORDER_TYPES.has(type)) return false;
  // Legacy purchase records predate the explicit order type split.
  return !type;
}

export function migrateLegacyPlanRechargeOrders(orders = [], migratedAt = new Date().toISOString()) {
  let migrated = 0;
  for (const order of Array.isArray(orders) ? orders : []) {
    if (orderType(order) !== "plan_recharge") continue;
    order.legacyType ||= "plan_recharge";
    order.type = "plan_purchase";
    order.accountingMigratedAt ||= String(migratedAt || new Date().toISOString());
    migrated += 1;
  }
  return { orders, migrated };
}

export function isExternalCashOrder(order) {
  const type = orderType(order);
  if (type === "manual_wallet_recharge") {
    return fundingSource(order) === "offline_payment" && order?.cashReceived === true;
  }
  if (isConsumptionOrder(order) && orderChannel(order) === "wallet") return false;
  return true;
}

function isWalletConsumption(order) {
  return isConsumptionOrder(order) && orderChannel(order) === "wallet";
}

function isManualAdjustment(order) {
  return orderType(order) === "manual_wallet_recharge" && !isExternalCashOrder(order);
}

export function summarizeOrderAccounting(orders = []) {
  const summary = {
    externalCashReceived: 0,
    recognizedRevenue: 0,
    walletConsumption: 0,
    manualAdjustments: 0,
  };

  for (const order of Array.isArray(orders) ? orders : []) {
    if (order?.status !== "paid") continue;
    const amount = number(order.amount);
    if (isExternalCashOrder(order)) summary.externalCashReceived += amount;
    if (isConsumptionOrder(order)) summary.recognizedRevenue += amount;
    if (isWalletConsumption(order)) summary.walletConsumption += amount;
    if (isManualAdjustment(order)) summary.manualAdjustments += amount;
  }

  return {
    externalCashReceived: money(summary.externalCashReceived),
    recognizedRevenue: money(summary.recognizedRevenue),
    walletConsumption: money(summary.walletConsumption),
    manualAdjustments: money(summary.manualAdjustments),
  };
}

export function manualCashReceiptDecision(orders = [], input = {}) {
  const reference = paymentReference(input.tradeNo);
  if (!reference) return { kind: "invalid", order: null };
  const matches = (Array.isArray(orders) ? orders : []).filter((order) => (
    orderType(order) === "manual_wallet_recharge"
    && paymentReference(order.tradeNo) === reference
  ));
  if (!matches.length) return { kind: "new", order: null };

  const isReplay = matches.every((order) => (
    order.status === "paid"
    && String(order.userId || "") === String(input.userId || "")
    && money(order.amount) === money(input.amount)
  ));
  return { kind: isReplay ? "replay" : "conflict", order: matches[0] };
}
