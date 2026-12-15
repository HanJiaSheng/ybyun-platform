import {
  isConsumptionOrder,
  isExternalCashOrder,
  summarizeOrderAccounting,
} from "./order-accounting.mjs";

const ACCOUNTING_TIME_ZONE = "Asia/Shanghai";
const DAY_MS = 24 * 60 * 60 * 1000;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: ACCOUNTING_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

function money(value) {
  return Math.round((number(value) + Number.EPSILON) * 100) / 100;
}

function preciseMoney(value, decimals = 6) {
  const factor = 10 ** decimals;
  return Math.round((number(value) + Number.EPSILON) * factor) / factor;
}

export function dayKey(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return dayFormatter.format(date);
}

function dayKeysEndingAt(now, days) {
  const count = Math.min(366, Math.max(1, Math.trunc(number(days) || 30)));
  const keys = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    keys.push(dayKey(new Date(now.getTime() - offset * DAY_MS)));
  }
  return keys;
}

function sum(items, getter) {
  return items.reduce((total, item) => total + number(getter(item)), 0);
}

function orderDay(order) {
  return dayKey(order?.createdAt);
}

function paymentDay(order) {
  return dayKey(order?.paidAt || (order?.status === "paid" ? order?.createdAt : null));
}

function invoiceDay(invoice) {
  return dayKey(invoice?.handledAt || invoice?.approvedAt || invoice?.createdAt);
}

function invoiceOrderIds(invoice) {
  if (Array.isArray(invoice?.orderIds) && invoice.orderIds.length) {
    return invoice.orderIds.filter(Boolean);
  }
  return invoice?.orderId ? [invoice.orderId] : [];
}

function isInternalWalletConsumption(order) {
  return String(order?.channel || "").trim().toLowerCase() === "wallet"
    && isConsumptionOrder(order);
}

function usageByDay(rows) {
  const result = new Map();
  for (const raw of rows || []) {
    const day = String(raw?.day || "").slice(0, 10);
    if (!day) continue;
    const previous = result.get(day) || {};
    const promptTokens = number(raw.promptTokens ?? raw.prompt_tokens);
    const cacheTokens = Math.min(promptTokens, Math.max(0, number(raw.cacheTokens ?? raw.cache_tokens)));
    result.set(day, {
      calls: number(previous.calls) + number(raw.calls),
      promptTokens: number(previous.promptTokens) + promptTokens,
      completionTokens: number(previous.completionTokens) + number(raw.completionTokens ?? raw.completion_tokens),
      cacheTokens: number(previous.cacheTokens) + cacheTokens,
      quota: number(previous.quota) + number(raw.quota),
      unmappedCalls: number(previous.unmappedCalls) + number(raw.unmappedCalls ?? raw.unmapped_calls),
    });
  }
  return result;
}

function rate(numerator, denominator) {
  return denominator > 0 ? numerator / denominator : 0;
}

