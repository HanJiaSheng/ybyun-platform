import { createHash } from "node:crypto";

export const DEFAULT_TOOL_PRICES_CNY = Object.freeze({
  web_search: 0.036,
});

function positiveNumber(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) && result > 0 ? result : fallback;
}

export function quoteBillableTool({
  tool,
  units = 1,
  usdCnyRate,
  quotaPerUsd = 500000,
  pricesCny = DEFAULT_TOOL_PRICES_CNY,
} = {}) {
  const normalizedTool = String(tool || "").trim();
  const normalizedUnits = Math.min(100, Math.max(1, Math.trunc(positiveNumber(units, 1))));
  const priceCnyPerUnit = positiveNumber(pricesCny?.[normalizedTool]);
  const normalizedUsdCnyRate = positiveNumber(usdCnyRate);
  const normalizedQuotaPerUsd = positiveNumber(quotaPerUsd);
  if (!priceCnyPerUnit || !normalizedUsdCnyRate || !normalizedQuotaPerUsd) {
    return null;
  }
  const cnyCost = priceCnyPerUnit * normalizedUnits;
  const cost = Math.ceil((cnyCost * normalizedQuotaPerUsd) / normalizedUsdCnyRate);
  return {
    provider: "qiniu",
    tool: normalizedTool,
    model: normalizedTool === "web_search" ? "qiniu/search" : `qiniu/${normalizedTool}`,
    units: normalizedUnits,
    unit: "request",
    priceCnyPerUnit,
    cnyCost,
    usdCnyRate: normalizedUsdCnyRate,
    quotaPerUsd: normalizedQuotaPerUsd,
    rate: Math.ceil((priceCnyPerUnit * normalizedQuotaPerUsd) / normalizedUsdCnyRate),
    cost,
  };
}

export function apiKeyHash(rawApiKey) {
  return createHash("sha256").update(String(rawApiKey || "")).digest("hex");
}

export function findApiKeyOwner(users = [], rawApiKey, { activeOnly = true } = {}) {
  const raw = String(rawApiKey || "").trim();
  if (!raw) return null;
  const targetHash = apiKeyHash(raw);
  for (const user of Array.isArray(users) ? users : []) {
    for (const key of Array.isArray(user?.apiKeys) ? user.apiKeys : []) {
      if (activeOnly && key?.status !== "active") continue;
      if (String(key?.keyHash || "") === targetHash) {
        return { user, key };
      }
    }
  }
  return null;
}

export function settledToolUsage(charge, { usageId, createdAt } = {}) {
  if (!charge || !["settle_pending", "settled"].includes(charge.status)) return null;
  const toolModel = charge.toolModel || charge.model || `qiniu/${charge.tool || "tool"}`;
  const conversationModel = String(charge.conversationModel || "").trim();
  return {
    id: String(usageId || charge.usageId || ""),
    userId: charge.userId,
    userEmail: charge.userEmail || "",
    keyId: charge.keyId || null,
    gatewayTokenId: Number(charge.gatewayTokenId || 0) || null,
    model: conversationModel || toolModel,
    toolModel,
    conversationModel: conversationModel || null,
    promptTokens: 0,
    completionTokens: 0,
    cost: Math.max(0, Number(charge.cost || 0)),
    source: "qiniu-tool",
    provider: charge.provider || "qiniu",
    tool: charge.tool || "",
    toolBillingId: charge.billingId,
    units: Math.max(0, Number(charge.units || 0)),
    unit: charge.unit || "request",
    rate: Math.max(0, Number(charge.rate || 0)),
    cnyCost: Math.max(0, Number(charge.cnyCost || 0)),
    usdCnyRate: Math.max(0, Number(charge.usdCnyRate || 0)),
    createdAt: createdAt || charge.settledAt || charge.reservedAt || charge.createdAt,
  };
}
