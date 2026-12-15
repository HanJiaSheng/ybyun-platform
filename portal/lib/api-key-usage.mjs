import { dayKey } from "./finance-monitor.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? Math.max(0, result) : 0;
}

function boundedDays(value) {
  return Math.min(90, Math.max(1, Math.trunc(number(value) || 7)));
}

function dayKeysEndingAt(now, days) {
  const keys = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    keys.push(dayKey(new Date(now.getTime() - offset * DAY_MS)));
  }
  return keys;
}

function emptyMetrics() {
  return { calls: 0, quota: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

function addMetrics(target, source = {}) {
  const calls = number(source.calls);
  const quota = number(source.quota);
  const promptTokens = number(source.promptTokens ?? source.prompt_tokens);
  const completionTokens = number(source.completionTokens ?? source.completion_tokens);
  target.calls += calls;
  target.quota += quota;
  target.promptTokens += promptTokens;
  target.completionTokens += completionTokens;
  target.totalTokens += promptTokens + completionTokens;
  return target;
}

function metricsSnapshot(source = {}) {
  return {
    calls: number(source.calls),
    quota: number(source.quota),
    promptTokens: number(source.promptTokens),
    completionTokens: number(source.completionTokens),
    totalTokens: number(source.totalTokens),
  };
}

function keyEntry(portalKey = null, { tokenId = 0, tokenName = "" } = {}) {
  const gatewayTokenId = number(portalKey?.gatewayTokenId || tokenId) || null;
  const fallbackName = String(tokenName || "历史 API Key");
  return {
    id: portalKey?.id || `gateway-${gatewayTokenId || "unknown"}`,
    gatewayTokenId,
    name: String(portalKey?.name || fallbackName),
    prefix: String(portalKey?.prefix || ""),
    status: String(portalKey?.status || "deleted"),
    ...emptyMetrics(),
    lastCalledAt: 0,
    models: new Map(),
  };
}

function entryMapKey(tokenId, tokenName) {
  const id = number(tokenId);
  return id > 0 ? `token:${id}` : `name:${String(tokenName || "unknown")}`;
}

function epochSeconds(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value > 1e12 ? value / 1000 : value));
  }
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isFinite(parsed.getTime()) ? Math.max(0, Math.floor(parsed.getTime() / 1000)) : 0;
}

function supplementalModelName(item = {}) {
  return String(item.conversationModel || item.parentModel || item.requestModel || "").trim();
}

function publicEntry(entry) {
  const models = [...entry.models.entries()]
    .map(([name, metrics]) => ({ name, ...metricsSnapshot(metrics) }))
    .sort((left, right) => right.quota - left.quota || right.calls - left.calls || left.name.localeCompare(right.name));
  return {
    id: entry.id,
    gatewayTokenId: entry.gatewayTokenId,
    name: entry.name,
    prefix: entry.prefix,
    status: entry.status,
    ...metricsSnapshot(entry),
    lastUsedAt: entry.lastCalledAt ? new Date(entry.lastCalledAt * 1000).toISOString() : null,
    models,
  };
}

/**
 * Aggregates New API consumption logs and locally billed Qiniu tool actions for
 * one portal customer. The SQL is intentionally constrained by gateway user_id;
 * supplemental rows join by gatewayTokenId and are idempotent by usage id.
 */