export function buildFinanceMonitor({
  orders = [],
  invoices = [],
  usageRows = [],
  now = new Date(),
  days = 30,
} = {}) {
  const current = now instanceof Date ? now : new Date(now);
  const safeNow = Number.isNaN(current.getTime()) ? new Date() : current;
  const todayKey = dayKey(safeNow);
  const monthKey = todayKey.slice(0, 7);
  const activeOrders = (orders || []).filter((order) => order?.status !== "closed");
  const paidOrders = activeOrders.filter((order) => order?.status === "paid");
  const externalOrders = activeOrders.filter(isExternalCashOrder);
  const externalPaidOrders = paidOrders.filter(isExternalCashOrder);
  const walletConsumptionOrders = paidOrders.filter(isInternalWalletConsumption);
  const paidConsumptionOrders = paidOrders.filter(isConsumptionOrder);
  const issuedInvoices = (invoices || []).filter((invoice) => invoice?.status === "issued");
  const usageMap = usageByDay(usageRows);
  const todayUsage = usageMap.get(todayKey) || {};

  const todayOrders = externalOrders.filter((order) => orderDay(order) === todayKey);
  const todayCashOrders = externalPaidOrders.filter((order) => paymentDay(order) === todayKey);
  const todayWalletConsumptionOrders = walletConsumptionOrders.filter((order) => paymentDay(order) === todayKey);
  const todayInvoices = issuedInvoices.filter((invoice) => invoiceDay(invoice) === todayKey);

  const todayReceivable = money(sum(todayOrders, (order) => order.amount));
  const todayReceived = money(sum(todayCashOrders, (order) => order.amount));
  const todayCashIn = money(sum(todayCashOrders, (order) => order.amount));
  const todayWalletConsumption = money(sum(todayWalletConsumptionOrders, (order) => order.amount));
  const todayInvoiced = money(sum(todayInvoices, (invoice) => invoice.amount));
  const todayPrompt = number(todayUsage.promptTokens);
  const todayCompletion = number(todayUsage.completionTokens);
  const todayCache = Math.min(todayPrompt, Math.max(0, number(todayUsage.cacheTokens)));

  const monthOrders = externalOrders.filter((order) => orderDay(order).startsWith(monthKey));
  const monthCashOrders = externalPaidOrders.filter((order) => paymentDay(order).startsWith(monthKey));
  const monthWalletConsumptionOrders = walletConsumptionOrders.filter((order) => paymentDay(order).startsWith(monthKey));
  const monthInvoices = issuedInvoices.filter((invoice) => invoiceDay(invoice).startsWith(monthKey));
  const monthReceivable = money(sum(monthOrders, (order) => order.amount));
  const monthReceived = money(sum(monthCashOrders, (order) => order.amount));
  const monthWalletConsumption = money(sum(monthWalletConsumptionOrders, (order) => order.amount));
  const monthInvoiced = money(sum(monthInvoices, (invoice) => invoice.amount));

  const invoicedOrderIds = new Set(issuedInvoices.flatMap(invoiceOrderIds));
  const cutoff = safeNow.getTime() - DAY_MS;
  const pendingOrders = activeOrders.filter((order) => order?.status === "pending");

  const series = dayKeysEndingAt(safeNow, days).map((day) => {
    const usage = usageMap.get(day) || {};
    const dayOrders = externalOrders.filter((order) => orderDay(order) === day);
    const dayCashOrders = externalPaidOrders.filter((order) => paymentDay(order) === day);
    const dayWalletConsumptionOrders = walletConsumptionOrders.filter((order) => paymentDay(order) === day);
    const dayInvoices = issuedInvoices.filter((invoice) => invoiceDay(invoice) === day);
    const promptTokens = number(usage.promptTokens);
    const completionTokens = number(usage.completionTokens);
    return {
      day,
      receivable: money(sum(dayOrders, (order) => order.amount)),
      received: money(sum(dayCashOrders, (order) => order.amount)),
      walletConsumption: money(sum(dayWalletConsumptionOrders, (order) => order.amount)),
      invoiced: money(sum(dayInvoices, (invoice) => invoice.amount)),
      calls: number(usage.calls),
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      cacheHitTokens: Math.min(promptTokens, Math.max(0, number(usage.cacheTokens))),
      billedQuota: number(usage.quota),
    };
  });

  return {
    updatedAt: safeNow.toISOString(),
    period: { today: todayKey, month: monthKey, days: series.length },
    today: {
      receivable: todayReceivable,
      received: todayReceived,
      cashIn: todayCashIn,
      walletConsumption: todayWalletConsumption,
      invoiced: todayInvoiced,
      difference: money(todayReceivable - todayReceived),
      calls: number(todayUsage.calls),
      promptTokens: todayPrompt,
      completionTokens: todayCompletion,
      totalTokens: todayPrompt + todayCompletion,
      cacheHitTokens: todayCache,
      cacheMissTokens: Math.max(0, todayPrompt - todayCache),
      billedQuota: number(todayUsage.quota),
    },
    month: {
      receivable: monthReceivable,
      received: monthReceived,
      walletConsumption: monthWalletConsumption,
      invoiced: monthInvoiced,
      difference: money(monthReceivable - monthReceived),
      collectionRate: rate(monthReceived, monthReceivable),
      invoiceRate: rate(monthInvoiced, monthReceived),
      orderCount: monthOrders.length,
    },
    risks: {
      pendingOrders: pendingOrders.length,
      overduePendingOrders: pendingOrders.filter((order) => {
        const created = new Date(order?.createdAt || 0).getTime();
        return Number.isFinite(created) && created > 0 && created < cutoff;
      }).length,
      paidWithoutTradeNo: externalPaidOrders.filter((order) => !String(order?.tradeNo || "").trim()).length,
      unmappedUsageCalls: number(todayUsage.unmappedCalls),
      uninvoicedPaidOrders: paidConsumptionOrders.filter((order) => !invoicedOrderIds.has(order?.id)).length,
    },
    series,
  };
}

