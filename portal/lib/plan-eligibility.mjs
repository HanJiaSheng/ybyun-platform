const LEGACY_EXPERIENCE_PLAN_NAMES = new Set(["新人首单引流", "体验单"]);

export function isExperiencePlan(plan) {
  return String(plan?.code || "").toLowerCase() === "trial";
}

export function hasPurchasedExperiencePlan(orders, userId, plan) {
  if (!isExperiencePlan(plan)) return false;

  return (Array.isArray(orders) ? orders : []).some((order) => {
    if (order?.userId !== userId || order?.type !== "plan_purchase" || order?.status !== "paid") {
      return false;
    }

    return order.planCode === "trial"
      || order.planId === plan.id
      || LEGACY_EXPERIENCE_PLAN_NAMES.has(order.planName);
  });
}

export function canPurchasePlan(orders, userId, plan) {
  return !isExperiencePlan(plan) || !hasPurchasedExperiencePlan(orders, userId, plan);
}
