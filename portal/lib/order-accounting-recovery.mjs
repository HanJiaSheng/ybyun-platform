import { normalizePurchaseBilling } from "./plan-config.mjs";

export function adminOrderDeletionDecision(order, { purchaseActive = false } = {}) {
  if (!order) return { allowed: false, status: 404, reason: "订单不存在" };
  if (purchaseActive) {
    return { allowed: false, status: 409, reason: "套餐订单正在履约，不能删除" };
  }
  if (order.status === "pending" && order.channel === "wallet" && (order.walletDebitedAt || order.packageCreditedAt)) {
    return { allowed: false, status: 409, reason: "订单已进入扣款或额度发放流程，不能删除" };
  }
  if (order.status === "pending" && order.channel === "wallet") {
    return { allowed: true, status: 200, reason: "", mode: "hard" };
  }
  return { allowed: true, status: 200, reason: "", mode: "archive" };
}

function isRecoverableWalletPurchase(order) {
  return Boolean(
    order
    && order.type === "plan_purchase"
    && order.channel === "wallet"
    && order.status === "pending"
    && order.walletDebitedAt
    && !order.packageCreditedAt,
  );
}

export async function recoverWalletPlanPurchases(store, {
  activeUserIds = new Set(),
  syncQuota,
  packageUsedCredits,
  audit = () => {},
  saveStore,
  now = () => new Date().toISOString(),
  onError = () => {},
} = {}) {
  if (typeof syncQuota !== "function" || typeof saveStore !== "function") {
    throw new TypeError("wallet recovery requires syncQuota and saveStore");
  }
  const users = Array.isArray(store?.users) ? store.users : [];
  const orders = Array.isArray(store?.orders) ? store.orders : [];
  let recovered = 0;
  let deferred = 0;

  for (const order of orders.filter(isRecoverableWalletPurchase)) {
    if (activeUserIds.has(order.userId)) continue;
    const user = users.find((item) => item.id === order.userId);
    let billing;
    try {
      billing = normalizePurchaseBilling({ amount: order.amount, credits: order.credits });
    } catch {
      billing = null;
    }
    if (!user || !billing) {
      deferred += 1;
      onError(new Error(`Invalid recoverable wallet order ${order.id || "unknown"}`), order);
      continue;
    }
    const { amount, credits } = billing;

    activeUserIds.add(order.userId);
    const previous = {
      packageCredits: Number(user.packageCredits || 0),
      totalPurchase: Number(user.totalPurchase || 0),
      usedCredits: Number(user.usedCredits || 0),
      status: order.status,
      paidAt: order.paidAt || null,
      packageCreditedAt: order.packageCreditedAt || null,
      auditLength: Array.isArray(store.auditLogs) ? store.auditLogs.length : null,
    };
    try {
      await syncQuota(user, credits, {
        kind: "package_credit",
        operationId: `order:${order.id}:credit`,
      });
      user.packageCredits = previous.packageCredits + credits;
      user.totalPurchase = previous.totalPurchase + amount;
      user.usedCredits = typeof packageUsedCredits === "function"
        ? Number(packageUsedCredits(user) || 0)
        : previous.usedCredits;
      const recoveredAt = now();
      order.packageCreditedAt = recoveredAt;
      order.status = "paid";
      order.paidAt ||= recoveredAt;
      audit(store, "billing", `订单 ${order.id} 自动恢复发放 ${credits} Token(${user.email || user.id})`);
      await saveStore(store);
      recovered += 1;
    } catch (error) {
      user.packageCredits = previous.packageCredits;
      user.totalPurchase = previous.totalPurchase;
      user.usedCredits = previous.usedCredits;
      order.status = previous.status;
      order.paidAt = previous.paidAt;
      order.packageCreditedAt = previous.packageCreditedAt;
      if (previous.auditLength !== null && store.auditLogs.length > previous.auditLength) {
        store.auditLogs.length = previous.auditLength;
      }
      deferred += 1;
      onError(error, order);
    } finally {
      activeUserIds.delete(order.userId);
    }
  }

  return { recovered, deferred };
}