// ============================================================
// 明细查询:从 new-api logs 表 + portal store.json 采集,供财务监控明细页 + Excel 导出用
// ============================================================

// quota → 人民币:new-api 内部 500000 quota = $1,汇率从 options 表读(默认 7.3)
export const QUOTA_PER_USD = 500000;
export const DEFAULT_USD_RATE = 7.3;

export function quotaToCNY(quota, usdRate = DEFAULT_USD_RATE) {
  const q = number(quota);
  if (q <= 0) return 0;
  // Keep request-level precision. Dashboard/order totals still round to cents,
  // but rounding every tiny model/tool request first can materially overstate
  // or erase costs in detailed reconciliation.
  return preciseMoney((q / QUOTA_PER_USD) * usdRate);
}

function directUsageCostCNY(item, usdRate) {
  const recordedCny = number(item?.cnyCost);
  return recordedCny > 0 ? preciseMoney(recordedCny) : quotaToCNY(item?.cost, usdRate);
}

function directUsageItems(items = []) {
  return (Array.isArray(items) ? items : []).filter((item) => (
    ["qiniu-media", "qiniu-tool"].includes(String(item?.source || ""))
  ));
}

// 渠道类型判定:172.18.x = 自建, 其他 = 转售
function channelType(channelId, channels) {
  const ch = channels?.find((c) => Number(c.id) === Number(channelId));
  if (!ch) return "未知";
  return String(ch.base_url || "").includes("172.18") ? "自建" : "转售";
}

function channelName(channelId, channels) {
  const ch = channels?.find((c) => Number(c.id) === Number(channelId));
  return ch?.name || `渠道${channelId || "?"}`;
}

/**
 * Token 调用日志明细(对应 Excel「token 日志」)
 * @param {Object} pool MySQL 连接池
 * @param {Object} opts { startDate, endDate, model, limit, channels, usdRate }
 */