export async function buildCustomerApiKeyUsage(pool, {
  gatewayUserId,
  apiKeys = [],
  supplementalUsage = [],
  days = 7,
  now = new Date(),
} = {}) {
  const windowDays = boundedDays(days);
  const currentTime = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const dayKeys = dayKeysEndingAt(currentTime, windowDays);
  const trend = dayKeys.map((day) => ({ day, ...emptyMetrics() }));
  const trendByDay = new Map(trend.map((item) => [item.day, item]));
  const portalKeys = Array.isArray(apiKeys) ? apiKeys : [];
  const portalKeysByGatewayToken = new Map(
    portalKeys
      .map((key) => [number(key?.gatewayTokenId), key])
      .filter(([tokenId]) => tokenId > 0),
  );
  const entries = new Map();

  for (const key of portalKeys) {
    const tokenId = number(key?.gatewayTokenId);
    const mapKey = entryMapKey(tokenId, key?.name);
    entries.set(mapKey, keyEntry(key, { tokenId, tokenName: key?.name }));
  }

  const gatewayId = number(gatewayUserId);
  let available = Boolean(pool && gatewayId > 0);
  const models = new Map();
  const windowModels = new Map();
  const includedUsageIds = [];
  const includedUsageIdSet = new Set();
  if (available) {
    const since = Math.floor(new Date(`${dayKeys[0]}T00:00:00+08:00`).getTime() / 1000);
    const [rows] = await pool.execute(
      `SELECT token_id AS tokenId, token_name AS tokenName, model_name AS model,
              COUNT(*) AS calls, COALESCE(SUM(quota), 0) AS quota,
              COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
              COALESCE(SUM(completion_tokens), 0) AS completionTokens,
              COALESCE(MAX(created_at), 0) AS lastCalledAt
       FROM logs
       WHERE type = 2 AND user_id = ?
       GROUP BY token_id, token_name, model_name
       ORDER BY lastCalledAt DESC`,
      [gatewayId],
    );

    for (const row of rows || []) {
      const tokenId = number(row.tokenId ?? row.token_id);
      const tokenName = String(row.tokenName ?? row.token_name ?? "");
      const mapKey = entryMapKey(tokenId, tokenName);
      let entry = entries.get(mapKey);
      if (!entry) {
        entry = keyEntry(portalKeysByGatewayToken.get(tokenId), { tokenId, tokenName });
        entries.set(mapKey, entry);
      }
      addMetrics(entry, row);
      entry.lastCalledAt = Math.max(entry.lastCalledAt, number(row.lastCalledAt ?? row.last_called_at));

      const modelName = String(row.model || row.model_name || "未知模型");
      const modelMetrics = entry.models.get(modelName) || emptyMetrics();
      addMetrics(modelMetrics, row);
      entry.models.set(modelName, modelMetrics);

      const overallMetrics = models.get(modelName) || emptyMetrics();
      addMetrics(overallMetrics, row);
      models.set(modelName, overallMetrics);
    }

    const [trendRows] = await pool.execute(
      `SELECT model_name AS model,
              DATE_FORMAT(TIMESTAMPADD(SECOND, created_at, '1970-01-01 00:00:00') + INTERVAL 8 HOUR, '%Y-%m-%d') AS day,
              COUNT(*) AS calls, COALESCE(SUM(quota), 0) AS quota,
              COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
              COALESCE(SUM(completion_tokens), 0) AS completionTokens
       FROM logs
       WHERE type = 2 AND user_id = ? AND created_at >= ?
       GROUP BY model_name, day
       ORDER BY day, model_name`,
      [gatewayId, since],
    );
    for (const row of trendRows || []) {
      const day = String(row.day || "").slice(0, 10);
      if (!trendByDay.has(day)) continue;
      addMetrics(trendByDay.get(day), row);
      const modelName = String(row.model || row.model_name || "未知模型");
      const modelMetrics = windowModels.get(modelName) || emptyMetrics();
      addMetrics(modelMetrics, row);
      windowModels.set(modelName, modelMetrics);
    }
  }

  for (const item of Array.isArray(supplementalUsage) ? supplementalUsage : []) {
    if (String(item?.source || "") !== "qiniu-tool") continue;
    const usageId = String(item?.id ?? "").trim();
    const tokenId = number(item?.gatewayTokenId ?? item?.gateway_token_id);
    if (!usageId || tokenId <= 0 || includedUsageIdSet.has(usageId)) continue;

    const tokenName = String(item?.tokenName ?? item?.token_name ?? item?.keyName ?? "");
    const mapKey = entryMapKey(tokenId, tokenName);
    let entry = entries.get(mapKey);
    if (!entry) {
      entry = keyEntry(portalKeysByGatewayToken.get(tokenId), { tokenId, tokenName });
      entries.set(mapKey, entry);
    }

    const timestamp = epochSeconds(item?.createdAt ?? item?.created_at);
    const modelName = supplementalModelName(item);
    // The provider tool fee belongs to the conversation that triggered it. It
    // changes billed quota only: the model request and its tokens are already
    // represented by New API logs and must not be counted a second time.
    const metrics = { calls: 0, quota: number(item?.cost ?? item?.quota) };
    addMetrics(entry, metrics);
    entry.lastCalledAt = Math.max(entry.lastCalledAt, timestamp);

    if (modelName) {
      const entryModelMetrics = entry.models.get(modelName) || emptyMetrics();
      addMetrics(entryModelMetrics, metrics);
      entry.models.set(modelName, entryModelMetrics);

      const overallMetrics = models.get(modelName) || emptyMetrics();
      addMetrics(overallMetrics, metrics);
      models.set(modelName, overallMetrics);
    }

    const usageDay = timestamp ? dayKey(new Date(timestamp * 1000)) : "";
    if (trendByDay.has(usageDay)) {
      addMetrics(trendByDay.get(usageDay), metrics);
      if (modelName) {
        const windowModelMetrics = windowModels.get(modelName) || emptyMetrics();
        addMetrics(windowModelMetrics, metrics);
        windowModels.set(modelName, windowModelMetrics);
      }
    }

    includedUsageIdSet.add(usageId);
    includedUsageIds.push(usageId);
  }

  const keys = [...entries.values()]
    .map(publicEntry)
    .sort((left, right) => right.quota - left.quota || right.calls - left.calls || left.name.localeCompare(right.name));
  const modelDistribution = [...models.entries()]
    .map(([name, metrics]) => ({ name, ...metricsSnapshot(metrics) }))
    .sort((left, right) => right.quota - left.quota || right.calls - left.calls || left.name.localeCompare(right.name));
  const windowModelDistribution = [...windowModels.entries()]
    .map(([name, metrics]) => ({ name, ...metricsSnapshot(metrics) }))
    .sort((left, right) => right.quota - left.quota || right.calls - left.calls || left.name.localeCompare(right.name));
  const summary = keys.reduce((total, key) => addMetrics(total, key), emptyMetrics());
  const windowSummary = trend.reduce((total, item) => addMetrics(total, item), emptyMetrics());

  return {
    available,
    days: windowDays,
    billingPolicy: {
      source: "combined",
      quotaAuthoritative: true,
      completionIncludesReasoning: true,
      toolChargesAttributedToConversationModel: true,
      toolResultsCountAsNextPrompt: true,
    },
    summary: {
      ...metricsSnapshot(summary),
      keyCount: keys.length,
      activeKeyCount: keys.filter((key) => key.status === "active").length,
      modelCount: modelDistribution.length,
    },
    windowSummary: {
      ...metricsSnapshot(windowSummary),
      modelCount: windowModelDistribution.length,
    },
    keys,
    models: modelDistribution,
    windowModels: windowModelDistribution,
    trend,
    includedUsageIds,
  };
}
