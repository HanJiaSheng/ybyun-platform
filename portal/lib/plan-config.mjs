const MAX_MONEY_AMOUNT = 1_000_000_000;

function requiredText(value, field, maxLength = 120) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${field} is required`);
  if (text.length > maxLength) throw new Error(`${field} is too long`);
  return text;
}

function optionalText(value, field, maxLength = 2_000) {
  const text = String(value ?? "").trim();
  if (text.length > maxLength) throw new Error(`${field} is too long`);
  return text;
}

function finiteNumber(value, field) {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error(`${field} must be a finite number`);
  }
  const normalized = typeof value === "string" ? value.trim() : value;
  if (normalized === "" || (typeof normalized === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized))) {
    throw new Error(`${field} must be a finite number`);
  }
  const number = Number(normalized);
  if (!Number.isFinite(number)) throw new Error(`${field} must be a finite number`);
  return number;
}

function hasAtMostTwoDecimals(number) {
  const cents = Math.round(number * 100);
  return Math.abs(number - cents / 100) <= Number.EPSILON * Math.max(1, Math.abs(number)) * 4;
}

export function mergeDefaultPlans(existingPlans, defaultPlans, options = {}) {
  const plans = Array.isArray(existingPlans) ? existingPlans : [];
  const defaults = Array.isArray(defaultPlans) ? defaultPlans : [];
  const createId = options.createId;
  const createdAt = options.createdAt;

  for (const plan of defaults) {
    const defaultCode = String(plan?.code || "").trim().toLowerCase();
    const existing = plans.find((item) => String(item?.code || "").trim().toLowerCase() === defaultCode);
    if (existing) continue;
    if (typeof createId !== "function") throw new Error("createId is required for a missing default plan");
    plans.push({
      id: createId(),
      ...plan,
      status: "active",
      createdAt: createdAt ?? new Date().toISOString(),
    });
  }

  return plans;
}

export function normalizePlanInput(input = {}) {
  const price = finiteNumber(input.price, "price");
  if (price <= 0 || price >= MAX_MONEY_AMOUNT || !hasAtMostTwoDecimals(price)) {
    throw new Error("price must be positive, below 1000000000, and limited to cents");
  }

  const credits = finiteNumber(input.credits, "credits");
  if (!Number.isSafeInteger(credits) || credits <= 0) {
    throw new Error("credits must be a positive safe integer");
  }

  const status = String(input.status || "active").trim().toLowerCase();
  if (!["active", "inactive", "disabled"].includes(status)) {
    throw new Error("status must be active, inactive, or disabled");
  }

  return {
    name: requiredText(input.name, "name"),
    code: requiredText(input.code, "code"),
    price: Math.round(price * 100) / 100,
    credits,
    group: requiredText(input.group || "Lite", "group"),
    status,
    description: optionalText(input.description, "description"),
  };
}

export function normalizeRechargeAmount(value) {
  const amount = finiteNumber(value, "amount");
  if (amount <= 0 || amount >= MAX_MONEY_AMOUNT || !hasAtMostTwoDecimals(amount)) {
    throw new Error("amount must be positive, below 1000000000, and limited to cents");
  }
  return Math.round(amount * 100) / 100;
}

export function normalizePurchaseBilling(input = {}) {
  const amount = finiteNumber(input.amount, "amount");
  if (amount <= 0 || amount >= MAX_MONEY_AMOUNT || !hasAtMostTwoDecimals(amount)) {
    throw new Error("amount must be positive, below 1000000000, and limited to cents");
  }

  const credits = finiteNumber(input.credits, "credits");
  if (!Number.isSafeInteger(credits) || credits <= 0) {
    throw new Error("credits must be a positive safe integer");
  }

  return {
    amount: Math.round(amount * 100) / 100,
    credits,
  };
}

export function quarantineInvalidPlans(value) {
  const plans = Array.isArray(value) ? value : [];
  for (const plan of plans) {
    if (String(plan?.status || "").trim().toLowerCase() !== "active") continue;
    try {
      normalizePurchaseBilling({ amount: plan.price, credits: plan.credits });
    } catch (error) {
      plan.status = "disabled";
      plan.quarantineReason = String(error?.message || "Invalid plan billing").replace(/^amount\b/i, "price");
    }
  }
  return plans;
}