export async function buildTokenLogDetail(pool, opts = {}) {
  const limit = Math.min(1000, Math.max(1, number(opts.limit) || 200));
  const since = opts.startDate ? Math.floor(new Date(opts.startDate + "T00:00:00+08:00").getTime() / 1000) : 0;
  const until = opts.endDate ? Math.floor(new Date(opts.endDate + "T23:59:59+08:00").getTime() / 1000) : Math.floor(Date.now() / 1000);
  const channels = opts.channels || [];
  const usdRate = number(opts.usdRate) || DEFAULT_USD_RATE;
  const params = [since, until];
  let modelFilter = "";
  if (opts.model) {
    modelFilter = " AND model_name = ?";
    params.push(opts.model);
  }
  // MySQL 预处理语句不支持 LIMIT ?(只能用字面量),limit 已用 Math.min/max 清洗过,安全内联
  let rows = [];
  if (pool) {
    [rows] = await pool.execute(
      `SELECT id, user_id, username, token_name, model_name,
              prompt_tokens, completion_tokens, quota, use_time,
              channel_id, ip, request_id, created_at
       FROM logs
       WHERE type = 2 AND created_at >= ? AND created_at <= ?${modelFilter}
       ORDER BY created_at DESC
       LIMIT ${limit}`,
      params,
    );
  }
  const gatewayDetail = rows.map((r) => {
    const totalTok = number(r.prompt_tokens) + number(r.completion_tokens);
    return {
      id: r.id,
      time: new Date(number(r.created_at) * 1000).toLocaleString("zh-CN", { timeZone: ACCOUNTING_TIME_ZONE }),
      timestamp: number(r.created_at),
      userId: r.user_id,
      username: r.username || "",
      tokenName: r.token_name || "",
      model: r.model_name || "",
      promptTokens: number(r.prompt_tokens),
      completionTokens: number(r.completion_tokens),
      totalTokens: totalTok,
      useTime: number(r.use_time),
      channelId: r.channel_id,
      channelType: channelType(r.channel_id, channels),
      channelName: channelName(r.channel_id, channels),
      costCNY: quotaToCNY(r.quota, usdRate),
      quota: number(r.quota),
      ip: r.ip || "",
      source: "new-api",
    };
  });
  const supplementalDetail = directUsageItems(opts.supplementalUsage)
    .filter((item) => {
      const timestamp = Math.floor(new Date(item.createdAt || 0).getTime() / 1000);
      if (!Number.isFinite(timestamp) || timestamp < since || timestamp > until) return false;
      return !opts.model || String(item.model || "") === String(opts.model);
    })
    .map((item) => {
      const timestamp = Math.floor(new Date(item.createdAt).getTime() / 1000);
      return {
        id: item.id,
        time: new Date(timestamp * 1000).toLocaleString("zh-CN", { timeZone: ACCOUNTING_TIME_ZONE }),
        timestamp,
        userId: item.userId || "",
        username: item.userEmail || "",
        tokenName: item.keyName || "",
        model: item.model || item.tool || "",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        useTime: number(item.useTime),
        channelId: null,
        channelType: "七牛直连",
        channelName: item.source === "qiniu-tool" ? "七牛工具服务" : "七牛媒体",
        costCNY: directUsageCostCNY(item, usdRate),
        quota: number(item.cost),
        ip: "",
        source: item.source,
      };
    });
  const detail = [...gatewayDetail, ...supplementalDetail]
    .sort((left, right) => right.timestamp - left.timestamp)
    .slice(0, limit);
  const totalCost = sum(detail, (r) => r.costCNY);
  const totalTokens = sum(detail, (r) => r.totalTokens);
  return { rows: detail, total: detail.length, totalCost: money(totalCost), totalTokens };
}

/**
 * 技术监控日报(对应 Excel「技术监控日报」)— 按天聚合
 * @param {Object} pool
 * @param {Object} opts { days, usdRate }
 */
export async function buildTechDailyReport(pool, opts = {}) {
  const days = Math.min(90, Math.max(1, number(opts.days) || 30));
  const usdRate = number(opts.usdRate) || DEFAULT_USD_RATE;
  const since = Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 1000);
  let rows = [];
  if (pool) {
    [rows] = await pool.execute(
      `SELECT
         DATE_FORMAT(FROM_UNIXTIME(created_at), '%Y-%m-%d') AS day,
         COUNT(*) AS calls,
         SUM(CASE WHEN quota > 0 THEN 1 ELSE 0 END) AS successCalls,
         SUM(CASE WHEN quota = 0 AND prompt_tokens = 0 THEN 1 ELSE 0 END) AS failCalls,
         COALESCE(AVG(use_time), 0) AS avgMs,
         COALESCE(MAX(use_time), 0) AS p99Ms,
         COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
         COALESCE(SUM(completion_tokens), 0) AS completionTokens,
         COALESCE(SUM(quota), 0) AS quota
       FROM logs
       WHERE type = 2 AND created_at >= ?
       GROUP BY day
       ORDER BY day DESC`,
      [since],
    );
  }
  const byDay = new Map(rows.map((r) => [String(r.day), {
    day: r.day,
    calls: number(r.calls),
    successCalls: number(r.successCalls),
    failCalls: number(r.failCalls),
    successRate: number(r.calls) > 0 ? money((number(r.successCalls) / number(r.calls)) * 100) : 0,
    avgMs: Math.round(number(r.avgMs)),
    p99Ms: number(r.p99Ms),
    promptTokens: number(r.promptTokens),
    completionTokens: number(r.completionTokens),
    totalTokens: number(r.promptTokens) + number(r.completionTokens),
    costCNY: quotaToCNY(r.quota, usdRate),
  }]));
  for (const item of directUsageItems(opts.supplementalUsage)) {
    const timestamp = Math.floor(new Date(item.createdAt || 0).getTime() / 1000);
    if (!Number.isFinite(timestamp) || timestamp < since) continue;
    const day = dayKey(item.createdAt);
    if (!day) continue;
    const row = byDay.get(day) || {
      day,
      calls: 0,
      successCalls: 0,
      failCalls: 0,
      successRate: 0,
      avgMs: 0,
      p99Ms: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costCNY: 0,
    };
    row.calls += 1;
    row.successCalls += 1;
    // Fixed-price direct services are not model-token rows. Their model rounds,
    // if any, are already present in New API logs.
    row.totalTokens = row.promptTokens + row.completionTokens;
    row.costCNY = preciseMoney(row.costCNY + directUsageCostCNY(item, usdRate));
    row.successRate = row.calls > 0 ? money((row.successCalls / row.calls) * 100) : 0;
    byDay.set(day, row);
  }
  const dayRows = [...byDay.values()].sort((left, right) => String(right.day).localeCompare(String(left.day)));
  return { days: dayRows };
}

/**
 * 毛利成本核算(对应 Excel「毛利成本核算」)— 按用户聚合实收 vs 上游成本
 * @param {Object} pool
 * @param {Object} store portal store.json
 * @param {Object} opts { startDate, endDate, usdRate }
 */
export async function buildProfitAnalysis(pool, store, opts = {}) {
  const usdRate = number(opts.usdRate) || DEFAULT_USD_RATE;
  // 毛利收入按已完成消费确认。钱包充值是外部现金流和预收负债，
  // 不能在之后购买套餐时与消费订单重复确认为收入。
  const orders = (store?.orders || []).filter((order) => (
    order?.status === "paid" && isConsumptionOrder(order)
  ));
  const since = opts.startDate ? new Date(opts.startDate + "T00:00:00+08:00").getTime() : 0;
  const until = opts.endDate ? new Date(opts.endDate + "T23:59:59+08:00").getTime() : Date.now();
  const revenueByUser = new Map();
  for (const o of orders) {
    const paidAt = new Date(o.paidAt || o.createdAt || 0).getTime();
    if (paidAt < since || paidAt > until) continue;
    const email = o.userEmail || "未知";
    const prev = revenueByUser.get(email) || { email, received: 0, orderCount: 0 };
    prev.received += number(o.amount);
    prev.orderCount += 1;
    revenueByUser.set(email, prev);
  }
  // 成本:从 logs 按 user_id 聚合,再映射到 portal 用户 email
  const gatewayToEmail = new Map();
  for (const u of store?.users || []) {
    if (u.gatewayUserId) gatewayToEmail.set(Number(u.gatewayUserId), u.email);
  }
  let costByUserId = new Map();
  if (pool) {
    const sinceSec = Math.floor(since / 1000);
    const untilSec = Math.floor(until / 1000);
    const [costRows] = await pool.execute(
      `SELECT user_id, COALESCE(SUM(quota), 0) AS totalQuota, COUNT(*) AS calls
       FROM logs WHERE type = 2 AND created_at >= ? AND created_at <= ?
       GROUP BY user_id`,
      [sinceSec, untilSec],
    );
    for (const r of costRows) {
      costByUserId.set(number(r.user_id), { quota: number(r.totalQuota), calls: number(r.calls) });
    }
  }
  // 合并:按 email 聚合
  const merged = new Map();
  for (const [email, rev] of revenueByUser) {
    merged.set(email, { email, ...rev, costCNY: 0, calls: 0 });
  }
  for (const [gid, cost] of costByUserId) {
    const email = gatewayToEmail.get(gid) || `gateway用户${gid}`;
    const prev = merged.get(email) || { email, received: 0, orderCount: 0, costCNY: 0, calls: 0 };
    prev.costCNY = quotaToCNY(cost.quota, usdRate);
    prev.calls = cost.calls;
    merged.set(email, prev);
  }
  // Qiniu media and fixed-price tools bypass New API model logs, so include
  // their settled portal usage exactly once in per-user cost and call totals.
  for (const item of directUsageItems(store?.usage)) {
    const usedAt = new Date(item.createdAt || 0).getTime();
    if (!Number.isFinite(usedAt) || usedAt < since || usedAt > until) continue;
    const email = item.userEmail
      || store?.users?.find((user) => user.id === item.userId)?.email
      || "未知";
    const prev = merged.get(email) || { email, received: 0, orderCount: 0, costCNY: 0, calls: 0 };
    prev.costCNY = preciseMoney(prev.costCNY + directUsageCostCNY(item, usdRate));
    prev.calls += 1;
    merged.set(email, prev);
  }
  const rows = [...merged.values()].map((r) => ({
    ...r,
    received: money(r.received),
    costCNY: money(r.costCNY),
    profit: money(r.received - money(r.costCNY)),
    profitRate: r.received > 0 ? money((r.received - money(r.costCNY)) / r.received * 100) : 0,
  })).sort((a, b) => b.received - a.received);
  const totalReceived = money(sum(rows, (r) => r.received));
  const totalCost = money(sum(rows, (r) => r.costCNY));
  return {
    rows,
    totalReceived,
    totalCost,
    totalProfit: money(totalReceived - totalCost),
    totalProfitRate: totalReceived > 0 ? money((totalReceived - totalCost) / totalReceived * 100) : 0,
  };
}

/**
 * 收银明细(对应 Excel「收银管理」)— 从 portal store.json orders
 */
export function buildCashierDetail(store, opts = {}) {
  const since = opts.startDate ? new Date(opts.startDate + "T00:00:00+08:00").getTime() : 0;
  const until = opts.endDate ? new Date(opts.endDate + "T23:59:59+08:00").getTime() : Date.now();
  const orders = (store?.orders || []).filter((o) => {
    const accountingAt = o?.status === "paid" ? (o.paidAt || o.createdAt) : o.createdAt;
    const t = new Date(accountingAt || 0).getTime();
    return t >= since && t <= until;
  });
  const rows = orders.map((o) => ({
    orderId: o.id || "",
    userEmail: o.userEmail || "",
    planName: o.planName || o.note || "",
    amount: money(o.amount),
    status: o.status === "paid" ? "已支付" : o.status === "pending" ? "待支付" : o.status,
    channel: o.channel || o.type || "",
    tradeNo: o.tradeNo || "",
    paidAt: o.paidAt ? new Date(o.paidAt).toLocaleString("zh-CN", { timeZone: ACCOUNTING_TIME_ZONE }) : "",
    createdAt: o.createdAt ? new Date(o.createdAt).toLocaleString("zh-CN", { timeZone: ACCOUNTING_TIME_ZONE }) : "",
  }));
  const paidOrders = orders.filter((order) => order?.status === "paid");
  return {
    rows,
    total: rows.length,
    totalAmount: money(sum(paidOrders, (order) => order.amount)),
    ...summarizeOrderAccounting(orders),
  };
}

/**
 * 开票明细(对应 Excel「开票管理」)— 从 portal store.json invoices
 */
export function buildInvoiceDetail(store, opts = {}) {
  const since = opts.startDate ? new Date(opts.startDate + "T00:00:00+08:00").getTime() : 0;
  const until = opts.endDate ? new Date(opts.endDate + "T23:59:59+08:00").getTime() : Date.now();
  const invoices = (store?.invoices || []).filter((inv) => {
    const t = new Date(inv.createdAt || 0).getTime();
    return t >= since && t <= until;
  });
  const statusMap = { pending: "待处理", approved: "已批准", issued: "已开具", rejected: "已拒绝" };
  const rows = invoices.map((inv) => ({
    id: inv.id || "",
    userEmail: inv.userEmail || "",
    amount: money(inv.amount),
    status: statusMap[inv.status] || inv.status,
    title: inv.title || inv.invoiceTitle || "",
    taxNo: inv.taxNo || "",
    createdAt: inv.createdAt ? new Date(inv.createdAt).toLocaleString("zh-CN", { timeZone: ACCOUNTING_TIME_ZONE }) : "",
  }));
  return { rows, total: rows.length, totalAmount: money(sum(rows, (r) => r.amount)) };
}
