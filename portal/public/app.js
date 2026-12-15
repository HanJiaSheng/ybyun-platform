const isAdminPortal = window.__PORTAL_MODE__ === "admin";

const state = {
  admin: null,
  customer: null,
  view: "dashboard",
  customerView: "home",
  chatMessages: [],
  chatAttachments: [],
  chatModels: [],
  mediaModels: [],
  mediaEnabled: false,
  mediaChannels: {},
  mediaBilling: null,
  mediaTab: "video",
  modelPricing: [],
  pricingBaseCny: 14,
  selectedModel: "",
  selectedVendor: "",
  chatTaskMode: "general",
  conversations: [],
  activeConversationId: null,
  chatWorkspace: "conversations",
  editingMessageIdx: null, // 正在编辑的用户消息在 chatMessages 中的索引；null 表示非编辑态
  chatDeepThink: false,
  chatSearch: false,
  agents: [],              // 智能体列表(用户端:published 脱敏)
  adminAgents: [],         // 管理后台:全部智能体(含草稿/下线)
  agentCategories: [],     // 智能体分类
  adminKnowledgeBases: [], // 管理后台:知识库列表
  kbEmbeddingReady: false, // embedding 是否可用
  kbEmbeddingModel: "",    // embedding 模型名
  activeKbId: null,        // 当前操作的知识库 ID
  selectedAgent: null,     // 当前选中的智能体(对话时用)
  activeAgentId: null,     // 当前对话会话绑定的智能体 ID
  previewMessageIdx: null, // 预览侧边栏当前展示的消息索引
  previewBlock: null,      // 当前预览的主代码块 { lang, code }
  previewBlocks: [],       // 所有代码块
  previewRunnable: null,   // 网页代码的可运行 HTML
  previewDownloadType: "", // 阅读视图下载类型:code | docx
  financeMonitor: null,    // 财务日清月结实时聚合
  billingReviews: null,    // 工具与媒体待人工核销记录
  apiKeyUsage: null,       // 客户 API Key 调用统计（New API 日志聚合）
  supportAdmin: null,      // 后台智能客服知识、评价和人工请求
};

// 每个会话的运行态:convId -> { abort, sendBtn, input }。
// has(convId) 表示该会话正在生成;size 即当前并发数(上限 3)。
// 替代原来的全局单变量 activeChatAbort,支持多会话同时生成。
const runningChats = new Map();
const MAX_CONCURRENT_CHATS = 3;
// 附件限制:图片 base64 已在持久化时剥离(不存 localStorage),瓶颈解除。
// 七牛云实测 42MB 请求体仍正常;此处综合浏览器内存/传输时间设合理上限。
const MAX_CHAT_ATTACHMENTS = 8;
const MAX_CHAT_ATTACHMENT_BYTES = 30 * 1024 * 1024;
const DEFAULT_RECHARGE_AMOUNTS = [10, 50, 100, 1000, 2000, 5000, 10000];

const titles = {
  dashboard: ["总览", "模型聚合平台商业化数据面板"],
  users: ["用户中心", "创建客户、查看余额和 API Key"],
  plans: ["充值设置", "配置用户端快捷充值金额与充值说明"],
  "agents-mgr": ["智能体管理", "创建、编辑、发布智能体"],
  "kb-mgr": ["知识库管理", "上传文档、构建向量索引、绑定智能体"],
  billing: ["充值订单", "审核用户充值申请和查看订单流水"],
  "finance-monitor": ["财务监控", "Token 业务日清、月结与三方对账"],
  usage: ["计费用量", "按用户查找视频任务与扣费明细"],
  "billing-review": ["计费核销", "复核结果不确定的工具与媒体调用"],
  "support-mgr": ["智能客服管理", "维护客服知识库、评价反馈与人工请求"],
  settings: ["后台管理", "配置平台名称和对外 API 地址"],
};

const customerTitles = {
  home: ["工作台", "账号概览、快速入口与当前可用的 Seedance 模型。"],
  square: ["模型广场", "浏览 4 个可用的 Seedance 视频模型与计费信息。"],
  media: ["视频生成", "使用 Seedance 生成视频，按实际用量以人民币结算。"],
  agents: ["智能体中心", "选择场景化智能体，开启专属 AI 对话。"],
  chat: ["模型对话", ""],
  usage: ["余额充值", "余额充值、近 7 日消费趋势与用量明细。"],
  account: ["账户中心", "个人资料、订阅、API 密钥与兑换码。"],
  recharge: ["余额充值", "余额充值、近 7 日消费趋势与用量明细。"],
  "vendor-models": ["厂商模型", "查看该厂商下所有可用模型。"],
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
function setText(selector, value) {
  const node = $(selector);
  if (node) node.textContent = value ?? "";
}

function makeClientRequestId(prefix = "request") {
  const randomId = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${randomId}`;
}

function mediaRequestIdForForm(form, kind) {
  const requestId = form?.dataset.mediaRequestId || makeClientRequestId(`media-${kind}`);
  if (form) form.dataset.mediaRequestId = requestId;
  return requestId;
}

function clearMediaRequestId(form) {
  if (form) delete form.dataset.mediaRequestId;
}

const vendorIcons = {
  Qwen: "/assets/vendor-qwen-official-static.png",
  DeepSeek: "/assets/vendor-deepseek.ico",
  Kimi: "/assets/vendor-kimi.ico",
  GLM: "/assets/vendor-glm-official.svg",
  MiniMax: "/assets/vendor-minimax.ico",
  Doubao: "/assets/vendor-doubao.png",
  // Source: https://cdn.link-ai.tech/logo/doubaoLogo.png
  Seedance: "/assets/vendor-seedance.png?v=online0817c",
  Llama: "/assets/vendor-llama.svg",
  Kling: "/assets/vendor-kling.svg?v=official0729-center1",
  Other: "/assets/vendor-other.svg",
};

// 厂商能力简介（用于厂商选择卡片）
const vendorDescriptions = {
  Qwen: "通义千问 · 阿里开源系，综合能力强，中英文与代码均衡",
  DeepSeek: "深度求索 · 推理性价比之王，数学与代码突出",
  Kimi: "月之暗面 · 超长上下文，适合长文档阅读与总结",
  GLM: "智谱 GLM · 擅长代码生成与结构化输出",
  MiniMax: "MiniMax · 多模态对话，角色扮演与创意文本",
  Doubao: "字节豆包 · 擅长中文文本处理与日常对话",
  Seedance: "ByteDance Seed · 专注高质量视频生成与多模态创作",
  Llama: "Meta Llama · 开源通用模型",
  Kling: "可灵 · 快手 AI 视频/图片生成，文生图与文生视频",
  Other: "其他模型",
};

const chatTaskModes = Object.freeze({
  general: { label: "自由对话", placeholder: "发送消息，探索 AI 的无限可能..." },
  presentation: { label: "制作 PPT", placeholder: "描述 PPT 的主题、受众、页数和使用场景" },
  document: { label: "Word 文档", placeholder: "描述文档主题、用途、篇幅和写作风格" },
  spreadsheet: { label: "数据分析", placeholder: "上传 Excel/CSV，或粘贴数据并说明分析目标" },
  webpage: { label: "网页制作", placeholder: "描述要制作的网页、内容、风格和交互" },
  translation: { label: "翻译专家", placeholder: "粘贴内容并说明目标语言和语气" },
});

function money(value) {
  return Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

function formatYuan(value, fixed = false) {
  const amount = Number(value || 0);
  return `¥${amount.toLocaleString("zh-CN", {
    minimumFractionDigits: fixed ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

function credits(value) {
  return Number(value || 0).toLocaleString("zh-CN");
}

// 平台额度(内部 Token 账本)对用户一律显示为人民币:1 元 = 500000/7.3 Token
const CREDITS_PER_CNY = 500000 / 7.3;
function creditsToCny(value) {
  return Number(value || 0) / CREDITS_PER_CNY;
}
function cny(value) {
  const v = creditsToCny(value);
  const abs = Math.abs(v);
  const digits = abs > 0 && abs < 0.01 ? 4 : 2;
  return `¥${v.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function orderBusinessType(order) {
  return order?.type === "plan_purchase"
    ? { label: "消费订单", className: "consumption" }
    : { label: "充值订单", className: "recharge" };
}

function orderDisplayName(order) {
  if (order?.type === "wallet_recharge" || order?.type === "manual_wallet_recharge") return "余额充值";
  return order?.planName || order?.type || "-";
}

function customerPlanPresentation(plan, index) {
  const key = `${plan.code || ""} ${plan.name || ""}`.toLowerCase();
  const tierIndex = key.includes("trial") || key.includes("体验")
    ? 0
    : key.includes("lite")
      ? 1
      : key.includes("pro")
        ? 2
        : key.includes("max")
          ? 3
          : Math.min(index, 3);
  const variants = [
    {
      tier: "trial",
      scenario: "低门槛体验模型能力，每个账号仅限购买一次",
      badge: "限购体验",
      feature: "每个账号仅限购买一次",
    },
    {
      tier: "lite",
      scenario: "适合个人学习、日常使用与轻量应用接入",
      badge: "基础套餐",
      feature: "适合个人与轻量应用",
    },
    {
      tier: "pro",
      scenario: "适合开发者、小团队与中高频模型调用",
      badge: "专业套餐",
      feature: "适合开发者与中高频调用",
    },
    {
      tier: "max",
      scenario: "适合高频业务、智能体与企业应用",
      badge: "旗舰套餐",
      feature: "适合高频业务与企业应用",
    },
  ];
  return variants[tierIndex];
}

function time(value) {
  return value ? new Date(value).toLocaleString("zh-CN") : "-";
}

function usageTokenTotal(items = []) {
  return items.reduce((sum, item) => sum + Number(item.cost || 0), 0);
}

function customerQuotaSummary(user = {}, usage = []) {
  const nonNegative = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  };
  const remaining = nonNegative(user.balance);
  const total = Math.max(nonNegative(user.packageCredits), remaining);
  const used = Math.max(0, total - remaining);
  const detailed = usageTokenTotal(usage);
  return { total, used, remaining, detailed, unitemized: Math.max(0, used - detailed) };
}

const accountingDayFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function isoDay(d) {
  const parts = Object.fromEntries(accountingDayFormatter.formatToParts(d).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// 客户「账户」页用量仪表盘：近 7 日消费金额（¥）与调用次数
function renderCustomerUsageDashboard(usage, quotaSummary = {}, gatewayUsage = state.apiKeyUsage) {
  const el = $("#cUsageDashboard");
  if (!el) return;
  const includedUsageIds = new Set(
    Array.isArray(gatewayUsage?.includedUsageIds) ? gatewayUsage.includedUsageIds : [],
  );
  // qiniu-tool entries are already folded into API-key usage by the server.
  // Keep only records not included there (for example direct media jobs) so the
  // dashboard never counts the same service charge twice.
  const items = (Array.isArray(usage) ? usage : []).filter(
    (item) => !includedUsageIds.has(item.id),
  );
  const windowDays = Math.max(1, Number(gatewayUsage?.days || 7));
  const days = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const key = isoDay(new Date(Date.now() - i * 24 * 60 * 60 * 1000));
    const [, month, day] = key.split("-");
    days.push({ key, label: `${Number(month)}/${Number(day)}`, cost: 0, calls: 0 });
  }
  const dayIdx = new Map(days.map((day, index) => [day.key, index]));
  const recentItems = items.filter((item) => {
    const timestamp = new Date(item.createdAt || 0);
    return Number.isFinite(timestamp.getTime()) && dayIdx.has(isoDay(timestamp));
  });
  const gatewaySummary = gatewayUsage?.windowSummary || {};
  const totalCalls = recentItems.length + Number(gatewaySummary.calls || 0);
  const totalIn = recentItems.reduce((s, it) => s + Number(it.promptTokens || 0), 0)
    + Number(gatewaySummary.promptTokens || 0);
  const totalOut = recentItems.reduce((s, it) => s + Number(it.completionTokens || 0), 0)
    + Number(gatewaySummary.completionTokens || 0);
  const totalCost = recentItems.reduce((s, it) => s + Number(it.cost || 0), 0)
    + Number(gatewaySummary.quota || 0);
  const billedCost = Number.isFinite(Number(quotaSummary.used))
    ? Math.max(0, Number(quotaSummary.used))
    : totalCost;
  const unitemized = Math.max(0, Number(quotaSummary.unitemized || 0));

  if (totalCalls === 0 && billedCost === 0) {
    el.innerHTML = `<div class="ud-empty usage-empty"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 19h16M7 16V10M12 16V6M17 16v-4"/></svg><span>暂无用量数据，调用模型后这里会展示统计</span></div>`;
    return;
  }

  // 按模型聚合(按消耗排序,取前 8)
  const byModel = new Map();
  for (const item of Array.isArray(gatewayUsage?.windowModels) ? gatewayUsage.windowModels : []) {
    const name = shortModelName(item.name) || "未知";
    const entry = byModel.get(name) || { calls: 0, cost: 0 };
    entry.calls += Number(item.calls || 0);
    entry.cost += Number(item.quota || 0);
    byModel.set(name, entry);
  }
  for (const it of recentItems) {
    const name = shortModelName(it.model) || "未知";
    const e = byModel.get(name) || { calls: 0, cost: 0 };
    e.calls += 1;
    e.cost += Number(it.cost || 0);
    byModel.set(name, e);
  }
  const models = [...byModel.entries()].sort((a, b) => b[1].cost - a[1].cost).slice(0, 8);

  // 近期消耗趋势
  for (const item of Array.isArray(gatewayUsage?.trend) ? gatewayUsage.trend : []) {
    const i = dayIdx.get(String(item.day || "").slice(0, 10));
    if (i != null) {
      days[i].cost += Number(item.quota || 0);
      days[i].calls += Number(item.calls || 0);
    }
  }
  for (const it of recentItems) {
    const i = dayIdx.get(isoDay(new Date(it.createdAt)));
    if (i != null) {
      days[i].cost += Number(it.cost || 0);
      days[i].calls += 1;
    }
  }
  const maxDayCost = Math.max(0, ...days.map((d) => d.cost));

  const cards = `
    <div class="ud-cards">
      <article><small>近 ${windowDays} 日模型请求</small><strong>${credits(totalCalls)}</strong><span>次（搜索费用已并入对应模型）</span></article>
      <article><small>近 ${windowDays} 日消费</small><strong>${cny(totalCost)}</strong><span>日均 ${cny(totalCost / Math.max(1, windowDays))}</span></article>
      <article><small>已消费</small><strong>${cny(billedCost)}</strong><span>以平台账本为准</span></article>
      <article><small>近 ${windowDays} 日使用模型</small><strong>${byModel.size}</strong><span>个模型</span></article>
    </div>`;

  // 计量规则:整条轨道 = 已同步模型明细(100%),每个条长 = 该模型占明细的比例
  // 用量分散时各条都短(不再空撑);只有某模型占主导时条才长
  const modelBars = models.length
    ? `<div class="ud-chart"><div class="ud-chart-head"><h4>近 ${windowDays} 日按模型消费金额</h4><div class="ud-chart-stats">共 <b>${byModel.size}</b> 个模型 · 最高占比 <b>${((models[0][1].cost / Math.max(1, totalCost)) * 100).toFixed(0)}%</b></div></div><div class="ud-bars">${models
        .map(([name, e]) => {
          const pct = (e.cost / Math.max(1, totalCost)) * 100;
          return `
          <div class="ud-bar-row">
            <span class="ud-bar-label" title="${name}">${name}</span>
            <div class="ud-bar-track"><div class="ud-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <span class="ud-bar-val">${cny(e.cost)} · ${pct.toFixed(0)}%</span>
          </div>`;
        })
        .join("")}</div></div>`
    : unitemized > 0
      ? `<div class="ud-chart"><div class="ud-chart-head"><h4>计费对账</h4><div class="ud-chart-stats">网关已扣 <b>${cny(unitemized)}</b>，暂无模型明细</div></div><div class="ud-empty">该金额已从账户余额扣减；模型明细同步后会展示在这里。</div></div>`
      : "";

  const trend = trendAreaHtml(days, maxDayCost);

  el.innerHTML = `${cards}${modelBars}${trend}`;
}

function apiKeyUsageStatusLabel(status) {
  if (status === "active") return "启用中";
  if (status === "disabled") return "已停用";
  return "已删除";
}

function apiKeyUsageDayLabel(day) {
  const parts = String(day || "").split("-");
  return parts.length === 3 ? `${Number(parts[1])}/${Number(parts[2])}` : "-";
}

function apiKeyUsageTrendHtml(items = []) {
  const trend = Array.isArray(items) ? items : [];
  if (!trend.some((item) => Number(item.quota || 0) > 0)) return "";
  const maxQuota = Math.max(1, ...trend.map((item) => Number(item.quota || 0)));
  return `
    <section class="ud-chart aku-trend-panel">
      <div class="ud-chart-head"><h4>近 ${trend.length || 7} 日消费趋势</h4><div class="ud-chart-stats">合计 <b>${cny(trend.reduce((sum, item) => sum + Number(item.quota || 0), 0))}</b></div></div>
      <div class="aku-trend" role="img" aria-label="近七日 API Key 消费趋势">
        ${trend.map((item) => {
          const quota = Number(item.quota || 0);
          const height = quota > 0 ? Math.max(5, (quota / maxQuota) * 100) : 0;
          return `<div class="aku-trend-item" title="${apiKeyUsageDayLabel(item.day)}：${cny(quota)}，${credits(item.calls || 0)} 次调用"><strong>${quota > 0 ? cny(quota) : ""}</strong><div class="aku-trend-track"><i style="height:${height.toFixed(1)}%"></i></div><small>${apiKeyUsageDayLabel(item.day)}</small></div>`;
        }).join("")}
      </div>
    </section>`;
}

function customerUsageSourceLabel(source) {
  const value = String(source || "");
  if (value === "totas-media" || value === "seedance-media" || value === "official-media") return "Seedance 视频";
  if (value === "qiniu-media") return "媒体任务";
  if (value === "qiniu-tool") return "工具调用";
  if (value === "chat" || value === "portal-chat") return "对话";
  return value || "模型调用";
}

function customerUsageRecordRows(usage = []) {
  return (Array.isArray(usage) ? usage : [])
    .filter((item) => item && item.source !== "qiniu-tool")
    .slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function customerUsageIsFailed(item) {
  const status = String(item?.status || "").toLowerCase();
  const billing = String(item?.billingStatus || item?.billing?.status || "").toLowerCase();
  return status === "failed" || status === "cancelled" || status === "expired" || billing === "refunded" || Boolean(item?.errorMessage);
}

function customerUsageStatusLabel(item) {
  if (!customerUsageIsFailed(item)) return "已结算";
  const billing = String(item?.billingStatus || item?.billing?.status || "").toLowerCase();
  if (billing === "refunded") return "失败已退冻结";
  return "失败";
}

function customerFacingUsageError(item) {
  let msg = String(item?.errorMessage || item?.error?.message || item?.error || "").trim();
  if (!customerUsageIsFailed(item) && !msg) return "";
  msg = msg.replace(/\s*Request\s*id\s*:\s*\S+/gi, "").trim();
  // Client-side fallback map for any older English rows still in memory/cache.
  const localMap = [
    [/copyright|版权|OutputVideoSensitiveContentDetected|media_OutputVideoSensitive/i, "内容未通过版权/合规审核，任务已失败；已退回冻结金额。请调整提示词或素材后重试"],
    [/InputImageSensitiveContentDetected\.PrivacyInformation|may contain real person/i, "参考图或素材可能包含未核验的真人；请先对该出镜人完成 API 真人核验（一账号可核验多人，勿用他人的核验组）后再试。已退回冻结金额"],
    [/SensitiveContent|sensitive|risk|安全策略/i, "提示词或参考素材未通过内容安全审核，任务已失败；已退回冻结金额。请调整后重试"],
  ];
  for (const [re, mapped] of localMap) {
    if (re.test(msg)) { msg = mapped; break; }
  }
  msg = msg
    .replace(/不被上游模型接受/g, "不被模型接受")
    .replace(/未获得上游任务\s*ID/gi, "未获受理")
    .replace(/上游任务\s*ID/gi, "任务编号")
    .replace(/上游/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!msg) return customerUsageIsFailed(item) ? "任务失败，已退回冻结金额" : "";
  if (customerUsageIsFailed(item) && !/退回冻结|已退款|全额退/.test(msg)) {
    msg = `${msg.replace(/[。；;\s]+$/u, "")}；已退回冻结金额`;
  }
  return msg;
}

function renderCustomerUsageRecords(usage = state.customer?.usage) {
  const el = $("#cUsageRecords");
  if (!el) return;
  const rows = customerUsageRecordRows(usage);
  if (!rows.length) {
    el.innerHTML = `<div class="ud-empty usage-empty"><span>暂无调用记录。Seedance 视频成功结算或失败退款后会显示在这里。</span></div>`;
    return;
  }
  const mediaRows = rows.filter((item) => String(item.source || "").includes("media"));
  const failedRows = rows.filter((item) => customerUsageIsFailed(item));
  const totalCost = rows.reduce((sum, item) => sum + (customerUsageIsFailed(item) ? 0 : Number(item.cost || 0)), 0);
  const summary = `<div class="usage-records-summary"><span>共 <b>${credits(rows.length)}</b> 条</span><span>视频 <b>${credits(mediaRows.length)}</b> 条</span><span>失败 <b>${credits(failedRows.length)}</b> 条</span><span>合计消费 <b>${cny(totalCost)}</b></span></div>`;
  const body = rows.slice(0, 100).map((item) => {
    const failed = customerUsageIsFailed(item);
    const tokens = Number(item.completionTokens || item.units || 0);
    const tokenCell = (!failed && tokens > 0) ? credits(tokens) : "-";
    const task = item.mediaTaskId ? String(item.mediaTaskId).replace(/^media_/, "").slice(0, 10) : "-";
    const statusLabel = customerUsageStatusLabel(item);
    const err = customerFacingUsageError(item);
    const statusClass = failed ? "pill usage-status-pill usage-status-failed" : "pill usage-status-pill usage-status-ok";
    const errCell = err
      ? `<span class="usage-error-text" title="${escapeHtml(err)}">${escapeHtml(err)}</span>`
      : `<span class="muted">-</span>`;
    return `<tr class="${failed ? "usage-row-failed" : ""}">
      <td>${time(item.createdAt)}</td>
      <td title="${escapeHtml(item.model || "")}">${escapeHtml(shortModelName(item.model) || item.model || "-")}</td>
      <td><span class="pill usage-source-pill">${escapeHtml(customerUsageSourceLabel(item.source))}</span></td>
      <td><span class="${statusClass}">${escapeHtml(statusLabel)}</span></td>
      <td class="num">${tokenCell}</td>
      <td class="num"><strong>${failed ? "¥0.00" : cny(item.cost)}</strong></td>
      <td class="muted" title="${escapeHtml(item.mediaTaskId || item.id || "")}">${escapeHtml(task)}</td>
      <td class="usage-error-cell">${errCell}</td>
    </tr>`;
  }).join("");
  el.innerHTML = `${summary}<div class="table-wrap usage-records-table"><table>
    <thead><tr><th>时间</th><th>模型</th><th>类型</th><th>状态</th><th>用量 Token</th><th>消费</th><th>任务</th><th>失败原因</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>${rows.length > 100 ? `<p class="muted usage-records-more">仅展示最近 100 条，更早记录可联系管理员导出。</p>` : ""}`;
}

function renderCustomerApiKeyUsage(data = state.apiKeyUsage) {
  const el = $("#cApiKeyUsageDashboard");
  if (!el) return;
  if (!data) {
    el.innerHTML = `<div class="ud-empty">正在加载 API Key 用量…</div>`;
    return;
  }

  const summary = data.summary || {};
  const keys = Array.isArray(data.keys) ? data.keys : [];
  const models = Array.isArray(data.models) ? data.models : [];
  const searchPricing = data.toolPricing?.webSearch || {};
  const searchPricingNote = Number(searchPricing.creditsPerRequest || 0) > 0
    ? `联网搜索 ¥${Number(searchPricing.priceCnyPerRequest || 0).toFixed(3)}/次；仅搜索服务成功时结算。`
    : "";
  const maxModelQuota = Math.max(1, ...models.map((item) => Number(item.quota || 0)));
  const keyCards = keys.length
    ? `<div class="aku-key-grid">${keys.map((key) => {
      const modelTags = (key.models || []).length
        ? key.models.slice(0, 4).map((model) => `<span title="${escapeHtml(model.name)}：${credits(model.calls)} 次 · ${cny(model.quota)}">${escapeHtml(shortModelName(model.name) || model.name)} <b>${cny(model.quota)}</b></span>`).join("")
        : `<span class="empty">暂无模型调用</span>`;
      const lastUsed = key.lastUsedAt ? time(key.lastUsedAt) : "尚未调用";
      return `
        <article class="aku-key-card">
          <div class="aku-key-head">
            <div><small>API Key</small><h4 title="${escapeHtml(key.name)}">${escapeHtml(key.name)}</h4><p>${key.prefix ? `${escapeHtml(key.prefix)}…` : "网关历史 Key"}</p></div>
            <span class="aku-key-status ${escapeHtml(key.status || "deleted")}">${apiKeyUsageStatusLabel(key.status)}</span>
          </div>
          <dl class="aku-key-metrics">
            <div><dt>调用次数</dt><dd>${credits(key.calls)}</dd></div>
            <div><dt>累计消费</dt><dd>${cny(key.quota)}</dd></div>
            <div><dt>平均每次</dt><dd>${Number(key.calls || 0) > 0 ? cny(Number(key.quota || 0) / Number(key.calls)) : "¥0.00"}</dd></div>
          </dl>
          <p class="aku-key-last">最近调用：<b>${lastUsed}</b></p>
          <div class="aku-key-models"><small>模型分布</small><div>${modelTags}</div></div>
        </article>`;
    }).join("")}</div>`
    : `<p class="aku-inline-empty">暂无 API Key，可在“账户中心 → API 密钥”创建。</p>`;
  const modelDistribution = models.length
    ? `<section class="ud-chart"><div class="ud-chart-head"><h4>模型分布（消费金额）</h4><div class="ud-chart-stats">共 <b>${credits(summary.modelCount || models.length)}</b> 个模型</div></div><div class="ud-bars">${models.slice(0, 8).map((model) => {
      const width = Number(model.quota || 0) > 0 ? Math.max(2, (Number(model.quota || 0) / maxModelQuota) * 100) : 0;
      return `<div class="ud-bar-row"><span class="ud-bar-label" title="${escapeHtml(model.name)}">${escapeHtml(shortModelName(model.name) || model.name)}</span><div class="ud-bar-track"><div class="ud-bar-fill" style="width:${width.toFixed(1)}%"></div></div><span class="ud-bar-val">${cny(model.quota)} · ${credits(model.calls)} 次</span></div>`;
    }).join("")}</div></section>`
    : "";
  const trendHtml = apiKeyUsageTrendHtml(data.trend || []);
  const mediaUsageRows = customerUsageRecordRows(state.customer?.usage).filter((item) => String(item.source || "").includes("media"));
  const mediaUsageCost = mediaUsageRows.reduce((sum, item) => sum + Number(item.cost || 0), 0);
  const noUsageNote = mediaUsageRows.length
    ? `<p class="aku-availability-note">本账号有 <b>${credits(mediaUsageRows.length)}</b> 条 Seedance/媒体消耗（合计 <b>${cny(mediaUsageCost)}</b>）。视频走媒体接口结算，不会出现在上方 New API 调用日志里，请查看下方「调用记录」。</p>`
    : (Number(summary.calls || 0) === 0
      ? `<p class="aku-availability-note">近段时间没有文本模型 API Key 调用。若只跑了 Seedance 视频，请直接看上方用量仪表盘和下方「调用记录」。</p>`
      : "");
  const unavailable = data.available
    ? ""
    : `<p class="aku-availability-note">调用日志网关暂不可用，已展示本账号已创建的 API Key；稍后刷新即可查看实时统计。</p>`;

  el.innerHTML = `
    ${unavailable}
    <p class="aku-availability-note">金额以平台账本为准 · 搜索费用计入触发它的对话模型 · 视频按实际用量结算${searchPricingNote ? ` · ${searchPricingNote.replace(/；仅搜索服务成功时结算。$/, "")}` : ""}</p>
    <div class="ud-cards aku-summary-cards">
      <article><small>API Key</small><strong>${credits(summary.keyCount || 0)}</strong><span>启用 ${credits(summary.activeKeyCount || 0)} 把</span></article>
      <article><small>总调用</small><strong>${credits(summary.calls || 0)}</strong><span>模型请求</span></article>
      <article><small>历史累计消费</small><strong>${cny(summary.quota || 0)}</strong><span>已包含搜索工具费用</span></article>
      <article><small>平均每次调用</small><strong>${Number(summary.calls || 0) > 0 ? cny(Number(summary.quota || 0) / Number(summary.calls)) : "¥0.00"}</strong><span>历史累计消费 ÷ 总调用</span></article>
    </div>
    ${trendHtml}
    ${modelDistribution}
    ${noUsageNote}
    ${keys.length ? `<section class="aku-key-section"><div class="ud-chart-head"><h4>按 API Key 明细</h4><div class="ud-chart-stats">每把 Key 独立汇总调用次数、消费金额及模型分布</div></div>${keyCards}</section>` : keyCards}`;
}

async function loadCustomerApiKeyUsage() {
  const el = $("#cApiKeyUsageDashboard");
  if (!el) return;
  el.innerHTML = `<div class="ud-empty">正在同步 API Key 调用日志…</div>`;
  try {
    const data = await request("/api/customer/api-key-usage?days=7");
    state.apiKeyUsage = data;
    renderCustomerApiKeyUsage(data);
    if (state.customer) {
      renderCustomerUsageDashboard(state.customer.usage, state.customer.quotaSummary, data);
      renderCustomerUsageRecords(state.customer.usage);
    }
  } catch (error) {
    el.innerHTML = `<div class="ud-empty">${escapeHtml(error.message || "API Key 用量暂不可用")}</div>`;
  }
}

// 近期消耗:平滑面积折线图(纯 SVG,无依赖)
function trendAreaHtml(days, maxDayCost) {
  const windowDays = Math.max(1, days.length);
  const total = days.reduce((s, d) => s + Number(d.cost || 0), 0);
  const avg = total / windowDays;
  const peak = days.reduce((a, b) => (b.cost > a.cost ? b : a), days[0] || { cost: 0, label: "" });
  const peakIdx = days.findIndex((d) => d === peak);
  const head = `<div class="ud-chart-head"><h4>近 ${windowDays} 天消耗（元）</h4>` +
    `<div class="ud-chart-stats">合计 <b>${cny(total)}</b> · 日均 <b>${cny(avg)}</b> · 峰值 <b>${cny(peak.cost)}</b></div></div>`;

  if (!maxDayCost) {
    return "";
  }

  const W = 720, H = 200, padL = 16, padR = 16, padT = 26, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const n = days.length, baseY = padT + plotH;
  const clampY = (y) => Math.max(padT, Math.min(baseY, y));
  const pts = days.map((d, i) => ({
    x: n === 1 ? padL + plotW / 2 : padL + (plotW / (n - 1)) * i,
    y: clampY(baseY - (d.cost / maxDayCost) * plotH),
    d,
  }));
  const linePath = n === 1
    ? `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
    : smoothPath(pts, clampY);
  const areaPath = `${linePath} L ${pts[n - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;

  const grid = [0, 0.5, 1]
    .map((f) => `<line class="ud-grid" x1="${padL}" y1="${(baseY - f * plotH).toFixed(1)}" x2="${W - padR}" y2="${(baseY - f * plotH).toFixed(1)}"/>${f > 0 ? `<text class="ud-xlab" text-anchor="end" x="${W - padR}" y="${(baseY - f * plotH - 4).toFixed(1)}">${cny(maxDayCost * f)}</text>` : ""}`)
    .join("");

  const dots = pts
    .map((p, i) => {
      const isToday = i === n - 1;
      const isPeak = i === peakIdx && peak.cost > 0;
      const title = `${p.d.label} · ${cny(p.d.cost)} · ${p.d.calls} 次`;
      const peakLabel = isPeak
        ? `<text class="ud-peak-label" x="${p.x.toFixed(1)}" y="${(p.y - 10).toFixed(1)}">${cny(peak.cost)}</text>`
        : "";
      return `<g class="ud-pt${isToday ? " ud-pt-today" : ""}"><title>${title}</title><circle class="ud-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isToday ? 4.5 : 3.5}"/>${peakLabel}</g>`;
    })
    .join("");

  const xlabels = pts
    .map((p) => `<text class="ud-xlab" x="${p.x.toFixed(1)}" y="${H - 8}">${p.d.label}</text>`)
    .join("");

  const svg = `
  <svg class="ud-area" viewBox="0 0 ${W} ${H}" role="img" aria-label="近 ${windowDays} 天消耗金额趋势">
    <defs>
      <linearGradient id="udAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" style="stop-color:rgba(15,118,110,.30)"/>
        <stop offset="100%" style="stop-color:rgba(15,118,110,.02)"/>
      </linearGradient>
    </defs>
    ${grid}
    <path class="ud-area-fill" d="${areaPath}"/>
    <path class="ud-area-line" d="${linePath}"/>
    ${dots}
    ${xlabels}
  </svg>`;

  return `<div class="ud-chart ud-chart-trend">${head}<div class="ud-trend-wrap">${svg}</div></div>`;
}

// Catmull-Rom → 三次贝塞尔(平滑曲线),控制点 y 钳制在绘图区内防溢出
function smoothPath(pts, clampY) {
  if (pts.length < 2) return "";
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.remove("hidden");
  setTimeout(() => node.classList.add("hidden"), 2600);
}

async function request(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || "请求失败");
    error.status = res.status;
    throw error;
  }
  return data;
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

// 把后端返回的支付宝支付表单 HTML 写入新窗口并自动提交,跳转到支付宝收银台。
// 支付宝电脑网站支付(alipay.trade.page.pay)返回的是一段带 <script>auto submit</script> 的表单。
function submitPayForm(formHtml) {
  const win = window.open("", "_blank");
  if (!win) {
    toast("请允许弹出窗口以打开支付页面");
    return;
  }
  win.document.write(formHtml);
  win.document.close();
}

// 微信支付:弹出二维码弹窗 + 轮询订单状态,支付成功自动入账。
// codeUrl 是 weixin://wxpay/bizpayurl?pr=xxx,用在线 QR 服务转成图片。
function showWechatQR(codeUrl, orderId) {
  // 弹窗 DOM
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.style.cssText = "display:flex;align-items:center;justify-content:center;z-index:999";
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=${encodeURIComponent(codeUrl)}`;
  overlay.innerHTML = `
    <div class="auth-modal" style="text-align:center;width:min(360px,92vw)">
      <button type="button" class="auth-close" aria-label="关闭">✕</button>
      <h3 style="margin:0 0 8px;color:#07c160">微信扫码支付</h3>
      <p class="muted" style="font-size:13px;margin:0 0 16px">请用微信扫描下方二维码完成支付</p>
      <img src="${qrUrl}" width="240" height="240" alt="微信支付二维码" style="border-radius:8px" />
      <p id="wxPayStatus" class="muted" style="font-size:13px;margin:16px 0 0">等待扫码支付...</p>
    </div>`;
  document.body.appendChild(overlay);
  const closeBtn = overlay.querySelector(".auth-close");
  const statusEl = overlay.querySelector("#wxPayStatus");
  // uiClosed 只关弹窗;后台仍继续轮询,避免用户提前关掉窗口后余额不刷新
  let uiClosed = false;
  const close = () => { uiClosed = true; overlay.remove(); };
  closeBtn.addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

  const paintPaidBalance = (r) => {
    const bal = r?.user?.balance;
    if (bal == null && r?.balance == null) return;
    const credits = bal != null ? Number(bal) : Number(r.balance);
    const text = cny(credits);
    if ($("#cBalance")) $("#cBalance").textContent = text;
    if ($("#cRechargeBalance")) $("#cRechargeBalance").textContent = text;
    if ($("#usageWalletBalance")) $("#usageWalletBalance").textContent = text;
    if (state.customer?.user) state.customer.user.balance = credits;
  };

  // 轮询订单状态(每 2 秒,最多 5 分钟);关弹窗后仍继续直到成功或超时
  let elapsed = 0;
  const poll = async () => {
    try {
      const r = await request(`/api/customer/orders/${orderId}/pay-status`);
      if (r.paid) {
        if (!uiClosed && statusEl) {
          statusEl.textContent = "支付成功！余额已到账";
          statusEl.style.color = "#07c160";
        }
        toast("微信支付成功，余额已到账");
        paintPaidBalance(r);
        try { await loadCustomer(); } catch { /* 瞬时失败时至少已用查单返回的余额刷新顶部显示 */ }
        if (!uiClosed) setTimeout(close, 1500);
        return;
      }
    } catch { /* 忽略瞬时错误,继续轮询 */ }
    elapsed += 2;
    if (elapsed > 300) { // 5 分钟超时
      if (!uiClosed && statusEl) {
        statusEl.textContent = "支付超时,请重试或联系客服";
        statusEl.style.color = "#e54d42";
      }
      return;
    }
    setTimeout(poll, 2000);
  };
  setTimeout(poll, 2000);
}

// 注册表单:仅在后台启用 SMTP 邮箱验证码时显示验证码栏
(async () => {
  try {
    const cfg = await request("/api/public-config");
    const row = document.querySelector("#registerForm .register-code");
    if (!row) return;
    const input = row.querySelector("input[name='code']");
    if (cfg.smtpEnabled) {
      row.classList.remove("hidden");
      if (input) input.required = true;
    } else {
      row.classList.add("hidden");
      if (input) input.required = false;
    }
  } catch {
    /* 读取失败按未启用处理(隐藏验证码栏),后端同样不强制 */
  }
})();

async function loadAdmin() {
  state.admin = await request("/api/bootstrap");
  renderAdmin();
}

function billingReviewRows(data = {}) {
  const genericRows = Array.isArray(data.items) ? data.items : null;
  const isMediaRow = (item) =>
    ["media", "image", "video"].includes(String(item?.reviewKind || item?.kind || "").toLowerCase())
    || Boolean(item?.mediaTaskId || item?.taskId);
  const tools = genericRows
    ? genericRows.filter((item) => !isMediaRow(item))
    : Array.isArray(data.tools)
      ? data.tools
      : Array.isArray(data.toolReviews) ? data.toolReviews : [];
  const media = genericRows
    ? genericRows.filter(isMediaRow)
    : Array.isArray(data.media)
      ? data.media
      : Array.isArray(data.mediaReviews) ? data.mediaReviews : [];
  const deadLetters = Array.isArray(data.deadLetters)
    ? data.deadLetters
    : Array.isArray(data.toolDeadLetters) ? data.toolDeadLetters : [];
  const rows = [
    ...tools.map((item) => ({ ...item, reviewKind: "tool" })),
    ...media.map((item) => ({ ...item, reviewKind: "media" })),
    ...deadLetters.map((item) => ({ ...item, status: item.status || "dead_letter", reviewKind: "tool" })),
  ];
  const merged = new Map();
  rows.forEach((item, index) => {
    const recordId = item.reviewKind === "tool"
      ? item.billingId || item.id
      : item.mediaTaskId || item.taskId || item.id;
    const key = recordId
      ? `${item.reviewKind}:${recordId}`
      : `${item.reviewKind}:anonymous:${index}`;
    merged.set(key, merged.has(key) ? { ...merged.get(key), ...item } : item);
  });
  return [...merged.values()].sort((left, right) =>
    String(right.updatedAt || right.createdAt || "").localeCompare(
      String(left.updatedAt || left.createdAt || ""),
    ));
}

function billingReviewStatusLabel(status) {
  return {
    review_pending: "待人工复核",
    refund_pending: "退款待重试",
    settle_pending: "结算待重试",
    dead_letter: "自动恢复已停止",
  }[String(status || "")] || String(status || "待复核");
}

function renderBillingReviews(data = state.billingReviews || {}) {
  const list = $("#billingReviewList");
  if (!list) return;
  const rows = billingReviewRows(data);
  const toolCount = rows.filter((item) => item.reviewKind === "tool").length;
  const mediaCount = rows.length - toolCount;
  if ($("#billingReviewTotal")) $("#billingReviewTotal").textContent = credits(rows.length);
  if ($("#billingReviewToolCount")) $("#billingReviewToolCount").textContent = credits(toolCount);
  if ($("#billingReviewMediaCount")) $("#billingReviewMediaCount").textContent = credits(mediaCount);

  if (!rows.length) {
    list.innerHTML = '<tr><td colspan="8" class="muted">当前没有需要人工核销的计费记录。</td></tr>';
    return;
  }

  list.innerHTML = rows.map((item) => {
    const kind = item.reviewKind;
    const recordId = String(kind === "tool"
      ? item.billingId || item.id || ""
      : item.mediaTaskId || item.taskId || item.id || "");
    const kindLabel = kind === "tool" ? "工具调用" : "媒体任务";
    const service = kind === "tool"
      ? item.tool || item.model || "未知工具"
      : `${item.mediaKind || item.kind || "媒体"} · ${item.model || "未知模型"}`;
    const reason = item.reviewReason || item.lastError || item.error || "供应商结果不确定";
    const updatedAt = item.updatedAt || item.createdAt;
    return `
      <tr>
        <td><strong>${kindLabel}</strong><br><span class="muted">${escapeHtml(recordId || "-")}</span></td>
        <td>${escapeHtml(item.userEmail || item.userId || "-")}</td>
        <td>${escapeHtml(service)}</td>
        <td><span class="pill">${escapeHtml(billingReviewStatusLabel(item.status || item.billing?.status))}</span></td>
        <td>${cny(item.cost || item.billing?.cost || 0)}</td>
        <td>${escapeHtml(reason)}</td>
        <td>${updatedAt ? time(updatedAt) : "-"}</td>
        <td>
          <button type="button" class="mini" data-billing-review-kind="${kind}" data-billing-review-id="${escapeHtml(recordId)}" data-billing-review-action="settle">确认结算</button>
          <button type="button" class="mini secondary" data-billing-review-kind="${kind}" data-billing-review-id="${escapeHtml(recordId)}" data-billing-review-action="refund">确认退款</button>
        </td>
      </tr>`;
  }).join("");
}

async function loadBillingReviews() {
  const list = $("#billingReviewList");
  const refreshButton = $("#billingReviewRefresh");
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.textContent = "同步中…";
  }
  if (list && !state.billingReviews) {
    list.innerHTML = '<tr><td colspan="8" class="muted">正在同步待核销记录…</td></tr>';
  }
  try {
    state.billingReviews = await request("/api/admin/billing-reviews", { cache: "no-store" });
    renderBillingReviews();
  } catch (error) {
    if (list) {
      list.innerHTML = `<tr><td colspan="8" class="error">${escapeHtml(error.message || "计费核销列表加载失败")}</td></tr>`;
    }
    toast(`计费核销列表加载失败：${error.message}`);
  } finally {
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.textContent = "刷新列表";
    }
  }
}

function financeCurrency(value) {
  return `¥${money(value)}`;
}

function financePercent(value) {
  return `${(Math.max(0, Number(value) || 0) * 100).toFixed(1)}%`;
}

async function loadFinanceMonitor({ silent = false } = {}) {
  const button = $("#fmRefreshBtn");
  if (!silent && button) {
    button.disabled = true;
    button.textContent = "同步中…";
  }
  try {
    const days = Number($("#fmDaysSelect")?.value || 30);
    state.financeMonitor = await request(`/api/admin/finance-monitor?days=${days}`);
    renderFinanceMonitor();
  } catch (error) {
    if (!silent) toast(`财务数据同步失败：${error.message}`);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "立即刷新";
    }
  }
}

function financeTrendSvg(series) {
  const rows = Array.isArray(series) ? series : [];
  if (!rows.length) return '<div class="fm-empty">暂无趋势数据</div>';
  const width = 880;
  const height = 260;
  const left = 44;
  const right = 18;
  const top = 20;
  const bottom = 34;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maxMoney = Math.max(1, ...rows.flatMap((row) => [Number(row.receivable) || 0, Number(row.received) || 0, Number(row.invoiced) || 0]));
  const maxTokens = Math.max(1, ...rows.map((row) => Number(row.totalTokens) || 0));
  const x = (index) => left + (rows.length === 1 ? plotWidth / 2 : (index / (rows.length - 1)) * plotWidth);
  const moneyY = (value) => top + plotHeight - ((Number(value) || 0) / maxMoney) * plotHeight;
  const tokenY = (value) => top + plotHeight - ((Number(value) || 0) / maxTokens) * plotHeight;
  const line = (key, yScale) => rows.map((row, index) => `${index ? "L" : "M"}${x(index).toFixed(1)},${yScale(row[key]).toFixed(1)}`).join(" ");
  const labelStep = Math.max(1, Math.ceil(rows.length / 7));
  const labels = rows.map((row, index) => index % labelStep === 0 || index === rows.length - 1
    ? `<text x="${x(index).toFixed(1)}" y="${height - 10}" text-anchor="middle">${row.day.slice(5)}</text>`
    : "").join("");
  const grid = [0, 0.5, 1].map((ratio) => {
    const y = top + plotHeight * ratio;
    return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}"/><text x="${left - 8}" y="${y + 4}" text-anchor="end">${money(maxMoney * (1 - ratio))}</text>`;
  }).join("");
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
    <g class="fm-chart-grid">${grid}${labels}</g>
    <path class="fm-chart-line receivable" d="${line("receivable", moneyY)}"/>
    <path class="fm-chart-line received" d="${line("received", moneyY)}"/>
    <path class="fm-chart-line token" d="${line("totalTokens", tokenY)}"/>
  </svg>`;
}

function renderFinanceMonitor() {
  const data = state.financeMonitor;
  if (!data || !$("#finance-monitor")) return;
  const today = data.today || {};
  const month = data.month || {};
  const risks = data.risks || {};
  const cacheRate = Number(today.promptTokens) > 0 ? Number(today.cacheHitTokens) / Number(today.promptTokens) : 0;
  const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = value; };
  setText("#fmUpdatedAt", `最近同步 ${new Date(data.updatedAt).toLocaleString("zh-CN", { hour12: false })} · 每 30 秒自动刷新`);
  setText("#fmTodayReceived", financeCurrency(today.received));
  setText("#fmTodayReceivable", financeCurrency(today.receivable));
  setText("#fmTodayInvoiced", financeCurrency(today.invoiced));
  setText("#fmTodayTokens", credits(today.totalTokens));
  setText("#fmTodayCalls", credits(today.calls));
  setText("#fmCacheRate", financePercent(cacheRate));
  setText("#fmCacheTokens", credits(today.cacheHitTokens));
  setText("#fmTodayDifference", financeCurrency(today.difference));
  setText("#fmBilledQuota", cny(today.billedQuota));
  setText("#fmMonthLabel", `${data.period?.month || "本月"} 月结`);
  setText("#fmCollectionRate", financePercent(month.collectionRate));
  setText("#fmInvoiceRate", financePercent(month.invoiceRate));
  setText("#fmMonthReceivable", financeCurrency(month.receivable));
  setText("#fmMonthReceived", financeCurrency(month.received));
  setText("#fmMonthInvoiced", financeCurrency(month.invoiced));
  $("#fmCollectionBar").style.width = `${Math.min(100, Math.max(0, Number(month.collectionRate) * 100 || 0))}%`;
  $("#fmInvoiceBar").style.width = `${Math.min(100, Math.max(0, Number(month.invoiceRate) * 100 || 0))}%`;

  const riskItems = [
    ["逾期待支付订单", risks.overduePendingOrders, "超过 24 小时未支付"],
    ["已支付无流水号", risks.paidWithoutTradeNo, "需核对支付渠道"],
    ["已支付未开票", risks.uninvoicedPaidOrders, "待确认开票需求"],
    ["调用用户未映射", risks.unmappedUsageCalls, "网关账号需关联客户"],
  ];
  const riskTotal = riskItems.reduce((sum, item) => sum + (Number(item[1]) || 0), 0);
  setText("#fmRiskCount", riskTotal);
  $("#fmRiskList").innerHTML = riskTotal
    ? riskItems.map(([label, count, hint]) => `<article class="${count ? "active" : ""}"><i>${count || "✓"}</i><div><strong>${label}</strong><small>${hint}</small></div></article>`).join("")
    : '<div class="fm-all-clear"><b>✓</b><span>当前账务数据无异常</span></div>';

  const prompt = Number(today.promptTokens) || 0;
  const completion = Number(today.completionTokens) || 0;
  const total = Math.max(1, prompt + completion);
  $("#fmTokenMix").innerHTML = `<div class="fm-token-ring" style="--prompt:${(prompt / total) * 360}deg"><span><b>${credits(prompt + completion)}</b><small>总 Token</small></span></div><dl><div><dt><i class="prompt"></i>输入 Token</dt><dd>${credits(prompt)}</dd></div><div><dt><i class="completion"></i>输出 Token（含思考）</dt><dd>${credits(completion)}</dd></div><div><dt><i class="cache"></i>缓存命中</dt><dd>${credits(today.cacheHitTokens)}</dd></div><div><dt>缓存未命中</dt><dd>${credits(today.cacheMissTokens)}</dd></div></dl>`;
  $("#financeTrendChart").innerHTML = financeTrendSvg(data.series);
  $("#fmDailyRows").innerHTML = [...(data.series || [])].reverse().map((row) => `<tr><td><strong>${row.day}</strong></td><td>${financeCurrency(row.receivable)}</td><td>${financeCurrency(row.received)}</td><td>${financeCurrency(row.invoiced)}</td><td>${credits(row.calls)}</td><td>${credits(row.totalTokens)}</td><td>${credits(row.cacheHitTokens)}</td><td>${credits(row.billedQuota)}</td></tr>`).join("");
}

// ===== 财务监控明细 Tab(对应 Excel 表自动采集部分) =====
function fmDateParams() {
  return {
    startDate: $("#fmDateStart")?.value || "",
    endDate: $("#fmDateEnd")?.value || "",
    model: $("#fmModelFilter")?.value || "",
  };
}

async function loadFmDetail(tab) {
  const box = $("#fmDetailTable");
  if (!box) return;
  box.innerHTML = '<div class="fm-detail-empty">加载中...</div>';
  try {
    const params = new URLSearchParams(fmDateParams());
    let url = `/api/admin/finance-monitor/${tab}`;
    if (tab === "tech-daily") { url += "?days=30"; }
    else { url += "?" + params.toString(); }
    const data = await request(url);
    state.fmDetailData = data;
    state.fmDetailTab = tab;
    renderFmDetailTable(tab, data);
  } catch (e) {
    box.innerHTML = `<div class="fm-detail-empty">加载失败:${escapeHtml(e.message)}</div>`;
  }
}

function renderFmDetailTable(tab, data) {
  const box = $("#fmDetailTable");
  if (!box) return;
  let html = "";
  if (tab === "token-logs") {
    const rows = data.rows || [];
    if (!rows.length) { box.innerHTML = emptyHtml("暂无调用记录"); return; }
    html = tableHtml(["时间", "用户", "模型", "输入 Token", "输出 Token（含思考）", "总 Token", "耗时(ms)", "渠道", "成本(元)", "IP"],
      rows.map((r) => `<tr><td>${escapeHtml(r.time)}</td><td>${escapeHtml(r.username || r.tokenName)}</td><td>${escapeHtml(r.model)}</td><td class="num">${r.promptTokens}</td><td class="num">${r.completionTokens}</td><td class="num">${r.totalTokens}</td><td class="num">${r.useTime}</td><td><span class="${r.channelType === '自建' ? 'tag-self' : 'tag-resale'}">${escapeHtml(r.channelType)}</span></td><td class="num">${r.costCNY.toFixed(4)}</td><td>${escapeHtml(r.ip)}</td></tr>`),
      `<div class="fm-detail-summary"><span>共 ${data.total} 条</span><span>总成本 ¥${data.totalCost}</span><span>总Token ${data.totalTokens}</span></div>`);
  } else if (tab === "tech-daily") {
    const days = data.days || [];
    if (!days.length) { box.innerHTML = emptyHtml("暂无数据"); return; }
    html = tableHtml(["日期", "调用次数", "成功", "失败", "成功率%", "平均耗时(ms)", "P99(ms)", "总Token", "成本(元)"],
      days.map((r) => `<tr><td><strong>${r.day}</strong></td><td class="num">${r.calls}</td><td class="num">${r.successCalls}</td><td class="num">${r.failCalls}</td><td class="num">${r.successRate}%</td><td class="num">${r.avgMs}</td><td class="num">${r.p99Ms}</td><td class="num">${r.totalTokens}</td><td class="num">¥${r.costCNY}</td></tr>`));
  } else if (tab === "profit") {
    const rows = data.rows || [];
    if (!rows.length) { box.innerHTML = emptyHtml("暂无数据"); return; }
    html = tableHtml(["用户", "订单数", "消费确认收入(元)", "上游成本(元)", "毛利(元)", "毛利率%", "调用次数"],
      rows.map((r) => `<tr><td>${escapeHtml(r.email)}</td><td class="num">${r.orderCount}</td><td class="num">¥${r.received}</td><td class="num">¥${r.costCNY}</td><td class="num ${r.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${r.profit >= 0 ? '+' : ''}¥${r.profit}</td><td class="num">${r.profitRate}%</td><td class="num">${r.calls}</td></tr>`),
      `<div class="fm-detail-summary"><span>消费确认合计 ¥${data.totalReceived}</span><span>总成本 ¥${data.totalCost}</span><span class="${data.totalProfit >= 0 ? 'profit-positive' : 'profit-negative'}">总毛利 ¥${data.totalProfit}(${data.totalProfitRate}%)</span></div>`);
  } else if (tab === "cashier") {
    const rows = data.rows || [];
    if (!rows.length) { box.innerHTML = emptyHtml("暂无订单"); return; }
    html = tableHtml(["订单号", "用户", "套餐", "应收(元)", "状态", "支付方式", "流水号", "到账时间"],
      rows.map((r) => `<tr><td>${escapeHtml(r.orderId)}</td><td>${escapeHtml(r.userEmail)}</td><td>${escapeHtml(r.planName)}</td><td class="num">¥${r.amount}</td><td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.channel)}</td><td>${escapeHtml(r.tradeNo)}</td><td>${escapeHtml(r.paidAt)}</td></tr>`),
      `<div class="fm-detail-summary"><span>共 ${data.total} 笔</span><span>外部实收 ¥${data.externalCashReceived || 0}</span><span>消费确认 ¥${data.recognizedRevenue || 0}</span><span>钱包消费 ¥${data.walletConsumption || 0}</span><span>人工调账 ¥${data.manualAdjustments || 0}</span></div>`);
  } else if (tab === "invoices") {
    const rows = data.rows || [];
    if (!rows.length) { box.innerHTML = emptyHtml("暂无开票记录"); return; }
    html = tableHtml(["申请单号", "用户", "金额(元)", "状态", "发票抬头", "税号", "申请时间"],
      rows.map((r) => `<tr><td>${escapeHtml(r.id)}</td><td>${escapeHtml(r.userEmail)}</td><td class="num">¥${r.amount}</td><td>${escapeHtml(r.status)}</td><td>${escapeHtml(r.title)}</td><td>${escapeHtml(r.taxNo)}</td><td>${escapeHtml(r.createdAt)}</td></tr>`),
      `<div class="fm-detail-summary"><span>共 ${data.total} 条</span><span>总金额 ¥${data.totalAmount}</span></div>`);
  }
  box.innerHTML = html;
}

function tableHtml(headers, bodyRows, summary = "") {
  return `<table class="fm-detail-table"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${bodyRows.join("")}</tbody></table>${summary}`;
}
function emptyHtml(msg) { return `<div class="fm-detail-empty">${escapeHtml(msg)}</div>`; }

async function exportFmDetail() {
  const tab = state.fmDetailTab || "token-logs";
  if (tab === "overview") { toast("请先选择一个明细 Tab"); return; }
  const params = new URLSearchParams(fmDateParams());
  params.set("type", tab);
  try {
    toast("正在生成 Excel...");
    const resp = await fetch(`/api/admin/finance-monitor/export?${params}`);
    if (!resp.ok) throw new Error(`导出失败(${resp.status})`);
    const blob = await resp.blob();
    const disposition = resp.headers.get("Content-Disposition") || "";
    const filename = (disposition.match(/filename="?(.+?)\"?$/) || [])[1] || `导出_${tab}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    toast("Excel 已下载");
  } catch (e) {
    toast("导出失败:" + e.message);
  }
}

async function loadCustomer() {
  state.customer = await request("/api/customer/me");
  // 先加载智能体列表再渲染:renderChat 渲染智能体会话的助手头像时
  // 需要 state.agents 已就绪,否则取不到 agent.model 会回退成默认图标
  await loadCustomerAgents();
  renderCustomer();
}

function renderAdmin() {
  const data = state.admin;
  if (!data) return;

  $("#brandName").textContent = data.summary.appName;
  $("#mUsers").textContent = data.summary.userCount;
  $("#mPending").textContent = data.summary.pendingOrders;
  $("#mRevenue").textContent = money(data.summary.totalRevenue);
  $("#mBalance").textContent = credits(data.summary.totalUserBalance);

  // Phase B: 后台指标数字滚动 + 面板滚动揭示
  ybPulse("#mUsers, #mPending, #mRevenue, #mBalance");
  ybInitReveal("#adminApp .metrics article, #adminApp .panel");

  renderSelects();
  renderUsers();
  renderAdminRechargeSettings();
  renderOrders();
  renderInvoices();
  renderUsage();
  renderAudit();
  renderSettings();
}

async function loadAdminSupport() {
  try {
    state.supportAdmin = await request("/api/admin/support", { cache: "no-store" });
    renderAdminSupport();
  } catch (error) {
    toast(`智能客服数据加载失败：${error.message}`);
  }
}

function supportCategoryOptions(selected = "") {
  const labels = state.supportAdmin?.categoryLabels || {};
  return Object.entries(labels)
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
}

function renderSupportKnowledgeRows() {
  const box = $("#supportKbRows");
  if (!box || !state.supportAdmin) return;
  const query = String($("#supportKbSearch")?.value || "").trim().toLowerCase();
  const category = String($("#supportKbCategoryFilter")?.value || "");
  const visibility = String($("#supportKbVisibilityFilter")?.value || "");
  const status = String($("#supportKbStatusFilter")?.value || "");
  const labels = state.supportAdmin.categoryLabels || {};
  const visibilityLabels = state.supportAdmin.visibilityLabels || { customer: "客服公开", internal: "仅后台内部" };
  const statusLabels = state.supportAdmin.statusLabels || { draft: "草稿", review: "待审核", published: "已发布", disabled: "已停用" };
  const rows = (state.supportAdmin.knowledgeBase || []).filter((entry) => {
    if (category && entry.category !== category) return false;
    if (visibility && entry.visibility !== visibility) return false;
    if (status && entry.status !== status) return false;
    if (!query) return true;
    return `${entry.question} ${(entry.keywords || []).join(" ")} ${entry.answer}`.toLowerCase().includes(query);
  });
  box.innerHTML = rows.map((entry) => `
    <tr>
      <td><strong>${escapeHtml(entry.question)}</strong><small class="support-answer-preview">${escapeHtml(entry.answer)}</small></td>
      <td><span class="support-category-pill">${escapeHtml(labels[entry.category] || entry.category)}</span></td>
      <td><span class="support-visibility-pill ${entry.visibility === "internal" ? "internal" : "customer"}" title="${escapeHtml(visibilityLabels[entry.visibility] || entry.visibility)}">${entry.visibility === "internal" ? "内部" : "公开"}</span></td>
      <td><div class="support-keyword-list">${(entry.keywords || []).slice(0, 3).map((keyword) => `<span>${escapeHtml(keyword)}</span>`).join("") || "<em>未设置</em>"}${(entry.keywords || []).length > 3 ? `<em>+${entry.keywords.length - 3}</em>` : ""}</div></td>
      <td>${Number(entry.priority || 0)}</td>
      <td><span class="support-status ${entry.status === "published" ? "active" : entry.status === "review" ? "pending" : "inactive"}">${escapeHtml(statusLabels[entry.status] || entry.status)}</span>${entry.quick ? '<small class="support-quick-flag">快捷</small>' : ""}</td>
      <td>${time(entry.updatedAt)}</td>
      <td><div class="support-row-actions"><button type="button" class="mini" data-support-edit="${escapeHtml(entry.id)}">编辑</button>${entry.status === "review" ? `<button type="button" class="mini" data-support-workflow="approve" data-support-id="${escapeHtml(entry.id)}">发布</button>` : entry.status === "published" ? `<button type="button" class="mini" data-support-workflow="disable" data-support-id="${escapeHtml(entry.id)}">停用</button>` : `<button type="button" class="mini" data-support-workflow="submit" data-support-id="${escapeHtml(entry.id)}">送审</button>`}<button type="button" class="mini" data-support-versions="${escapeHtml(entry.id)}">版本</button><button type="button" class="mini danger" data-support-delete="${escapeHtml(entry.id)}">删除</button></div></td>
    </tr>
  `).join("");
  $("#supportKbEmpty")?.classList.toggle("hidden", rows.length > 0);
}

function renderAdminSupport() {
  const data = state.supportAdmin;
  if (!data) return;
  $("#samArticleCount").textContent = data.summary?.articleCount || 0;
  $("#samActiveCount").textContent = data.summary?.activeCount || 0;
  $("#samWorkflowCount").textContent = `${(data.summary?.reviewCount || 0)} 条待审核 / ${data.summary?.draftCount || 0} 条草稿`;
  $("#samUnmatchedCount").textContent = data.summary?.unmatchedCount || 0;
  $("#samUnmatchedTotal").textContent = `累计出现 ${data.summary?.unmatchedTotal || 0} 次`;
  $("#samPositiveRate").textContent = `${data.summary?.positiveRate || 0}%`;
  $("#samFeedbackCount").textContent = `${data.summary?.feedbackCount || 0} 条评价`;
  $("#samOpenRequests").textContent = data.summary?.openRequestCount || 0;

  const filter = $("#supportKbCategoryFilter");
  if (filter && filter.options.length <= 1) {
    filter.insertAdjacentHTML("beforeend", supportCategoryOptions());
  }
  const categorySelect = $("#supportKbCategory");
  if (categorySelect) categorySelect.innerHTML = supportCategoryOptions(categorySelect.value);
  renderSupportKnowledgeRows();

  const knowledgeMap = new Map((data.knowledgeBase || []).map((entry) => [entry.id, entry.question]));
  const feedbackRows = $("#supportFeedbackRows");
  if (feedbackRows) {
    feedbackRows.innerHTML = (data.feedback || []).slice(0, 30).map((item) => `
      <tr>
        <td><span class="support-feedback-mark ${item.rating}">${item.rating === "up" ? "赞" : "踩"}</span></td>
        <td><strong>${escapeHtml(item.question || "未记录问题")}</strong><small>${escapeHtml(item.userEmail || "用户")}</small></td>
        <td>${escapeHtml(knowledgeMap.get(item.faqId) || item.faqId || "未匹配")}</td>
        <td>${time(item.createdAt)}</td>
      </tr>
    `).join("") || '<tr><td colspan="4" class="support-table-empty">暂无评价</td></tr>';
  }

  const unmatchedRows = $("#supportUnmatchedRows");
  if (unmatchedRows) {
    unmatchedRows.innerHTML = (data.unmatchedQuestions || []).slice(0, 30).map((item) => `
      <tr><td><strong>${escapeHtml(item.question || "")}</strong><small>${item.status === "converted" ? "已转为知识草稿" : "待处理"}</small></td><td>${Number(item.count || 0)}</td><td>${time(item.lastAskedAt)}</td><td><div class="support-row-actions">${item.status === "open" ? `<button type="button" class="mini" data-support-convert="${escapeHtml(item.id)}">转为草稿</button>` : ""}<button type="button" class="mini danger" data-support-unmatched-delete="${escapeHtml(item.id)}">忽略</button></div></td></tr>
    `).join("") || '<tr><td colspan="4" class="support-table-empty">暂无未匹配问题</td></tr>';
  }

  const requestRows = $("#supportRequestRows");
  if (requestRows) {
    requestRows.innerHTML = (data.requests || []).slice(0, 30).map((item) => `
      <tr>
        <td><strong>${escapeHtml(item.ticketNo || item.id)}</strong><small>${escapeHtml(item.userEmail || "用户")}</small></td>
        <td><span class="support-request-message">${escapeHtml(item.message || "")}</span></td>
        <td>${({ low: "低", normal: "普通", high: "高", urgent: "紧急" }[item.priority] || "普通")}</td>
        <td>${escapeHtml(item.assignee || "未分派")}</td>
        <td><span class="support-status ${["resolved", "closed"].includes(item.status) ? "active" : "pending"}">${({ open: "待处理", in_progress: "处理中", waiting_user: "等待用户", resolved: "已解决", closed: "已关闭" }[item.status] || item.status)}</span></td>
        <td><button type="button" class="mini" data-support-ticket-edit="${escapeHtml(item.id)}">处理</button></td>
      </tr>
    `).join("") || '<tr><td colspan="6" class="support-table-empty">暂无人工客服请求</td></tr>';
  }
}

function openSupportKnowledgeEditor(entryId = "") {
  const form = $("#supportKbForm");
  if (!form) return;
  const entry = (state.supportAdmin?.knowledgeBase || []).find((item) => item.id === entryId);
  form.reset();
  form.elements.id.value = entry?.id || "";
  form.elements.category.innerHTML = supportCategoryOptions(entry?.category || "getting_started");
  form.elements.status.value = entry?.status || "draft";
  form.elements.visibility.value = entry?.visibility || "customer";
  form.elements.priority.value = entry?.priority ?? 50;
  form.elements.question.value = entry?.question || "";
  form.elements.keywords.value = (entry?.keywords || []).join("，");
  form.elements.answer.value = entry?.answer || "";
  form.elements.quick.checked = Boolean(entry?.quick);
  form.elements.handoff.checked = Boolean(entry?.handoff);
  $("#supportKbFormTitle").textContent = entry ? "编辑知识" : "新增知识";
  $("#supportKbOverlay")?.classList.add("open");
  form.elements.question.focus();
}

function closeSupportKnowledgeEditor() {
  $("#supportKbOverlay")?.classList.remove("open");
}

async function openSupportVersions(entryId) {
  const box = $("#supportVersionList");
  if (!box) return;
  box.innerHTML = '<p class="support-table-empty">正在加载版本…</p>';
  $("#supportVersionOverlay")?.classList.add("open");
  try {
    const data = await request(`/api/admin/support/knowledge/${encodeURIComponent(entryId)}/versions`, { cache: "no-store" });
    box.innerHTML = (data.versions || []).map((version) => `<article class="support-version-card"><div><strong>${escapeHtml(version.entry?.question || "历史版本")}</strong><span>${time(version.createdAt)} · ${escapeHtml(version.actor || "管理员")} · ${escapeHtml(version.action || "更新")}</span><p>${escapeHtml(version.entry?.answer || "")}</p></div><button type="button" class="mini" data-support-rollback="${escapeHtml(version.id)}" data-support-id="${escapeHtml(entryId)}">恢复此版本</button></article>`).join("") || '<p class="support-table-empty">当前还没有历史版本</p>';
  } catch (error) {
    box.innerHTML = `<p class="support-table-empty">${escapeHtml(error.message || "版本加载失败")}</p>`;
  }
}

function closeSupportVersions() { $("#supportVersionOverlay")?.classList.remove("open"); }

function openSupportTicketAdmin(ticketId) {
  const ticket = (state.supportAdmin?.requests || []).find((item) => item.id === ticketId);
  const form = $("#supportTicketAdminForm");
  if (!ticket || !form) return;
  form.reset();
  form.elements.id.value = ticket.id;
  form.elements.status.value = ticket.status || "open";
  form.elements.priority.value = ticket.priority || "normal";
  form.elements.assignee.value = ticket.assignee || "";
  form.elements.adminNote.value = ticket.adminNote || "";
  form.elements.resolution.value = ticket.resolution || "";
  $("#supportTicketAdminTitle").textContent = `处理请求 ${ticket.ticketNo || ""}`;
  $("#supportTicketAdminUser").textContent = `${ticket.userEmail || "用户"}：${ticket.message || ""}`;
  $("#supportTicketOverlay")?.classList.add("open");
}

function closeSupportTicketAdmin() { $("#supportTicketOverlay")?.classList.remove("open"); }

function renderSelects() {
  const options = state.admin.users
    .map((user) => `<option value="${escapeHtml(user.id)}">${escapeHtml(user.email)} · ¥${money(user.walletBalance || 0)} / ${cny(user.balance)}</option>`)
    .join("");
  $$("select[name='userId']").forEach((select) => {
    select.innerHTML = options;
  });
}

function renderUsers() {
  $("#usersTable").innerHTML = state.admin.users
    .map((user) => {
      const activeKeys = (user.apiKeys || []).filter((key) => key.status === "active").length;
      return `
        <tr>
          <td><strong>${escapeHtml(user.name)}</strong><br><span class="muted">${escapeHtml(user.email)}</span></td>
          <td><span class="pill">${escapeHtml(user.status)}</span></td>
          <td>¥${money(user.walletBalance || 0)}<br><span class="muted">${cny(user.balance)} 额度</span></td>
          <td>${money(user.totalRecharge)}</td>
          <td>${activeKeys}</td>
          <td>${time(user.createdAt)}</td>
          <td><button type="button" class="mini danger delete-user" data-user-id="${escapeHtml(user.id)}" data-user-email="${escapeHtml(user.email)}">删除</button></td>
        </tr>
      `;
    })
    .join("");

  $$(".delete-user").forEach((button) => {
    button.addEventListener("click", () => {
      const form = $("#deleteUserForm");
      if (!form) return;
      form.reset();
      form.elements.userId.value = button.dataset.userId || "";
      $("#deleteUserEmail").textContent = button.dataset.userEmail || "";
      $("#deleteUserError").textContent = "";
      $("#deleteUserOverlay")?.classList.add("open");
      requestAnimationFrame(() => form.elements.password.focus());
    });
  });
}

function closeDeleteUserModal() {
  $("#deleteUserOverlay")?.classList.remove("open");
  $("#deleteUserForm")?.reset();
  setText("#deleteUserError", "");
}

function normalizedRechargeAmounts(settings = {}) {
  const source = Array.isArray(settings.rechargeAmounts)
    ? settings.rechargeAmounts
    : String(settings.rechargeAmounts || "").split(/[，,\s]+/);
  const amounts = [];
  for (const item of source) {
    const amount = Number(item);
    if (!Number.isFinite(amount) || amount <= 0 || amounts.includes(amount)) continue;
    amounts.push(Math.round(amount * 100) / 100);
    if (amounts.length === 8) break;
  }
  return amounts.length ? amounts : [...DEFAULT_RECHARGE_AMOUNTS];
}

function adminRechargeFormState() {
  const form = $("#rechargeSettingsForm");
  if (!form) return null;
  const amounts = normalizedRechargeAmounts({ rechargeAmounts: form.elements.amounts.value });
  const selected = Number(form.elements.defaultAmount.value);
  const defaultAmount = amounts.includes(selected) ? selected : (amounts.includes(100) ? 100 : amounts[0]);
  return { form, amounts, defaultAmount };
}

function renderAdminRechargePreview(amounts, defaultAmount) {
  const preview = $("#adminRechargeAmountPreview");
  if (preview) {
    preview.innerHTML = `${amounts.map((amount) => `<span class="admin-recharge-amount${amount === defaultAmount ? " active" : ""}">${formatYuan(amount)}</span>`).join("")}<span class="admin-recharge-amount custom">其它金额</span>`;
  }
  setText("#adminRechargePayable", formatYuan(defaultAmount, true));
}

function syncAdminRechargeFormPreview({ rebuildDefault = false } = {}) {
  const current = adminRechargeFormState();
  if (!current) return;
  const { form, amounts } = current;
  let defaultAmount = current.defaultAmount;
  if (rebuildDefault) {
    const previous = Number(form.elements.defaultAmount.value);
    defaultAmount = amounts.includes(previous) ? previous : (amounts.includes(100) ? 100 : amounts[0]);
    form.elements.defaultAmount.innerHTML = amounts.map((amount) => `<option value="${amount}">${formatYuan(amount)}</option>`).join("");
    form.elements.defaultAmount.value = String(defaultAmount);
  }
  renderAdminRechargePreview(amounts, defaultAmount);
}

function renderAdminRechargeSettings() {
  const form = $("#rechargeSettingsForm");
  if (!form || !state.admin?.settings) return;
  const settings = state.admin.settings;
  const amounts = normalizedRechargeAmounts(settings);
  const configuredDefault = Number(settings.rechargeDefaultAmount);
  const defaultAmount = amounts.includes(configuredDefault) ? configuredDefault : (amounts.includes(100) ? 100 : amounts[0]);
  form.elements.amounts.value = amounts.join(", ");
  form.elements.defaultAmount.innerHTML = amounts.map((amount) => `<option value="${amount}">${formatYuan(amount)}</option>`).join("");
  form.elements.defaultAmount.value = String(defaultAmount);
  form.elements.rechargeNotice.value = settings.rechargeNotice || "";
  const payment = settings.payment || {};
  setText("#adminAlipayStatus", payment.alipay?.enabled ? "已启用" : "未启用");
  setText("#adminWechatStatus", payment.wechat?.enabled ? "已启用" : "未启用");
  $("#adminAlipayStatus")?.classList.toggle("enabled", Boolean(payment.alipay?.enabled));
  $("#adminWechatStatus")?.classList.toggle("enabled", Boolean(payment.wechat?.enabled));
  renderAdminRechargePreview(amounts, defaultAmount);
}

function renderCustomerRechargeOptions(settings = {}) {
  const grid = $("#rcAmountGrid");
  if (!grid) return;
  const amounts = normalizedRechargeAmounts(settings);
  const configuredDefault = Number(settings.rechargeDefaultAmount);
  const defaultAmount = amounts.includes(configuredDefault) ? configuredDefault : (amounts.includes(100) ? 100 : amounts[0]);
  grid.innerHTML = `${amounts.map((amount) => `<button type="button" class="rc-amount-btn${amount === defaultAmount ? " is-active" : ""}" data-amount="${amount}">${formatYuan(amount)}</button>`).join("")}<button type="button" class="rc-amount-btn rc-amount-custom" data-amount="custom" aria-label="其它金额"><span class="rc-custom-label">其它金额</span></button>`;
  const amountInput = $("#rcAmountInput");
  if (amountInput) amountInput.value = String(defaultAmount);
  $("#rcCustomWrap")?.classList.add("hidden");
  if ($("#rcCustomAmount")) $("#rcCustomAmount").value = "";
  setText("#rcPayable", formatYuan(defaultAmount, true));
}

function orderAction(order) {
  const orderId = escapeHtml(order.id);
  const del = `<button class="mini delete-order" data-id="${orderId}">删除</button>`;
  if (order.status !== "pending") return del;
  return `<button class="mini approve-order" data-id="${orderId}">审核通过</button> ${del}`;
}

function renderOrders() {
  $("#ordersTable").innerHTML = state.admin.orders
    .map(
      (order) => {
        const businessType = orderBusinessType(order);
        return `
        <tr>
          <td>${escapeHtml(order.id)}<br><span class="muted">${time(order.createdAt)}</span></td>
          <td>${escapeHtml(order.userEmail)}</td>
          <td><span class="order-type-badge ${businessType.className}">${businessType.label}</span></td>
          <td>${escapeHtml(orderDisplayName(order))}</td>
          <td>¥${money(order.amount)}</td>
          <td>${Number(order.credits || 0) > 0 ? cny(order.credits) : "-"}</td>
          <td><span class="pill">${escapeHtml(({ pending: "待支付", paid: "已支付", closed: "已关闭" }[order.status] || order.status))}</span></td>
          <td>${orderAction(order)}</td>
        </tr>
      `;
      },
    )
    .join("");

  $$(".approve-order").forEach((button) => {
    button.addEventListener("click", async () => {
      await request(`/api/orders/${button.dataset.id}/approve`, { method: "POST" });
      await loadAdmin();
      toast("订单已审核并入账");
    });
  });

  $$(".delete-order").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!confirm("确认从订单列表移除这笔订单？已入账订单会保留财务底账，不影响统计。")) return;
      try {
        const result = await request(`/api/admin/orders/${encodeURIComponent(button.dataset.id)}`, { method: "DELETE" });
        await loadAdmin();
        toast(result.mode === "archive" ? "订单已移除，财务底账已保留" : "订单已删除");
      } catch (err) {
        toast(err.message || "删除失败");
      }
    });
  });
}

function invoiceStatusLabel(status) {
  const labels = {
    pending: "待审批",
    approved: "已通过",
    issued: "已开票",
    rejected: "已驳回",
  };
  return labels[status] || status || "-";
}

function invoiceAction(invoice) {
  const invoiceId = escapeHtml(invoice.id);
  if (invoice.status === "pending") {
    return `
      <button class="mini approve-invoice" data-id="${invoiceId}">通过审批</button>
      <button class="mini reject-invoice" data-id="${invoiceId}">驳回</button>
    `;
  }
  if (invoice.status === "approved") {
    return `
      <button class="mini issue-invoice" data-id="${invoiceId}">开票完成</button>
      <button class="mini reject-invoice" data-id="${invoiceId}">驳回</button>
    `;
  }
  const invoiceUrl = safeExternalUrl(invoice.invoiceUrl);
  return invoiceUrl ? `<a class="mini" href="${escapeHtml(invoiceUrl)}" target="_blank" rel="noopener noreferrer">查看发票</a>` : "-";
}

function renderInvoices() {
  const table = $("#invoicesTable");
  if (!table) return;
  table.innerHTML = (state.admin.invoices || [])
    .map((invoice) => {
      const orderCell = invoice.consolidated
        ? `${escapeHtml((invoice.orderNames || []).join("、") || "含多单")} <span class="muted">(含 ${(invoice.orderIds || []).length} 单)</span>`
        : escapeHtml(invoice.orderNames?.[0] || invoice.orderName || invoice.orderId);
      const selectable = invoice.status === "pending";
      return `
        <tr>
          <td>${selectable ? `<input type="checkbox" class="inv-select" value="${escapeHtml(invoice.id)}" />` : ""}</td>
          <td>${escapeHtml(invoice.id)}<br><span class="muted">${time(invoice.createdAt)}</span></td>
          <td>${escapeHtml(invoice.userEmail)}</td>
          <td>${orderCell}</td>
          <td>${escapeHtml(invoice.title)}<br><span class="muted">${escapeHtml(invoice.taxNo || "无税号")}${invoice.kind === "personal" ? " · 个人" : ""}</span></td>
          <td>¥${money(invoice.amount)}</td>
          <td>${escapeHtml(invoice.email)}</td>
          <td><span class="pill">${escapeHtml(invoiceStatusLabel(invoice.status))}</span>${invoice.approvedAt ? `<br><span class="muted">审批 ${time(invoice.approvedAt)}</span>` : ""}</td>
          <td>${invoiceAction(invoice)}</td>
        </tr>
      `;
    })
    .join("");

  $$(".approve-invoice").forEach((button) => {
    button.addEventListener("click", async () => {
      const adminNote = prompt("请输入审批备注，可留空") || "";
      await request(`/api/invoices/${button.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "approved", adminNote }),
      });
      await loadAdmin();
      toast("发票申请已通过审批");
    });
  });

  $$(".issue-invoice").forEach((button) => {
    button.addEventListener("click", async () => {
      const invoiceNo = prompt("请输入发票号码，可留空");
      if (invoiceNo === null) return;
      const invoiceUrl = prompt("请输入电子发票链接，可留空") || "";
      await request(`/api/invoices/${button.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "issued", invoiceNo, invoiceUrl }),
      });
      await loadAdmin();
      toast("发票已标记为已开票");
    });
  });

  $$(".reject-invoice").forEach((button) => {
    button.addEventListener("click", async () => {
      const adminNote = prompt("请输入驳回原因");
      if (adminNote === null) return;
      await request(`/api/invoices/${button.dataset.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "rejected", adminNote }),
      });
      await loadAdmin();
      toast("发票申请已驳回");
    });
  });
}

function renderUsage() {
  const query = String($("#adminUsageUserSearch")?.value || "").trim().toLowerCase();
  // Search fees are visible through their attributed conversation model in
  // API Key/model aggregates; do not render the technical ledger row again.
  const availableRows = state.admin.usage.filter((item) => item.source !== "qiniu-tool");
  const modelFilter = $("#adminUsageModelFilter");
  const selectedModel = String(modelFilter?.value || "");
  if (modelFilter) {
    const models = [...new Set(availableRows.map((item) => String(item.model || "").trim()).filter(Boolean))]
      .sort((a, b) => shortModelName(a).localeCompare(shortModelName(b), "zh-CN"));
    modelFilter.innerHTML = `<option value="">全部模型</option>${models
      .map((model) => `<option value="${escapeHtml(model)}">${escapeHtml(shortModelName(model))}</option>`)
      .join("")}`;
    if (models.includes(selectedModel)) modelFilter.value = selectedModel;
  }
  const activeModel = String(modelFilter?.value || "");
  const rows = availableRows
    .filter((item) => !query || String(item.userEmail || "").toLowerCase().includes(query))
    .filter((item) => !activeModel || String(item.model || "") === activeModel);
  const resultCount = $("#adminUsageResultCount");
  if (resultCount) resultCount.textContent = query || activeModel ? `找到 ${rows.length} 条` : `共 ${rows.length} 条`;
  $("#usageTable").innerHTML = rows.length
    ? rows
      .map(
        (item) => `
        <tr>
          <td>${escapeHtml(item.userEmail)}</td>
          <td>${escapeHtml(shortModelName(item.model))}</td>
          <td>${credits(item.promptTokens)}</td>
          <td>${credits(item.completionTokens)}</td>
          <td>${cny(item.cost)}</td>
          <td>${time(item.createdAt)}</td>
        </tr>
      `,
      )
      .join("")
    : `<tr><td colspan="6" class="admin-usage-empty">${query ? "未找到该用户的用量记录" : "暂无用量记录"}</td></tr>`;
}

function renderAudit() {
  $("#auditList").innerHTML = state.admin.auditLogs
    .slice(0, 8)
    .map(
      (item) => `
        <div class="list-item">
          <div><strong>${escapeHtml(item.message)}</strong><br><span class="muted">${escapeHtml(item.type)}</span></div>
          <span class="muted">${time(item.createdAt)}</span>
        </div>
      `,
    )
    .join("");
}

function renderSettings() {
  const form = $("#settingsForm");
  for (const [key, value] of Object.entries(state.admin.settings)) {
    const el = form.elements[key];
    if (!el) continue;
    if (el.type === "checkbox") el.checked = value === true || value === "true";
    else el.value = Array.isArray(value) ? value.join("\n") : value;
  }
}

function renderCustomer() {
  const data = state.customer;
  const user = data.user;
  data.quotaSummary ||= customerQuotaSummary(user, data.usage || []);
  state.mediaModels = Array.isArray(data.mediaModels) ? data.mediaModels : state.mediaModels;
  state.mediaEnabled = Boolean(data.mediaEnabled);
  const connectedModels = [...new Set([
    ...state.mediaModels
      .filter((item) => item?.kind === "video" && item.channelEnabled !== false)
      .map((item) => item.id)
      .filter(Boolean),
    // 与模型广场 / API Key 可选列表对齐，避免工作台与渠道状态漏掉 Seedance
    ...(Array.isArray(data.availableModels) ? data.availableModels : []),
    ...(Array.isArray(data.apiKeyModels) ? data.apiKeyModels : []),
  ].filter((id) => String(id || "").toLowerCase().includes("seedance")))];

  $("#cBrandName").textContent = data.settings.appName;
  $("#cWelcome").textContent = `${user.name}，欢迎回来`;
  $("#cBalance").textContent = cny(user.balance);
  renderCustomerRechargeOptions(data.settings);
  if ($("#cRechargeBalance")) $("#cRechargeBalance").textContent = cny(user.balance);
  if ($("#cRechargeNotice")) $("#cRechargeNotice").textContent = String(data.settings.rechargeNotice || "").replace(/额度/g, "余额") + " 推荐新客户完成注册与首次充值后联系客服登记，推荐人与新用户双方各赠送约 ¥7.30 余额。";
  $("#cMetricKeys").textContent = (user.apiKeys || []).length;
  $("#cMetricModels").textContent = connectedModels.length;
  $("#cMetricOrders").textContent = (data.orders || []).length;
  $("#cMetricUsage").textContent = cny(data.quotaSummary.used);
  if ($("#usageWalletBalance")) $("#usageWalletBalance").textContent = cny(user.balance);
  if ($("#usagePackageTotal")) $("#usagePackageTotal").textContent = cny(data.quotaSummary.total);
  if ($("#usagePackageUsed")) $("#usagePackageUsed").textContent = cny(data.quotaSummary.used);
  if ($("#usagePackageRemain")) $("#usagePackageRemain").textContent = cny(data.quotaSummary.remaining);
  // 累计充值：仅统计已支付的余额充值订单金额（订单金额本身为 ¥）
  const rechargedYuan = (data.orders || []).reduce((sum, order) => {
    const isRecharge = order?.type === "wallet_recharge" || order?.type === "manual_wallet_recharge";
    const paid = order?.status === "paid";
    return sum + (isRecharge && paid ? Number(order.amount || 0) : 0);
  }, 0);
  if ($("#rcTotalRecharged")) {
    $("#rcTotalRecharged").textContent = `¥${Number(rechargedYuan || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  $("#profileName").textContent = user.name;
  $("#profileEmail").textContent = user.email;
  $("#profileBaseUrl").textContent = data.settings.publicBaseUrl;
  renderVendorGrid(connectedModels);
  renderChannelCards(connectedModels);

  // Phase B: 指标数字滚动 + 滚动揭示
  ybPulse("#cMetricKeys, #cMetricModels, #cMetricOrders, #cMetricUsage");
  ybInitReveal("#customerApp [data-reveal], #customerApp .metrics article, #customerApp .panel, #customerApp .vendor-section");

  // 工作台粒子背景(合并落地页华丽视觉)
  const homeFx = $("#homeFx");
  if (homeFx && !homeFx.dataset.init) { homeFx.dataset.init = "1"; ybInitHeroFx(homeFx); }

  $("#cKeysTable").innerHTML = (user.apiKeys || [])
    .map(
      (key) => `
        <tr>
          <td>${escapeHtml(key.name)}</td>
          <td>${escapeHtml(key.prefix)}****</td>
          <td><span class="pill">${escapeHtml(key.status)}</span></td>
          <td>${escapeHtml((key.modelLimits || []).length ? key.modelLimits.join(", ") : "全部模型")}</td>
          <td>${time(key.createdAt)}</td>
          <td><button class="mini delete-key" data-id="${escapeHtml(key.id)}">删除</button></td>
        </tr>
      `,
    )
    .join("");

  $$(".delete-key").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!confirm("确定删除这个 API Key 吗？删除后无法继续使用。")) return;
      await request(`/api/customer/api-keys/${button.dataset.id}`, { method: "DELETE" });
      await loadCustomer();
      toast("API Key 已删除");
    });
  });

  fillApiKeyModelOptions(collectApiKeyModelOptions(data));
  updateSelectedModelCount();

  // 聊天厂商 + 模型选择下拉
  state.chatModels = (data.availableModels || []).filter((m) => !isRetiredCustomerChatModel(m));
  fillMediaModelSelects();
  wireChatMediaUi();
  renderVendorList();
  loadConversations();
  renderConversationList();
  switchChatWorkspace(state.chatWorkspace);
  const activeConv = findConversation(state.activeConversationId);
  state.chatMessages = activeConv ? activeConv.messages.map((m) => ({ ...m })) : [];
  // 页面加载恢复:根据会话绑定的智能体恢复 banner
  syncAgentStateForConversation(activeConv);
  selectChatTaskMode(activeConv?.taskMode || "general", { persist: false });
  if (activeConv?.model) {
    state.selectedModel = activeConv.model;
    state.selectedVendor = modelVendor(activeConv.model);
    // 同步厂商按钮显示
    const vName = $("#chatVendorName");
    if (vName) vName.textContent = state.selectedVendor;
    const vIcon = $("#chatVendorIcon");
    if (vIcon) vIcon.innerHTML = `<img src="${vendorIcons[state.selectedVendor] || vendorIcons.Other}" alt="" />`;
    $$("#chatVendorList .vendor-card-item").forEach((opt) =>
      opt.classList.toggle("active", opt.dataset.vendor === state.selectedVendor),
    );
    const nameEl = $("#chatModelName");
    if (nameEl) nameEl.textContent = chatModelDisplayName(activeConv.model);
  }
  renderChat();

  // 套餐已下线：用户侧不再渲染套餐卡片。
  $("#cPlanCards").innerHTML = []
    .map(
      (plan, index) => {
        const meta = customerPlanPresentation(plan, index);
        const planName = escapeHtml(plan.name || "额度套餐");
        const description = escapeHtml(plan.description || meta.scenario);
        const agreementId = `plan-agreement-${index}`;
        const purchaseEligible = plan.purchaseEligible !== false;
        return `
        <article class="plan-card customer-plan-card${purchaseEligible ? "" : " plan-unavailable"}" data-plan-tier="${meta.tier}">
          <span class="plan-promo-badge">${meta.badge}</span>
          <header class="customer-plan-head">
            <h4>${planName}</h4>
            <p>${description}</p>
          </header>
          <div class="customer-plan-price">
            <span class="plan-original-price plan-price-caption">报价单套餐价</span>
            <div class="plan-current-price">
              <span class="plan-currency">¥</span>
              <strong>${money(plan.price)}</strong>
              <span class="plan-term">/ 套餐</span>
            </div>
          </div>
          <p class="plan-purchase-note"><span aria-hidden="true">i</span> 使用账户余额一次性购买，额度即时到账</p>
          <button class="buy-plan" data-id="${escapeHtml(plan.id)}" disabled>${purchaseEligible ? "立即购买" : "该账号已购买过体验单"}</button>
          <label class="plan-agreement" for="${agreementId}">
            <input id="${agreementId}" type="checkbox" ${purchaseEligible ? "" : "disabled"} />
            <span>我已阅读并同意<a href="/package-purchase-guide.html" target="_blank" rel="noopener noreferrer">《套餐购买说明》</a>与<a href="/balance-payment-rules.html" target="_blank" rel="noopener noreferrer">《余额支付规则》</a></span>
          </label>
          <div class="plan-feature-divider"></div>
          <ul class="plan-feature-list">
            <li><span aria-hidden="true">✓</span><p><strong>${cny(plan.credits)}</strong> 套餐总额度</p></li>
            <li><span aria-hidden="true">✓</span><p>${meta.feature}</p></li>
            <li><span aria-hidden="true">✓</span><p>兼容 OpenAI API 调用格式</p></li>
            <li><span aria-hidden="true">✓</span><p>用量记录与余额实时可查</p></li>
          </ul>
        </article>
      `;
      },
    )
    .join("");

  $$("#cPlanCards .plan-agreement input").forEach((input) => {
    input.addEventListener("change", () => {
      const button = input.closest(".customer-plan-card")?.querySelector(".buy-plan");
      if (button && !input.disabled) button.disabled = !input.checked;
    });
  });

  $$(".buy-plan").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        const requestId = button.dataset.purchaseRequestId
          || makeClientRequestId("purchase");
        button.dataset.purchaseRequestId = requestId;
        await request("/api/customer/purchases", {
          method: "POST",
          body: JSON.stringify({ planId: button.dataset.id, requestId }),
        });
        delete button.dataset.purchaseRequestId;
        await loadCustomer();
        toast("购买成功");
      } catch (err) {
        toast(err.message || "购买失败，请先充值余额");
      }
    });
  });

  const statusZh = (s) => ({ pending: "待支付", paid: "已支付", closed: "已关闭" }[s] || s);
  $("#cOrdersTable").innerHTML = data.orders
    .map((order) => {
      const payUrl = safeExternalUrl(order.payUrl);
      const businessType = orderBusinessType(order);
      const acts = order.status === "pending"
        ? `${payUrl ? `<button class="mini repay" data-url="${escapeHtml(payUrl)}">去支付</button>` : ""}<button class="mini del-order" data-id="${escapeHtml(order.id)}">删除</button>`
        : "";
      return `
        <tr>
          <td><span class="order-type-badge ${businessType.className}">${businessType.label}</span></td>
          <td>¥${money(order.amount)}</td>
          <td><span class="pill">${escapeHtml(statusZh(order.status))}</span> ${acts}</td>
          <td>${time(order.createdAt)}</td>
        </tr>
      `;
    })
    .join("");

  $$(".repay").forEach((button) => {
    button.addEventListener("click", () => window.open(button.dataset.url, "_blank", "noopener,noreferrer"));
  });

  $$(".del-order").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!confirm("确认删除这笔未支付订单?")) return;
      try {
        await request(`/api/customer/orders/${encodeURIComponent(button.dataset.id)}`, { method: "DELETE" });
        await loadCustomer();
        toast("订单已删除");
      } catch (err) {
        toast(err.message || "删除失败");
      }
    });
  });

  const invoices = data.invoices || [];
  // 占用判断:用 orderIds[](兼容老 orderId);rejected 不算占用(可重新申请)
  const invoicedOrderIds = new Set();
  for (const inv of invoices) {
    if (inv.status === "rejected") continue;
    const ids = Array.isArray(inv.orderIds) && inv.orderIds.length ? inv.orderIds : inv.orderId ? [inv.orderId] : [];
    ids.forEach((oid) => invoicedOrderIds.add(oid));
  }
  const invoiceableOrders = (data.orders || []).filter(
    (order) => order.type === "plan_purchase"
      && order.status === "paid"
      && Number(order.amount || 0) > 0
      && !invoicedOrderIds.has(order.id),
  );
  const orderListEl = $("#invoiceOrderList");
  if (orderListEl) {
    orderListEl.innerHTML = invoiceableOrders.length
      ? `<table class="inv-order-table"><thead><tr><th class="inv-chk"></th><th>订单</th><th class="inv-order-number-head">订单号</th><th>金额</th><th>付款时间</th></tr></thead><tbody>` +
        invoiceableOrders
          .map((order) => {
            const label = orderDisplayName(order);
            return `<tr>
              <td class="inv-chk"><input type="checkbox" name="orderIds" value="${escapeHtml(order.id)}" /></td>
              <td>${escapeHtml(label)}</td>
              <td class="inv-order-id">${escapeHtml(order.id)}</td>
              <td class="inv-amt">¥${money(order.amount)}</td>
              <td class="muted">${time(order.paidAt || order.createdAt)}</td>
            </tr>`;
          })
          .join("") +
        `</tbody></table>`
      : `<div class="muted inv-order-empty">暂无可申请发票的已付款消费订单</div>`;
  }
  const invoiceEmail = $("#invoiceForm input[name='email']");
  if (invoiceEmail && !invoiceEmail.value) invoiceEmail.value = user.email;

  $("#cInvoicesTable").innerHTML = invoices
    .map((invoice) => {
      const orderCell = invoice.consolidated
        ? `${escapeHtml((invoice.orderNames || []).join("、") || "含多单")} <span class="muted">(含 ${(invoice.orderIds || []).length} 单)</span>`
        : escapeHtml(invoice.orderNames?.[0] || invoice.orderName || invoice.orderId);
      const invoiceUrl = safeExternalUrl(invoice.invoiceUrl);
      return `
        <tr>
          <td>${orderCell}</td>
          <td>${escapeHtml(invoice.title)}</td>
          <td>¥${money(invoice.amount)}</td>
          <td><span class="pill">${escapeHtml(invoiceStatusLabel(invoice.status))}</span>${invoice.adminNote ? `<br><span class="muted">${escapeHtml(invoice.adminNote)}</span>` : ""}</td>
          <td>${invoiceUrl ? `<a href="${escapeHtml(invoiceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(invoice.invoiceNo || "查看发票")}</a>` : escapeHtml(invoice.invoiceNo || "-")}</td>
          <td>${time(invoice.createdAt)}</td>
        </tr>
      `;
    })
    .join("");

  renderCustomerUsageDashboard(data.usage, data.quotaSummary);
  renderCustomerUsageRecords(data.usage);

  syncSupportUnreadBadge();
  refreshSupportKnowledge();
}

// 简化模型展示名：去掉厂商前缀、日期后缀、冗余版本号
// 例：deepseek/deepseek-v4-flash-202605 -> deepseek-v4-flash
//     qwen/qwen-max-2024-01-25 -> qwen-max
function shortModelName(model) {
  if (!model) return "";
  let name = String(model);
  // 去掉路径前缀 deepseek/  moonshot/  等
  name = name.split("/").pop();
  // 去掉末尾日期 -202605 / -2024-01-25 / -20260520
  name = name.replace(/[-_](?:\d{6}|\d{8}|\d{4}-\d{2}-\d{2})$/i, "");
  name = name.replace(/[-_]\d{4}-\d{2}-\d{2}-\d+$/i, "");
  // 去掉末尾冗余片段：latest / preview / preview2 等可保留，但 -onnn / :v1 等清理
  name = name.replace(/:v?\d+$/i, "");
  // 智谱 GLM 系列统一小写展示：上游有的返回 GLM-5.2、有的返回 glm-4-flash，
  // 大小写不一致；统一为小写避免视觉混乱。仅影响展示，data-model 仍用原始模型名。
  if (/glm|chatglm|zhipu/i.test(name)) {
    name = name.toLowerCase();
  }
  return name;
}

// GLM-5.2 routes retired; Seedance remains for video.
// name, but the route is part of the model identity so billing and failover
// remain predictable.
const CHAT_MODEL_ROUTE_META = Object.freeze({
  // GLM-5.x 已下线，不再作为客户侧对话路由展示。
  "totas/doubao-seedance-2.0-adv": {
    label: "Seedance 2.0 画质增强版",
    hint: "视频生成",
  },
  "totas/doubao-seedance-2.5-adv": {
    label: "Seedance 2.5 画质增强版",
    hint: "视频生成",
  },
  "doubao-seedance-2.0-adv": {
    label: "Seedance 2.0 画质增强版",
    hint: "视频生成",
  },
  "doubao-seedance-2.5-adv": {
    label: "Seedance 2.5 画质增强版",
    hint: "视频生成",
  },
  "doubao-seedance-2-0-260128": {
    label: "Seedance 2.0",
    hint: "视频生成",
  },
  "doubao-seedance-2-0-fast-260128": {
    label: "Seedance 2.0 Fast",
    hint: "视频生成",
  },
  "doubao-seedance-2-0-mini-260615": {
    label: "Seedance 2.0 Mini",
    hint: "视频生成",
  },
  "doubao-seedance-2-5-260628": {
    label: "Seedance 2.5",
    hint: "视频生成",
  },
});

// 模型广场已发布目录：GLM 已下线，仅保留 Seedance 视频对外展示。
const MODEL_SQUARE_PUBLISHED_MODELS = new Set([
  "totas/doubao-seedance-2.0-adv",
  "totas/doubao-seedance-2.5-adv",
  "doubao-seedance-2.0-adv",
  "doubao-seedance-2.5-adv",
  "doubao-seedance-2-0-260128",
  "doubao-seedance-2-5-260628",
]);

function isRetiredCustomerChatModel(model) {
  const name = String(model || "").trim().toLowerCase();
  if (!name) return false;
  if (name === "glm-5.2" || name === "glm-5.1" || name === "glm-5") return true;
  if (name.startsWith("z-ai/glm-5")) return true;
  if (name.startsWith("qiniu/glm-5")) return true;
  if (name.includes("glm-5.2") || name.includes("glm-5.1")) return true;
  return false;
}

function chatModelMeta(model) {
  return CHAT_MODEL_ROUTE_META[String(model || "")] || null;
}

function chatModelDisplayName(model) {
  return chatModelMeta(model)?.label || shortModelName(model);
}

function modelSquareKey(model) {
  const raw = String(model || "");
  if (isRetiredCustomerChatModel(raw)) return "";
  return shortModelName(raw);
}

// 批量简化模型列表用于展示（去重保序）
function shortModelList(models = []) {
  const seen = new Set();
  const result = [];
  for (const m of models) {
    const s = shortModelName(m);
    if (s && !seen.has(s)) {
      seen.add(s);
      result.push(s);
    }
  }
  return result;
}

// 标题化展示：deepseek-v4-flash -> DeepSeek V4 Flash
function prettyModelName(model) {
  const short = shortModelName(model);
  if (!short) return "";
  return short
    .split(/[-_\s]+/)
    .map((part) => {
      // 厂商名规范写法
      const lower = part.toLowerCase();
      const brandMap = {
        deepseek: "DeepSeek",
        qwen: "Qwen",
        通义: "通义",
        kimi: "Kimi",
        moonshot: "Moonshot",
        glm: "GLM",
        chatglm: "ChatGLM",
        zhipu: "Zhipu",
        minimax: "MiniMax",
        abab: "ABAB",
        doubao: "Doubao",
        豆包: "豆包",
        llama: "Llama",
        gpt: "GPT",
        openai: "OpenAI",
        claude: "Claude",
        gemini: "Gemini",
        gpt4: "GPT-4",
        gpt3: "GPT-3",
      };
      if (brandMap[lower]) return brandMap[lower];
      // 纯数字+字母组合保留（如 v4, flash 保留原样但首字母大写）
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function modelVendor(model) {
  const name = String(model || "").toLowerCase();
  if (name.includes("seedance")) return "Seedance";
  if (name.includes("kling")) return "Kling";
  if (name.includes("gpt") || name.includes("openai") || name.includes("o1") || name.includes("o3")) return "OpenAI";
  if (name.includes("claude")) return "Claude";
  if (name.includes("gemini")) return "Gemini";
  if (name.includes("qwen") || name.includes("通义")) return "Qwen";
  if (name.includes("deepseek")) return "DeepSeek";
  if (name.includes("kimi") || name.includes("moonshot")) return "Kimi";
  if (name.includes("glm") || name.includes("chatglm") || name.includes("zhipu")) return "GLM";
  if (name.includes("minimax") || name.includes("abab")) return "MiniMax";
  if (name.includes("doubao") || name.includes("豆包")) return "Doubao";
  if (name.includes("llama")) return "Llama";
  return "Other";
}

function vendorIconForModel(model) {
  return vendorIcons[modelVendor(model)] || vendorIcons.Other;
}

// 生成带 onerror 兜底的厂商头像 HTML，避免图标加载失败时出现空白
function vendorAvatarHtml(model, altText) {
  const icon = vendorIconForModel(model);
  const alt = escapeHtml(altText || modelVendor(model) || "AI");
  return `<span class="avatar"><img src="${icon}" alt="${alt}" onerror="this.onerror=null;this.src='/assets/vendor-other.svg';" /></span>`;
}

function vendorSummary(models) {
  return models.reduce((acc, model) => {
    const vendor = modelVendor(model);
    if (!acc[vendor]) acc[vendor] = [];
    acc[vendor].push(model);
    return acc;
  }, {});
}

const MODEL_SQUARE_PREFERRED = ["GLM", "Seedance", "DeepSeek", "Qwen", "Kimi", "MiniMax", "Doubao", "OpenAI", "Claude", "Gemini", "Llama", "Other"];

async function loadModelSquare() {
  if (!state._msWired) {
    state._msWired = true;
    const search = $("#modelSquareSearch");
    if (search) search.addEventListener("input", renderModelSquare);
  }
  const grid = $("#modelSquareGrid");
  if (state.modelPricing.length) { renderModelSquare(); return; }
  if (grid) grid.innerHTML = `<div class="ms-loading">加载中…</div>`;
  try {
    const res = await fetch("/api/public/models/pricing");
    const data = await res.json();
    state.modelPricing = (data.models || []).filter((m) => m && m.model_name);
    state.pricingBaseCny = Number(data.pricingBaseCny) || 14;
    renderModelSquare();
  } catch (e) {
    if (grid) grid.innerHTML = `<div class="ms-loading">加载失败,请刷新重试</div>`;
  }
}

function mediaOptionHtml(models, kind) {
  return models.filter((item) => item.kind === kind)
    .map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}${item.channelEnabled === false ? "（通道未配置）" : ""}</option>`).join("");
}

function mediaModelById(modelId) {
  return (state.mediaModels || []).find((item) => item.id === String(modelId || "")) || null;
}

function replaceMediaSelectOptions(select, options = []) {
  if (!select) return;
  const previous = select.value;
  select.innerHTML = options.map((item) => {
    const value = typeof item === "string" ? item : item.value;
    const label = typeof item === "string" ? item : (item.label || item.value);
    return `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
  }).join("");
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function mediaModelAvailabilityMessage(model) {
  if (!model) return "暂无可用媒体模型";
  if (model.channelEnabled === false) return model.unavailableMessage || `${model.channelLabel || "媒体"}通道暂未配置，请联系管理员`;
  if (model.billingConfigured === false) return "媒体价格尚未配置，暂不能提交任务";
  return "";
}

function setMediaSubmitAvailability(kind, model, { statusId, submitId } = {}) {
  const message = mediaModelAvailabilityMessage(model);
  const submit = submitId ? $(`#${submitId}`) : $(`#media${kind === "image" ? "Image" : "Video"}Submit`);
  if (submit) submit.disabled = Boolean(message);
  setMediaStatus(kind, message, message ? "error" : "", { statusId });
}

function updateMediaHubHero(kind, model = null) {
  const video = kind === "video" && model;
  setText("#mediaHubEyebrow", video ? `${model.brand || "Seedance"} · 视频生成` : "视频生成");
  setText("#mediaHubDescription", video
    ? model.description
    : "选择 Seedance 模型生成视频，按实际用量以人民币结算，任务状态会自动刷新。");
  setText("#mediaHubBadge", video ? (model.providerLabel || model.brand || model.label) : "Seedance");
}

const VIDEO_MEDIA_UI = Object.freeze([
  {
    model: "#mediaVideoModel", resolution: "#mediaVideoResolution", ratio: "#mediaVideoRatio", duration: "#mediaVideoDuration",
    audio: "#mediaVideoAudio", title: "#mediaVideoTitle", description: "#mediaVideoDescription",
    brand: "#mediaVideoBrand", capabilities: "#mediaVideoCapabilities", priceHint: "#mediaVideoPriceHint",
    referenceHint: "#mediaVideoReferenceHint", referenceField: "#mediaVideoAssets",
    prompt: "#mediaVideoPrompt", promptEditor: "#mediaVideoPromptEditor", promptInsert: "#mediaVideoPromptInsert", promptLabel: "#mediaVideoPromptLabel", promptHint: "#mediaVideoPromptHint",
    officialExtras: "#mediaVideoOfficialExtras", watermark: "#mediaVideoWatermark",
    returnLastFrame: "#mediaVideoReturnLastFrame", draft: "#mediaVideoDraft",
    outputFormat: "#mediaVideoOutputFormat", omniType: "#mediaVideoOmniType",
    tools: "#mediaVideoTools", draftTaskId: "#mediaVideoDraftTaskId", seed: "#mediaVideoSeed",
    cameraFixed: "#mediaVideoCameraFixed", mixHint: "#mediaVideoMixHint",
    assetsWrap: "#mediaVideoAssets", imageList: "#mediaVideoImageList", videoList: "#mediaVideoVideoList",
    audioList: "#mediaVideoAudioList", addImage: "#mediaVideoAddImage", addVideo: "#mediaVideoAddVideo",
    addAudio: "#mediaVideoAddAudio", imageLimit: "#mediaVideoImageLimit", videoLimit: "#mediaVideoVideoLimit",
    audioLimit: "#mediaVideoAudioLimit",
    statusId: "mediaVideoStatus", submitId: "mediaVideoSubmit", resultId: "mediaVideoResult", main: true,
  },
  {
    model: "#chatVideoModel", resolution: "#chatVideoResolution", ratio: "#chatVideoRatio", duration: "#chatVideoDuration",
    audio: "#chatVideoAudio", title: "#chatVideoDialogTitle", description: "#chatVideoDescription",
    brand: "#chatVideoKicker", capabilities: "#chatVideoCapabilities", priceHint: "#chatVideoPriceHint",
    referenceHint: "#chatVideoReferenceHint", referenceField: "#chatVideoAssets",
    prompt: "#chatVideoPrompt", promptEditor: "#chatVideoPromptEditor", promptInsert: "#chatVideoPromptInsert", promptLabel: "#chatVideoPromptLabel", promptHint: "#chatVideoPromptHint",
    officialExtras: "#chatVideoOfficialExtras", watermark: "#chatVideoWatermark",
    returnLastFrame: "#chatVideoReturnLastFrame", draft: "#chatVideoDraft",
    outputFormat: "#chatVideoOutputFormat", omniType: "#chatVideoOmniType",
    tools: "#chatVideoTools", draftTaskId: "#chatVideoDraftTaskId", seed: "#chatVideoSeed",
    cameraFixed: "#chatVideoCameraFixed", mixHint: "#chatVideoMixHint",
    assetsWrap: "#chatVideoAssets", imageList: "#chatVideoImageList", videoList: "#chatVideoVideoList",
    audioList: "#chatVideoAudioList", addImage: "#chatVideoAddImage", addVideo: "#chatVideoAddVideo",
    addAudio: "#chatVideoAddAudio", imageLimit: "#chatVideoImageLimit", videoLimit: "#chatVideoVideoLimit",
    audioLimit: "#chatVideoAudioLimit",
    statusId: "chatVideoStatus", submitId: "chatVideoSubmit", resultId: "chatVideoResult", main: false,
  },
]);

let mediaAssetSeq = 0;

function mediaAssetLimits(model) {
  const limits = model?.mediaLimits || {};
  const official = model?.provider === "official" || model?.supportsOfficialAssets;
  return {
    maxImages: Number(limits.maxImages) > 0 ? Number(limits.maxImages) : (official ? 9 : 11),
    maxVideos: Number(limits.maxVideos) > 0 ? Number(limits.maxVideos) : (official ? 3 : 11),
    maxAudios: Number(limits.maxAudios) > 0 ? Number(limits.maxAudios) : (official ? 3 : 11),
    clipMin: Number(limits.clipMin) > 0 ? Number(limits.clipMin) : 2,
    clipMax: Number(limits.clipMax) > 0 ? Number(limits.clipMax) : (model?.maxDuration || 15),
    audioOnly: Boolean(limits.audioOnly),
    optionalText: Boolean(limits.optionalText || model?.optionalPrompt),
    supportsAudioDataUri: Boolean(model?.supportsAudioDataUri || official),
  };
}

function nextMediaAssetId(prefix) {
  mediaAssetSeq += 1;
  return `${prefix}-${mediaAssetSeq}`;
}

function mediaRowHasValue(row, urlSelector, fileSelector) {
  if (String(row.querySelector(urlSelector)?.value || "").trim()) return true;
  const input = fileSelector ? row.querySelector(fileSelector) : null;
  return Boolean(input?.files && input.files[0]);
}


const PROMPT_REF_LABELS = Object.freeze({ image: "图片", video: "视频", audio: "音频" });

function mediaAssetKindFromRow(row) {
  if (row.classList.contains("media-image-row")) return "image";
  if (row.classList.contains("media-video-row")) return "video";
  if (row.classList.contains("media-audio-row")) return "audio";
  return "";
}

function mediaRowHasAnyValue(row, kind) {
  if (kind === "image") return mediaRowHasValue(row, ".media-image-url", ".media-image-file");
  if (kind === "audio") return mediaRowHasValue(row, ".media-audio-url", ".media-audio-file");
  return mediaRowHasValue(row, ".media-video-url");
}

function mediaAssetFileLabel(row, kind) {
  const fileInput = row.querySelector(kind === "image" ? ".media-image-file" : kind === "audio" ? ".media-audio-file" : null);
  const fileName = fileInput?.files?.[0]?.name;
  if (fileName) return fileName;
  const url = String(row.querySelector(kind === "image" ? ".media-image-url" : `.media-${kind}-url`)?.value || "").trim();
  if (!url) return "";
  try {
    if (/^asset:\/\//i.test(url)) return url.slice(8);
    const path = new URL(url).pathname.split("/").filter(Boolean).pop();
    return path ? decodeURIComponent(path) : url;
  } catch {
    return url.slice(0, 24);
  }
}

function listedPromptAssets(ui) {
  const assets = [];
  const counts = { image: 0, video: 0, audio: 0 };
  const lists = [
    [$(ui.imageList), "image"],
    [$(ui.videoList), "video"],
    [$(ui.audioList), "audio"],
  ];
  for (const [list, kind] of lists) {
    for (const row of [...(list?.querySelectorAll(`.media-${kind}-row`) || [])]) {
      if (!mediaRowHasAnyValue(row, kind)) continue;
      counts[kind] += 1;
      const role = kind === "image" ? (row.querySelector(".media-image-role")?.value || "reference_image") : "";
      const roleLabel = role === "first_frame" ? "首帧" : role === "last_frame" ? "尾帧" : "";
      const alias = String(row.querySelector(".media-asset-alias")?.value || "").trim();
      const token = `@${PROMPT_REF_LABELS[kind]}${counts[kind]}`;
      assets.push({
        uid: row.dataset.assetUid,
        kind,
        index: counts[kind],
        token,
        alias,
        role,
        fileLabel: mediaAssetFileLabel(row, kind),
        roleLabel,
        chipLabel: alias || roleLabel || token,
      });
    }
  }
  return assets;
}

function serializeMediaPrompt(ui) {
  const editor = $(ui.promptEditor);
  const assets = listedPromptAssets(ui);
  if (!editor) return String($(ui.prompt)?.value || "");
  const byUid = {};
  assets.forEach((asset) => { if (asset.uid) byUid[asset.uid] = asset; });
  let out = "";
  const walk = (node, isRoot) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue || "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.classList.contains("media-prompt-chip")) {
      const asset = byUid[node.dataset.assetUid];
      if (!asset) return;
      out += (node.dataset.withAlias === "1" && asset.alias) ? `${asset.alias}${asset.token}` : asset.token;
      return;
    }
    if (node.tagName === "BR") {
      out += "\n";
      return;
    }
    const block = ["DIV", "P", "LI"].includes(node.tagName);
    if (block && !isRoot && out && !out.endsWith("\n")) out += "\n";
    node.childNodes.forEach((child) => walk(child, false));
    if (block && !isRoot && !out.endsWith("\n")) out += "\n";
  };
  editor.childNodes.forEach((child) => walk(child, true));
  return out.replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function setPromptEditorEmptyState(editor) {
  if (!editor) return;
  const empty = !String(editor.textContent || "").trim() && !editor.querySelector(".media-prompt-chip");
  editor.classList.toggle("is-empty", empty);
}

function syncMediaPromptField(ui) {
  const text = serializeMediaPrompt(ui);
  const textarea = $(ui.prompt);
  if (textarea && textarea.value !== text) textarea.value = text;
  setPromptEditorEmptyState($(ui.promptEditor));
  return text;
}

function insertPromptChip(ui, asset) {
  const editor = $(ui.promptEditor);
  if (!editor || !asset) return;
  editor.focus();
  const chip = document.createElement("span");
  chip.className = "media-prompt-chip";
  chip.contentEditable = "false";
  chip.dataset.assetUid = asset.uid;
  chip.dataset.kind = asset.kind;
  if (asset.alias) chip.dataset.withAlias = "1";
  chip.textContent = asset.chipLabel;
  chip.title = asset.alias ? `${asset.alias} → ${asset.token}` : asset.token;
  const sel = window.getSelection();
  const canUseSelection = sel && sel.rangeCount && editor.contains(sel.anchorNode);
  if (canUseSelection) {
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const lead = document.createTextNode(" ");
    range.insertNode(lead);
    range.setStartAfter(lead);
    range.insertNode(chip);
    range.setStartAfter(chip);
    const tail = document.createTextNode("\u00a0");
    range.insertNode(tail);
    range.setStartAfter(tail);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  } else {
    if (editor.childNodes.length) editor.appendChild(document.createTextNode(" "));
    editor.appendChild(chip);
    editor.appendChild(document.createTextNode("\u00a0"));
  }
  setPromptEditorEmptyState(editor);
  syncMediaPromptField(ui);
}

function refreshPromptRefs(ui) {
  const editor = $(ui.promptEditor);
  const insert = $(ui.promptInsert);
  const assets = listedPromptAssets(ui);
  const byUid = {};
  assets.forEach((asset) => { if (asset.uid) byUid[asset.uid] = asset; });
  editor?.querySelectorAll(".media-prompt-chip").forEach((chip) => {
    const asset = byUid[chip.dataset.assetUid];
    if (!asset) {
      chip.classList.add("is-missing");
      chip.title = "该素材已移除，提交时不会下发此引用";
      return;
    }
    chip.classList.remove("is-missing");
    if (!asset.alias) chip.dataset.withAlias = "0";
    else if (chip.dataset.withAlias !== "1" && chip.dataset.withAlias !== "0") chip.dataset.withAlias = "1";
    chip.textContent = (chip.dataset.withAlias === "1" && asset.alias) ? asset.alias : (asset.alias || asset.roleLabel || asset.token);
    chip.title = asset.alias ? `${asset.alias} → ${asset.token}` : asset.token;
  });
  const draftFinal = Boolean(mediaModelById($(ui.model)?.value)?.supportsDraftFinal && String($(ui.draftTaskId)?.value || "").trim());
  if (insert) {
    insert.innerHTML = "";
    if (draftFinal || !assets.length) {
      insert.hidden = true;
    } else {
      insert.hidden = false;
      const label = document.createElement("span");
      label.className = "media-prompt-insert-label";
      label.textContent = "插入引用";
      insert.appendChild(label);
      assets.forEach((asset) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "media-prompt-insert-btn";
        const extra = [asset.roleLabel, asset.fileLabel].filter(Boolean).join(" · ");
        btn.textContent = extra ? `${asset.token} · ${asset.alias || extra}` : (asset.alias ? `${asset.alias} ${asset.token}` : asset.token);
        btn.title = `在提示词光标处插入 ${asset.alias ? asset.alias + asset.token : asset.token}`;
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          insertPromptChip(ui, asset);
        });
        insert.appendChild(btn);
      });
    }
  }
  syncMediaPromptField(ui);
}

function wirePromptEditor(ui) {
  const editor = $(ui.promptEditor);
  if (!editor || editor.dataset.promptWired === "1") return;
  editor.dataset.promptWired = "1";
  setPromptEditorEmptyState(editor);
  editor.addEventListener("input", () => {
    if (editor.textContent.length > 8000) return;
    syncMediaPromptField(ui);
    const form = editor.closest("form");
    if (form) form.dispatchEvent(new Event("input", { bubbles: true }));
  });
  editor.addEventListener("keydown", (event) => {
    if (event.key === "Backspace" || event.key === "Delete") {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      const target = event.key === "Backspace"
        ? range.startContainer.nodeType === Node.ELEMENT_NODE && range.startOffset > 0
          ? range.startContainer.childNodes[range.startOffset - 1]
          : range.startContainer.previousSibling
        : range.startContainer.nodeType === Node.ELEMENT_NODE
          ? range.startContainer.childNodes[range.startOffset]
          : range.startContainer.nextSibling;
      const chip = target?.classList?.contains("media-prompt-chip") ? target : target?.closest?.(".media-prompt-chip");
      if (chip && editor.contains(chip)) {
        event.preventDefault();
        chip.remove();
        syncMediaPromptField(ui);
      }
    }
  });
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = (event.clipboardData || window.clipboardData)?.getData("text/plain") || "";
    document.execCommand("insertText", false, text);
  });
}

function bindAssetRowPromptHooks(ui, row) {
  if (!row.dataset.assetUid) row.dataset.assetUid = nextMediaAssetId((ui.main ? "media" : "chat") + "Asset");
  row.querySelector(".media-asset-alias")?.addEventListener("input", () => refreshPromptRefs(ui));
}

function addVideoImageRow(ui, preset = {}) {
  const list = $(ui.imageList);
  if (!list) return null;
  const id = nextMediaAssetId((ui.main ? "media" : "chat") + "VideoImg");
  const row = document.createElement("div");
  row.className = "media-asset-row media-image-row";
  row.innerHTML = `
    <select class="media-image-role" aria-label="参考图用途">
      <option value="reference_image">参考图</option>
      <option value="first_frame">首帧</option>
      <option value="last_frame">尾帧</option>
    </select>
    <div class="yby-file-picker">
      <input id="${id}" type="file" accept="image/png,image/jpeg,image/webp" class="file-picker-input media-image-file" />
      <button type="button" class="yby-file-btn yby-file-btn-plus" data-file-trigger="${id}" title="上传参考图" aria-label="上传参考图"><span aria-hidden="true">+</span></button>
      <span class="yby-file-name" data-file-name-for="${id}">未选择文件</span>
    </div>
    <input type="text" class="media-image-url" placeholder="https://… 或 asset://素材ID" />
    <input type="text" class="media-asset-alias" maxlength="40" placeholder="简称，如 主角" aria-label="素材简称，用于插入提示词" />
    <button type="button" class="media-asset-remove" title="移除这张图" aria-label="移除这张图">×</button>
  `;
  const roleSelect = row.querySelector(".media-image-role");
  if (preset.role) roleSelect.value = preset.role;
  roleSelect.dataset.prev = roleSelect.value;
  if (preset.url) row.querySelector(".media-image-url").value = preset.url;
  list.appendChild(row);
  wireYbyFilePickers(row);
  row.querySelector(".media-asset-remove").addEventListener("click", () => {
    row.remove();
    syncVideoAssetUi(ui);
  });
  roleSelect.addEventListener("change", (event) => {
    const role = event.target.value;
    if (role === "first_frame" || role === "last_frame") {
      const dup = [...list.querySelectorAll(".media-image-role")].some((sel) => sel !== event.target && sel.value === role);
      if (dup) {
        event.target.value = event.target.dataset.prev || "reference_image";
        setMediaStatus("video", role === "first_frame" ? "只能有一张首帧" : "只能有一张尾帧", "error", ui);
        return;
      }
    }
    event.target.dataset.prev = event.target.value;
    updateVideoModelUi(ui);
  });
  row.querySelector(".media-image-url")?.addEventListener("input", () => syncVideoAssetUi(ui));
  row.querySelector(".media-image-file")?.addEventListener("change", () => syncVideoAssetUi(ui));
  bindAssetRowPromptHooks(ui, row);
  return row;
}

function addVideoLinkRow(ui, kind, preset = {}) {
  const list = $(kind === "video" ? ui.videoList : ui.audioList);
  if (!list) return null;
  const id = nextMediaAssetId((ui.main ? "media" : "chat") + "Video" + (kind === "video" ? "Vid" : "Aud"));
  const row = document.createElement("div");
  row.className = `media-asset-row media-${kind}-row`;
  const fileHtml = kind === "audio"
    ? `<div class="yby-file-picker media-audio-file-picker" hidden>
        <input id="${id}" type="file" accept="audio/wav,audio/mpeg,audio/mp3,.wav,.mp3" class="file-picker-input media-audio-file" />
        <button type="button" class="yby-file-btn yby-file-btn-plus" data-file-trigger="${id}" title="上传参考音频" aria-label="上传参考音频"><span aria-hidden="true">+</span></button>
        <span class="yby-file-name" data-file-name-for="${id}">未选择文件</span>
      </div>`
    : "";
  row.innerHTML = `
    ${fileHtml}
    <input type="text" class="media-${kind}-url" placeholder="https://… 或 asset://素材ID" />
    <input type="text" class="media-asset-alias" maxlength="40" placeholder="简称，如 运镜" aria-label="素材简称，用于插入提示词" />
    <button type="button" class="media-asset-remove" title="移除" aria-label="移除">×</button>
  `;
  if (preset.url) row.querySelector(`.media-${kind}-url`).value = preset.url;
  list.appendChild(row);
  if (kind === "audio") wireYbyFilePickers(row);
  row.querySelector(".media-asset-remove").addEventListener("click", () => {
    row.remove();
    syncVideoAssetUi(ui);
  });
  row.querySelector(`.media-${kind}-url`)?.addEventListener("input", () => syncVideoAssetUi(ui));
  row.querySelector(".media-audio-file")?.addEventListener("change", () => syncVideoAssetUi(ui));
  bindAssetRowPromptHooks(ui, row);
  return row;
}

function ensureVideoAssetLists(ui) {
  const imageList = $(ui.imageList);
  if (!imageList) return;
  if (imageList.dataset.assetsWired !== "1") {
    imageList.dataset.assetsWired = "1";
    $(ui.addImage)?.addEventListener("click", (event) => {
      event.preventDefault();
      const limits = mediaAssetLimits(mediaModelById($(ui.model)?.value));
      if (imageList.querySelectorAll(".media-image-row").length >= limits.maxImages) return;
      addVideoImageRow(ui);
      syncVideoAssetUi(ui);
    });
    $(ui.addVideo)?.addEventListener("click", (event) => {
      event.preventDefault();
      const limits = mediaAssetLimits(mediaModelById($(ui.model)?.value));
      const list = $(ui.videoList);
      if ((list?.querySelectorAll(".media-video-row").length || 0) >= limits.maxVideos) return;
      addVideoLinkRow(ui, "video");
      syncVideoAssetUi(ui);
    });
    $(ui.addAudio)?.addEventListener("click", (event) => {
      event.preventDefault();
      const limits = mediaAssetLimits(mediaModelById($(ui.model)?.value));
      const list = $(ui.audioList);
      if ((list?.querySelectorAll(".media-audio-row").length || 0) >= limits.maxAudios) return;
      addVideoLinkRow(ui, "audio");
      syncVideoAssetUi(ui);
    });
    const draftInput = $(ui.draftTaskId);
    if (draftInput && draftInput.dataset.draftWired !== "1") {
      draftInput.dataset.draftWired = "1";
      draftInput.addEventListener("input", () => updateVideoModelUi(ui));
      draftInput.addEventListener("change", () => updateVideoModelUi(ui));
    }
    wirePromptEditor(ui);
  }
  if (!imageList.querySelector(".media-image-row")) addVideoImageRow(ui);
  if ($(ui.videoList) && !$(ui.videoList).querySelector(".media-video-row")) addVideoLinkRow(ui, "video");
  if ($(ui.audioList) && !$(ui.audioList).querySelector(".media-audio-row")) addVideoLinkRow(ui, "audio");
  wirePromptEditor(ui);
}

function syncVideoAssetUi(ui) {
  const model = mediaModelById($(ui.model)?.value);
  const limits = mediaAssetLimits(model);
  const official = model?.provider === "official" || model?.supportsOfficialAssets;
  const imageCount = $(ui.imageList)?.querySelectorAll(".media-image-row").length || 0;
  const videoCount = $(ui.videoList)?.querySelectorAll(".media-video-row").length || 0;
  const audioCount = $(ui.audioList)?.querySelectorAll(".media-audio-row").length || 0;
  if ($(ui.addImage)) $(ui.addImage).disabled = imageCount >= limits.maxImages;
  if ($(ui.addVideo)) $(ui.addVideo).disabled = videoCount >= limits.maxVideos;
  if ($(ui.addAudio)) $(ui.addAudio).disabled = audioCount >= limits.maxAudios;
  setText(ui.imageLimit, `最多 ${limits.maxImages} 张。可上传 PNG/JPG/WebP（≤10MB），或填写公网 https / 本模型素材 ID。`);
  setText(ui.videoLimit, `最多 ${limits.maxVideos} 个，每段与合计 ${limits.clipMin}–${limits.clipMax} 秒。须填写公网 https 或本模型素材 ID；视频不支持本地文件直传。`);
  setText(ui.audioLimit, official
    ? `最多 ${limits.maxAudios} 段，每段与合计 ${limits.clipMin}–${limits.clipMax} 秒。可填公网 https / 本模型素材 ID，或上传 WAV/MP3（≤15MB）。${limits.audioOnly ? "2.5 支持仅音频。" : "2.0 不能只传音频，须同时有参考图或参考视频。"}`
    : `可填公网 https 或本通道素材 ID。画质增强版请不要填写带日期模型的素材。本地上传音频仅适用于 Seedance 2.0 / 2.5。`);
  $(ui.audioList)?.querySelectorAll(".media-audio-row").forEach((row) => {
    const picker = row.querySelector(".media-audio-file-picker");
    if (picker) picker.hidden = !limits.supportsAudioDataUri;
    row.classList.toggle("has-upload", Boolean(limits.supportsAudioDataUri));
  });
  const imageRows = [...($(ui.imageList)?.querySelectorAll(".media-image-row") || [])];
  const hasFrame = imageRows.some((row) => {
    const role = row.querySelector(".media-image-role")?.value;
    return (role === "first_frame" || role === "last_frame") && mediaRowHasValue(row, ".media-image-url", ".media-image-file");
  });
  const hasOmniImage = imageRows.some((row) => row.querySelector(".media-image-role")?.value === "reference_image" && mediaRowHasValue(row, ".media-image-url", ".media-image-file"));
  const hasOmniVideo = [...($(ui.videoList)?.querySelectorAll(".media-video-row") || [])].some((row) => mediaRowHasValue(row, ".media-video-url"));
  const hasOmniAudio = [...($(ui.audioList)?.querySelectorAll(".media-audio-row") || [])].some((row) => mediaRowHasValue(row, ".media-audio-url", ".media-audio-file"));
  const mixHint = $(ui.mixHint);
  if (mixHint) mixHint.hidden = !(official && hasFrame && (hasOmniImage || hasOmniVideo || hasOmniAudio));
  refreshPromptRefs(ui);
}


function estimateSeedanceHoldCny(model, resolution, duration) {
  const prices = model?.priceCnyPerMTokens || {};
  const res = String(resolution || model?.defaults?.resolution || "720p").toLowerCase();
  const isUhd = res === "4k" || res === "uhd" || res === "2160p";
  const price = isUhd ? (prices.uhd || 0) : ((res === "1080p" ? prices.hd : prices.std) || 0);
  const holdPerSec = res === "480p" ? 14000 : res === "720p" ? 30000 : isUhd ? 300000 : 65000;
  let seconds = Number(duration);
  if (seconds === -1) seconds = Number(model?.maxDuration || 15);
  else if (!(seconds > 0)) seconds = Number(model?.defaults?.duration || 5);
  if (!(price > 0) || !(seconds > 0)) return null;
  return Math.round((holdPerSec * seconds * price) / 1_000_000 * 10000) / 10000;
}

function mediaSelectValues(select) {
  return [...(select?.options || [])].map((option) => option.value);
}

function applyMediaSelectValue(select, preferred, fallback) {
  if (!select) return;
  const values = mediaSelectValues(select);
  if (preferred != null && preferred !== "" && values.includes(String(preferred))) {
    select.value = String(preferred);
    return;
  }
  if (fallback != null && fallback !== "" && values.includes(String(fallback))) {
    select.value = String(fallback);
  }
}

function updateVideoModelUi(ui) {
  const modelSelect = $(ui.model);
  const model = mediaModelById(modelSelect?.value);
  if (!model) {
    setMediaSubmitAvailability("video", null, ui);
    return;
  }
  const previousModelId = modelSelect.dataset.currentModelId || "";
  const modelChanged = previousModelId !== model.id;
  const previousResolution = $(ui.resolution)?.value;
  const previousRatio = $(ui.ratio)?.value;
  const previousDuration = $(ui.duration)?.value;
  const resolutions = model.resolutions || (model.sizes || []).map((item) => (
    typeof item === "string" ? { value: item, label: item } : item
  ));
  const ratios = model.ratios || [{ value: "16:9", label: "16:9" }];
  const durations = model.durations || model.seconds || [];
  replaceMediaSelectOptions($(ui.resolution), resolutions);
  replaceMediaSelectOptions($(ui.ratio), ratios);
  replaceMediaSelectOptions($(ui.duration), durations);
  const defaults = model.defaults || {};
  // Only fall back to model defaults when the model changes or the previous
  // value is no longer valid. Never reset resolution/duration/audio just
  // because the hold estimate needs a refresh.
  applyMediaSelectValue($(ui.resolution), previousResolution, defaults.resolution);
  applyMediaSelectValue($(ui.ratio), previousRatio, defaults.ratio);
  applyMediaSelectValue($(ui.duration), previousDuration, defaults.duration != null ? String(defaults.duration) : "");
  if (modelChanged && !previousModelId && $(ui.audio) && typeof defaults.generate_audio === "boolean") {
    $(ui.audio).checked = defaults.generate_audio;
  }
  const official = model.provider === "official" || model.supportsOfficialAssets;
  if (official && $(ui.draft)?.checked && model.supportsDraft) {
    applyMediaSelectValue($(ui.resolution), "480p", "480p");
  }
  const omni = $(ui.omniType)?.value;
  if (model.supportsOmniReferenceTaskType && omni === "edit") {
    applyMediaSelectValue($(ui.duration), "-1", "-1");
    applyMediaSelectValue($(ui.ratio), "adaptive", "adaptive");
  } else if (model.supportsOmniReferenceTaskType && omni === "extend") {
    applyMediaSelectValue($(ui.ratio), "adaptive", "adaptive");
  }
  ensureVideoAssetLists(ui);
  const draftTaskId = String($(ui.draftTaskId)?.value || "").trim();
  const draftFinal = Boolean(model.supportsDraftFinal && draftTaskId);
  const frameRoles = [...($(ui.imageList)?.querySelectorAll(".media-image-role") || [])].map((sel) => sel.value);
  if (official && model.supportsOmniReferenceTaskType && (frameRoles.includes("first_frame") || frameRoles.includes("last_frame"))) {
    applyMediaSelectValue($(ui.ratio), "adaptive", "adaptive");
  }
  if (draftFinal && model.supportsDraftFinal) {
    applyMediaSelectValue($(ui.resolution), "1080p", "1080p");
  }
  modelSelect.dataset.currentModelId = model.id;
  setText(ui.title, model.label || "视频生成");
  setText(ui.description, model.description || "提交后自动刷新任务状态，成功后可直接预览。");
  setText(ui.brand, ui.main ? (model.brand || model.label) : (model.providerLabel || model.brand || model.label));
  setText(ui.capabilities, `能力：${(model.capabilities || []).join(" · ") || "视频生成"}`);
  const hold = estimateSeedanceHoldCny(model, $(ui.resolution)?.value, $(ui.duration)?.value);
  const prices = model.priceCnyPerMTokens || {};
  const res = String($(ui.resolution)?.value || defaults.resolution || "720p").toLowerCase();
  const rangeParts = [];
  if (prices.std) rangeParts.push(`480p/720p ¥${prices.std}`);
  if (prices.hd) rangeParts.push(`1080p ¥${prices.hd}`);
  const offersUhd = (model.resolutions || []).some((item) => String(typeof item === "string" ? item : item?.value || "").toLowerCase() === "4k");
  if (offersUhd && prices.uhd) rangeParts.push(`4k ¥${prices.uhd}`);
  const rangeText = rangeParts.length ? rangeParts.join("，") : `约 ¥${prices.std || 0}–¥${prices.hd || 0}`;
  const priceHint = hold != null
    ? `计费：按实际 token 结算（${rangeText} / 百万 token）。当前参数预估冻结约 ¥${hold.toFixed(4)}，结算后多退少补。`
    : (model.pricingLabel || "");
  setText(ui.priceHint, priceHint);
  const supportsReferenceImage = model.supportsReferenceImage !== false;
  const referenceField = $(ui.assetsWrap) || $(ui.referenceField);
  if (referenceField) referenceField.hidden = draftFinal || !supportsReferenceImage;
  const extras = $(ui.officialExtras);
  if (extras) extras.hidden = !official;
  extras?.querySelectorAll(".official-25-only").forEach((el) => { el.hidden = !model.supportsDraft; });
  const cameraField = $(ui.cameraFixed)?.closest(".media-adv-only");
  if (cameraField) cameraField.hidden = official || !model.supportsCameraFixed;
  if ($(ui.promptLabel)) {
    setText(ui.promptLabel, draftFinal
      ? "提示词（从 Draft 成片时请留空）"
      : (model.optionalPrompt ? "提示词（请在正文里引用素材并说明用途；仅有素材时也可省略）" : "提示词（必填；引用素材请写在正文里）"));
  }
  const lockNodes = [ui.prompt, ui.duration, ui.ratio, ui.audio, ui.watermark, ui.draft, ui.omniType, ui.seed, ui.cameraFixed, ui.tools];
  lockNodes.forEach((sel) => {
    const node = $(sel);
    if (!node) return;
    node.disabled = draftFinal;
  });
  const editor = $(ui.promptEditor);
  if (editor) {
    editor.contentEditable = draftFinal ? "false" : "true";
    editor.setAttribute("aria-disabled", draftFinal ? "true" : "false");
  }
  if ($(ui.promptInsert)) $(ui.promptInsert).hidden = draftFinal || !listedPromptAssets(ui).length;
  $(ui.prompt)?.closest("label")?.classList.toggle("media-field-disabled", draftFinal);
  syncVideoAssetUi(ui);
  setText(ui.referenceHint, official
    ? "可上传 PNG/JPG/WebP（≤10MB），或填写公网 https / 本模型素材 ID。Seedance 2.0 / 2.5 可将普通真人公网 https 图片直接作为参考图，无需先做真人核验；本地上传会按图片内容提交（data-URI），真人图更建议使用可公开访问的 https 链接。请勿填写画质增强版素材库中的 asset://。虚拟形象可直接上传。首帧与尾帧可同时添加，但不要与全模态参考素材混用。"
    : "可上传 PNG/JPG/WebP（≤10MB），或填写公网 https / asset://。网页直传不接受未核验真人照；真人请先走 API「真人核验」（同一账号可核验多位，每位各一组 LivenessFace）后再用 asset:// 引用，虚拟形象可直接上传。请勿将带日期模型的素材用于画质增强版。");
  setMediaSubmitAvailability("video", model, ui);
  if (ui.main && state.mediaTab === "video") updateMediaHubHero("video", model);
}

function wireVideoModelUi(ui) {
  const modelSelect = $(ui.model);
  if (!modelSelect || modelSelect.dataset.mediaModelWired === "1") return;
  modelSelect.dataset.mediaModelWired = "1";
  modelSelect.addEventListener("change", () => updateVideoModelUi(ui));
  [ui.resolution, ui.duration, ui.ratio, ui.draft, ui.omniType].forEach((sel) => {
    const node = $(sel);
    if (!node || node.dataset.mediaParamWired === "1") return;
    node.dataset.mediaParamWired = "1";
    node.addEventListener("change", () => updateVideoModelUi(ui));
  });
}

function updateImageModelUi(modelSelector, statusId, submitId) {
  const model = mediaModelById($(modelSelector)?.value);
  setMediaSubmitAvailability("image", model, { statusId, submitId });
}

function isRetiredQiniuKlingMediaId(modelId) {
  return String(modelId || "").startsWith("qiniu/kling");
}

// First-visit default for the video generation module. Not the 画质增强版.
const DEFAULT_VIDEO_MODEL = "doubao-seedance-2-5-260628";
const DELISTED_VIDEO_MODELS = new Set([
  "doubao-seedance-2.0",
  "doubao-seedance-2-0-fast-260128",
  "doubao-seedance-2-0-mini-260615",
  "doubao-seedance-2-5-flash-261115",
]);
function normalizeConsoleSeedanceId(modelId) {
  const raw = String(modelId || "").trim();
  return raw.startsWith("totas/") ? raw.slice("totas/".length) : raw;
}
function isDelistedVideoModel(modelId) {
  const id = normalizeConsoleSeedanceId(modelId);
  if (!id) return false;
  if (DELISTED_VIDEO_MODELS.has(id)) return true;
  return /^doubao-seedance-2-0-fast(?:-|$)/.test(id)
    || /^doubao-seedance-2-0-mini(?:-|$)/.test(id)
    || /^doubao-seedance-.*-flash(?:-|$)/.test(id);
}

function fillMediaModelSelects() {
  const models = state.mediaModels || [];
  const imageOptions = mediaOptionHtml(models, "image");
  const videoOptions = mediaOptionHtml(models, "video");
  [["#mediaImageModel", "mediaImageStatus", "mediaImageSubmit"], ["#chatImageModel", "chatImageStatus", "chatImageSubmit"]].forEach(([selector, statusId, submitId]) => {
    const select = $(selector);
    if (!select) return;
    const previous = select.value;
    select.innerHTML = imageOptions;
    if (previous && !isRetiredQiniuKlingMediaId(previous) && [...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    }
    if (select.dataset.mediaModelWired !== "1") {
      select.dataset.mediaModelWired = "1";
      select.addEventListener("change", () => updateImageModelUi(selector, statusId, submitId));
    }
    updateImageModelUi(selector, statusId, submitId);
  });
  VIDEO_MEDIA_UI.forEach((ui) => {
    const select = $(ui.model);
    if (!select) return;
    const previous = select.value;
    select.innerHTML = videoOptions;
    const preferred = DEFAULT_VIDEO_MODEL;
    const canKeepPrevious = previous
      && !isRetiredQiniuKlingMediaId(previous)
      && !isDelistedVideoModel(previous)
      && [...select.options].some((option) => option.value === previous);
    if (canKeepPrevious) {
      select.value = previous;
    } else if ([...select.options].some((option) => option.value === preferred)) {
      select.value = preferred;
    }
    wireVideoModelUi(ui);
    updateVideoModelUi(ui);
  });
  if (!models.some((item) => item.kind === "image")) {
    state.mediaTab = "video";
    $$("[data-media-tab]").forEach((item) => item.classList.toggle("active", item.dataset.mediaTab === "video"));
    $$("[data-media-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.mediaPanel !== "video"));
    updateMediaHubHero("video", mediaModelById($("#mediaVideoModel")?.value));
  }
}

function mediaResultUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^data:image\//i.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) return safeExternalUrl(raw);
  if (/^[a-z0-9+/]+=*$/i.test(raw)) return `data:image/png;base64,${raw}`;
  return "";
}

function mediaBillingHint(payload) {
  const b = payload?.billing;
  if (!b) return "";
  if (b.currency === "CNY") {
    if (b.status === "settled" && (b.actual_cost_cny != null || b.cost_cny != null)) {
      const cost = Number((b.actual_cost_cny ?? b.cost_cny) || 0);
      return `<p class="media-billing-line">已结算，本次消费 <strong>¥${cost.toFixed(4)}</strong></p>`;
    }
    if (b.status === "refunded") {
      return `<p class="media-billing-line">任务失败，冻结金额已全额退回可用余额（实扣 ¥0）</p>`;
    }
    if (Number(b.frozen_cny) > 0) {
      return `<p class="media-billing-line">预冻结约 <strong>¥${Number(b.frozen_cny).toFixed(4)}</strong>，完成后按实际用量结算</p>`;
    }
  }
  return "";
}

function renderMediaResult(kind, payload, { resultId } = {}) {
  const result = resultId ? $(`#${resultId}`) : $(`#media${kind === "image" ? "Image" : "Video"}Result`);
  if (!result) return;
  const url = mediaResultUrl(payload?.url || payload?.data?.[0]?.url);
  const billing = mediaBillingHint(payload);
  if (!url) {
    const status = String(payload?.status || "").toLowerCase();
    const done = ["succeed", "succeeded", "completed"].includes(status);
    const failed = ["failed", "cancelled"].includes(status);
    result.classList.toggle("empty", !payload?.status || (!done && !failed));
    let msg = payload?.error || (failed ? "生成失败" : `任务状态：${payload?.status || "处理中"}`);
    if (failed && msg) {
      msg = String(msg).replace(/\s*Request\s*id\s*:\s*\S+/gi, "").trim();
      if (/copyright|OutputVideoSensitive|版权/i.test(msg) && !/退回冻结/.test(msg)) {
        msg = "内容未通过版权/合规审核，任务已失败；已退回冻结金额。请调整提示词或素材后重试";
      } else if (/SensitiveContent|内容安全/i.test(msg) && !/退回冻结/.test(msg)) {
        msg = "提示词或参考素材未通过内容安全审核，任务已失败；已退回冻结金额。请调整后重试";
      } else if (!/退回冻结|已退款/.test(msg)) {
        msg = `${String(msg).replace(/[。；;\s]+$/u, "")}；已退回冻结金额`;
      }
    }
    result.innerHTML = `<div class="media-result-meta"><span>${escapeHtml(msg)}</span>${billing}</div>`;
    return;
  }
  result.classList.remove("empty");
  result.innerHTML = kind === "image"
    ? `<img src="${escapeHtml(url)}" alt="生成图片" loading="lazy" />${billing}`
    : `<video src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>${billing}<p class="media-billing-line muted">视频链接约 24 小时内有效，请及时下载。</p>`;
}

function setMediaStatus(kind, message, tone = "", { statusId } = {}) {
  const node = statusId ? $(`#${statusId}`) : $(`#media${kind === "image" ? "Image" : "Video"}Status`);
  if (!node) return;
  node.textContent = message || "";
  node.dataset.tone = tone;
}

function readMediaReference(input) {
  const file = input?.files?.[0];
  if (!file) return Promise.resolve(null);
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) return Promise.reject(new Error("参考图只支持 PNG、JPG 或 WebP"));
  if (file.size > 10 * 1024 * 1024) return Promise.reject(new Error("参考图不能超过 10MB"));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("参考图读取失败"));
    reader.readAsDataURL(file);
  });
}

async function pollMedia(kind, taskId, ui = {}) {
  const path = `/api/customer/media/${kind === "image" ? "images" : "videos"}/${encodeURIComponent(taskId)}`;
  const maxPolls = kind === "image" ? 100 : 150;
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, kind === "image" ? 3000 : 5000));
    let payload;
    try {
      payload = await request(path);
    } catch (error) {
      if (error.status === 409) continue;
      throw error;
    }
    renderMediaResult(kind, payload, ui);
    const status = String(payload.status || "").toLowerCase();
    if (["succeed", "succeeded", "completed", "failed", "cancelled"].includes(status)) return payload;
    setMediaStatus(kind, `生成中（${status || "processing"}）…`, "pending", ui);
  }
  throw new Error("任务等待时间较长，请稍后重新打开本页面查看");
}


function resolveOptionalMediaUrl(value, label) {
  const typed = String(value || "").trim();
  if (!typed) return "";
  if (/^asset:\/\/[A-Za-z0-9_.:-]{1,200}$/.test(typed)) return typed;
  if (/^https:\/\/\S+$/i.test(typed)) return typed;
  throw new Error(`${label}必须是 https 链接或 asset:// 素材 ID`);
}

async function readMediaAudio(input) {
  const file = input?.files?.[0];
  if (!file) return null;
  const type = String(file.type || "").toLowerCase();
  const ext = String(file.name || "").toLowerCase();
  const isWav = type.includes("wav") || ext.endsWith(".wav");
  const isMp3 = type.includes("mpeg") || type.includes("mp3") || ext.endsWith(".mp3");
  if (!isWav && !isMp3) throw new Error("参考音频只支持 WAV 或 MP3");
  if (file.size > 15 * 1024 * 1024) throw new Error("参考音频不能超过 15MB");
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("参考音频读取失败"));
    reader.readAsDataURL(file);
  });
  return String(dataUrl).replace(/^data:audio\/[^;]+/i, isWav ? "data:audio/wav" : "data:audio/mpeg");
}

async function collectVideoImages(ui) {
  const images = [];
  for (const row of [...($(ui.imageList)?.querySelectorAll(".media-image-row") || [])]) {
    const role = row.querySelector(".media-image-role")?.value || "reference_image";
    const typed = String(row.querySelector(".media-image-url")?.value || "").trim();
    if (typed) {
      images.push({ url: resolveOptionalMediaUrl(typed, "参考图 URL "), role });
      continue;
    }
    const data = await readMediaReference(row.querySelector(".media-image-file"));
    if (data) images.push({ url: data, role });
  }
  return images;
}

function collectVideoLinkValues(ui, kind) {
  const list = $(kind === "video" ? ui.videoList : ui.audioList);
  const label = kind === "video" ? "参考视频 URL " : "参考音频 URL ";
  const values = [];
  for (const row of [...(list?.querySelectorAll(`.media-${kind}-row`) || [])]) {
    const typed = String(row.querySelector(`.media-${kind}-url`)?.value || "").trim();
    if (typed) values.push(resolveOptionalMediaUrl(typed, label));
  }
  return values;
}

async function collectVideoAudios(ui, model) {
  const limits = mediaAssetLimits(model);
  const values = [];
  for (const row of [...($(ui.audioList)?.querySelectorAll(".media-audio-row") || [])]) {
    const typed = String(row.querySelector(".media-audio-url")?.value || "").trim();
    if (typed) {
      values.push(resolveOptionalMediaUrl(typed, "参考音频 URL "));
      continue;
    }
    if (!limits.supportsAudioDataUri) continue;
    const data = await readMediaAudio(row.querySelector(".media-audio-file"));
    if (data) values.push(data);
  }
  return values;
}

async function buildConsoleVideoPayload(ui, requestId) {
  const model = mediaModelById($(ui.model)?.value);
  const official = model?.provider === "official" || model?.supportsOfficialAssets;
  const draftTaskId = String($(ui.draftTaskId)?.value || "").trim();
  const isDraftFinal = Boolean(model?.supportsDraftFinal && draftTaskId);
  const payload = {
    model: $(ui.model).value,
    requestId,
  };
  if (isDraftFinal) {
    payload.draft_task_id = draftTaskId;
    const resolution = String($(ui.resolution)?.value || "").toLowerCase();
    if (resolution) payload.resolution = resolution;
    if ($(ui.returnLastFrame)) payload.return_last_frame = Boolean($(ui.returnLastFrame).checked);
    if (model.supportsOutputFormat && $(ui.outputFormat)?.value) payload.output_format = $(ui.outputFormat).value;
    return payload;
  }
  payload.resolution = $(ui.resolution)?.value || model?.defaults?.resolution || "720p";
  payload.ratio = $(ui.ratio)?.value || model?.defaults?.ratio || "16:9";
  payload.duration = Number($(ui.duration)?.value || model?.defaults?.duration || 5);
  payload.generate_audio = $(ui.audio) ? Boolean($(ui.audio).checked) : true;
  payload.prompt = syncMediaPromptField(ui);
  const images = await collectVideoImages(ui);
  if (images.length) payload.images = images;
  const videos = collectVideoLinkValues(ui, "video");
  if (videos.length) payload.reference_videos = videos;
  const audios = await collectVideoAudios(ui, model);
  if (audios.length) payload.reference_audios = audios;
  if (official) {
    if ($(ui.watermark)) payload.watermark = Boolean($(ui.watermark).checked);
    if ($(ui.returnLastFrame)) payload.return_last_frame = Boolean($(ui.returnLastFrame).checked);
    if (model.supportsDraft && $(ui.draft)) payload.draft = Boolean($(ui.draft).checked);
    if (model.supportsOutputFormat && $(ui.outputFormat)?.value) payload.output_format = $(ui.outputFormat).value;
    if (model.supportsOmniReferenceTaskType && $(ui.omniType)?.value) payload.omni_reference_task_type = $(ui.omniType).value;
    if (model.supportsTools && $(ui.tools)?.checked) payload.tools = [{ type: "web_search" }];
  } else if (model?.supportsCameraFixed && $(ui.cameraFixed)) {
    payload.camera_fixed = Boolean($(ui.cameraFixed).checked);
  }
  const seedRaw = String($(ui.seed)?.value || "").trim();
  if (seedRaw !== "") {
    const seed = Number(seedRaw);
    if (!Number.isInteger(seed) || seed < -1 || seed > 4294967295) {
      throw new Error("seed 必须是 -1 到 4294967295 的整数");
    }
    payload.seed = seed;
  }
  const taskType = payload.omni_reference_task_type;
  if ((taskType === "edit" || taskType === "extend") && !payload.reference_videos?.length) {
    throw new Error("编辑或延展请填写参考视频 URL 或素材 ID");
  }
  if (payload.draft && String(payload.resolution).toLowerCase() !== "480p") {
    throw new Error("Draft 预览仅支持 480p");
  }
  if (!String(payload.prompt || "").trim() && !images.length && !videos.length && !audios.length) {
    throw new Error(official ? "请填写提示词或添加参考素材" : "请填写提示词");
  }
  if (!official && !String(payload.prompt || "").trim()) {
    throw new Error("画质增强版必须填写提示词");
  }
  if (official && !mediaAssetLimits(model).audioOnly && audios.length && !images.length && !videos.length) {
    throw new Error("当前模型不支持仅传入音频，请同时提供参考图或参考视频");
  }
  if (official) {
    const roles = images.map((item) => item.role || "");
    const hasFrame = roles.includes("first_frame") || roles.includes("last_frame");
    const hasOmniImage = roles.includes("reference_image");
    if (hasFrame && (hasOmniImage || videos.length || audios.length)) {
      throw new Error("图生视频的首帧或首尾帧不能与参考图、参考视频或参考音频同时使用");
    }
    if (roles.includes("last_frame") && !roles.includes("first_frame")) {
      throw new Error("使用尾帧时必须同时提供首帧");
    }
  }
  return payload;
}


function wireYbyFilePickers(root = document) {
  root.querySelectorAll("[data-file-trigger]").forEach((btn) => {
    if (btn.dataset.ybyFileWired === "1") return;
    btn.dataset.ybyFileWired = "1";
    const inputId = btn.getAttribute("data-file-trigger");
    const input = document.getElementById(inputId);
    const nameEl = document.querySelector(`[data-file-name-for="${inputId}"]`);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      input?.click();
    });
    input?.addEventListener("change", () => {
      const file = input.files && input.files[0];
      const picker = btn.closest(".yby-file-picker");
      if (file) {
        if (nameEl) {
          nameEl.textContent = file.name;
          nameEl.classList.add("has-file");
        }
        picker?.classList.add("has-file");
        btn.title = `已选择：${file.name}`;
      } else {
        if (nameEl) {
          nameEl.textContent = "未选择文件";
          nameEl.classList.remove("has-file");
        }
        picker?.classList.remove("has-file");
        btn.title = "上传参考图";
      }
    });
  });
}

function wireMediaUi() {
  if (state._mediaWired) return;
  state._mediaWired = true;
  wireYbyFilePickers();
  $$("[data-media-tab]").forEach((tab) => tab.addEventListener("click", () => {
    state.mediaTab = tab.dataset.mediaTab;
    $$("[data-media-tab]").forEach((item) => item.classList.toggle("active", item === tab));
    $$("[data-media-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.mediaPanel !== state.mediaTab));
    updateMediaHubHero(state.mediaTab, mediaModelById($("#mediaVideoModel")?.value));
  }));
  ["mediaImageForm", "mediaVideoForm"].forEach((id) => {
    const form = $(`#${id}`);
    form?.addEventListener("input", () => clearMediaRequestId(form));
    form?.addEventListener("change", () => clearMediaRequestId(form));
  });
  $("#mediaImageForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $("#mediaImageSubmit");
    button.disabled = true;
    setMediaStatus("image", "正在提交图片任务…", "pending");
    try {
      const image = $("#mediaImageReference").value.trim() || null;
      if (image && !/^https?:\/\//i.test(image)) throw new Error("图片参考图必须填写可公开访问的 URL");
      const requestId = mediaRequestIdForForm(form, "image");
      const payload = await request("/api/customer/media/images", { method: "POST", body: JSON.stringify({
        model: $("#mediaImageModel").value, size: $("#mediaImageSize").value,
        prompt: $("#mediaImagePrompt").value, image, requestId,
      }) });
      renderMediaResult("image", payload);
      if (payload.taskId && !["succeed", "completed"].includes(payload.status)) await pollMedia("image", payload.taskId);
      clearMediaRequestId(form);
      setMediaStatus("image", "图片生成完成", "success");
    } catch (error) { setMediaStatus("image", error.message || "图片生成失败", "error"); }
    finally { button.disabled = false; }
  });
  $("#mediaVideoForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const ui = VIDEO_MEDIA_UI[0];
    const button = $("#mediaVideoSubmit");
    button.disabled = true;
    setMediaStatus("video", "正在提交视频任务…", "pending");
    try {
      const requestId = mediaRequestIdForForm(form, "video");
      const body = await buildConsoleVideoPayload(ui, requestId);
      const payload = await request("/api/customer/media/videos", { method: "POST", body: JSON.stringify(body) });
      renderMediaResult("video", payload);
      let finalPayload = payload;
      if (payload.taskId && !["succeed", "succeeded", "completed", "failed", "cancelled"].includes(String(payload.status || "").toLowerCase())) {
        finalPayload = await pollMedia("video", payload.taskId);
      }
      clearMediaRequestId(form);
      const finalStatus = String(finalPayload?.status || "").toLowerCase();
      if (["failed", "cancelled"].includes(finalStatus)) {
        setMediaStatus("video", finalPayload?.error || "视频生成失败", "error");
      } else {
        setMediaStatus("video", "视频生成完成", "success");
      }
      try { await loadCustomer(); } catch {}
    } catch (error) { setMediaStatus("video", error.message || "视频生成失败", "error"); }
    finally {
      const message = mediaModelAvailabilityMessage(mediaModelById($("#mediaVideoModel").value));
      button.disabled = Boolean(message);
      if (message) setMediaStatus("video", message, "error");
    }
  });
}

async function submitMediaJob(kind, payload, ui = {}) {
  const path = `/api/customer/media/${kind === "image" ? "images" : "videos"}`;
  const result = await request(path, { method: "POST", body: JSON.stringify(payload) });
  renderMediaResult(kind, result, ui);
  const status = String(result.status || "").toLowerCase();
  if (result.taskId && !["succeed", "succeeded", "completed", "failed", "cancelled"].includes(status)) {
    const finalPayload = await pollMedia(kind, result.taskId, ui);
    const finalStatus = String(finalPayload?.status || "").toLowerCase();
    if (["failed", "cancelled"].includes(finalStatus)) {
      throw new Error(finalPayload?.error || (kind === "image" ? "图片生成失败" : "视频生成失败"));
    }
    return finalPayload;
  }
  if (["failed", "cancelled"].includes(status)) {
    throw new Error(result?.error || (kind === "image" ? "图片生成失败" : "视频生成失败"));
  }
  return result;
}

function openChatMediaDialog(kind) {
  const dialog = $(`#chat${kind === "image" ? "Image" : "Video"}Dialog`);
  if (!dialog) return;
  fillMediaModelSelects();
  dialog.classList.add("open");
  dialog.querySelector("select, textarea, input")?.focus();
}

function closeChatMediaDialog(kind) {
  $(`#chat${kind === "image" ? "Image" : "Video"}Dialog`)?.classList.remove("open");
}

function wireChatMediaUi() {
  if (state._chatMediaWired) return;
  state._chatMediaWired = true;
  $("#openChatImageDialog")?.addEventListener("click", () => openChatMediaDialog("image"));
  $("#openChatVideoDialog")?.addEventListener("click", () => openChatMediaDialog("video"));
  $$('[data-close-chat-media]').forEach((button) => button.addEventListener("click", () => closeChatMediaDialog(button.dataset.closeChatMedia)));
  ["image", "video"].forEach((kind) => {
    const prefix = kind === "image" ? "Image" : "Video";
    const form = $(`#chat${prefix}Form`);
    form?.addEventListener("input", () => clearMediaRequestId(form));
    form?.addEventListener("change", () => clearMediaRequestId(form));
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = $(`#chat${prefix}Submit`);
      const statusId = `chat${prefix}Status`;
      const resultId = `chat${prefix}Result`;
      submit.disabled = true;
      setMediaStatus(kind, kind === "image" ? "正在提交图片任务…" : "正在提交视频任务…", "pending", { statusId });
      try {
        let image = null;
        if (kind === "image") {
          image = $(`#chatImageReference`).value.trim() || null;
          if (image && !/^https?:\/\//i.test(image)) throw new Error("图片参考图必须填写可公开访问的 URL");
        }
        const requestId = mediaRequestIdForForm(form, kind);
        const payload = kind === "image"
          ? { model: $("#chatImageModel").value, size: $("#chatImageSize").value, prompt: $("#chatImagePrompt").value, image, requestId }
          : await buildConsoleVideoPayload(VIDEO_MEDIA_UI[1], requestId);
        await submitMediaJob(kind, payload, { resultId, statusId });
        clearMediaRequestId(form);
        setMediaStatus(kind, kind === "image" ? "图片生成完成" : "视频生成完成", "success", { statusId });
      } catch (error) {
        setMediaStatus(kind, error.message || "媒体生成失败", "error", { statusId });
      } finally {
        const modelId = kind === "video" ? $("#chatVideoModel").value : $("#chatImageModel").value;
        const message = mediaModelAvailabilityMessage(mediaModelById(modelId));
        submit.disabled = Boolean(message);
        if (message) setMediaStatus(kind, message, "error", { statusId });
      }
    });
  });
  ["chatImageDialog", "chatVideoDialog"].forEach((id) => $(`#${id}`)?.addEventListener("click", (event) => {
    if (event.target.id === id) closeChatMediaDialog(id === "chatImageDialog" ? "image" : "video");
  }));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if ($("#chatImageDialog")?.classList.contains("open")) closeChatMediaDialog("image");
    if ($("#chatVideoDialog")?.classList.contains("open")) closeChatMediaDialog("video");
  });
}

async function loadMediaConfig() {
  wireMediaUi();
  try {
    const data = await request("/api/customer/media/config");
    state.mediaModels = data.models || [];
    state.mediaEnabled = Boolean(data.enabled);
    state.mediaChannels = data.channels || {};
    state.mediaBilling = data.billing || null;
    fillMediaModelSelects();
    // 媒体/Seedance 模型加载后同步进 API Key「选择可用模型」
    if ($("#cModelOptions")) {
      fillApiKeyModelOptions(collectApiKeyModelOptions({
        apiKeyModels: state.customer?.apiKeyModels || [],
      }));
    }
  } catch (error) {
    ["image", "video"].forEach((kind) => setMediaStatus(kind, error.message || "媒体配置加载失败", "error"));
  }
}

// 模型能力 → 图标(模型广场卡片)
const FEAT_ICON = {
  工具调用: "🛠️", 视觉输入: "👁️", 视频理解: "🎬", 深度思考: "🧠",
  AI编程: "💻", 结构化输出: "📋", 长上下文: "📏", "高 TPS": "⚡",
};

// ===== 智能体中心(Agent Hub) =====

// 加载用户端智能体列表(只含 published)
async function loadCustomerAgents() {
  try {
    const { agents } = await request("/api/customer/agents");
    state.agents = agents || [];
    renderAgentGrid();
  } catch { /* 未登录时静默 */ }
}

// 渲染智能体广场(用户端)
function renderAgentGrid() {
  const grid = $("#agentGrid");
  if (!grid) return;
  const q = ($("#agentSearch")?.value || "").trim().toLowerCase();
  let agents = state.agents;
  if (q) agents = agents.filter((a) => a.name?.toLowerCase().includes(q) || a.description?.toLowerCase().includes(q) || a.category?.toLowerCase().includes(q));
  if (!agents.length) { grid.innerHTML = '<div class="ms-loading">暂无智能体</div>'; return; }
  grid.innerHTML = agents.map((a) => `
    <article class="agent-card" data-agent-id="${escapeHtml(a.id)}">
      <div class="agent-card-avatar">${escapeHtml(a.avatar || "🤖")}</div>
      <div class="agent-card-body">
        <div class="agent-card-name">${escapeHtml(a.name)}</div>
        <div class="agent-card-cat">${escapeHtml(a.category || "")}</div>
        <div class="agent-card-desc">${escapeHtml(a.description || "")}</div>
      </div>
      <div class="agent-card-foot">
        <span class="agent-card-uses">💬 ${a.usageCount || 0} 次对话</span>
        <button type="button" class="agent-start-btn">开始对话</button>
      </div>
    </article>`).join("");
  // 绑定点击 → 进对话 + 绑定智能体
  grid.querySelectorAll(".agent-card").forEach((card) => {
    card.addEventListener("click", () => {
      const agent = state.agents.find((a) => a.id === card.dataset.agentId);
      if (!agent) return;
      state.selectedAgent = agent;
      state.activeAgentId = agent.id;
      switchCustomerView("chat");
      // 先创建新会话(appendAgentWelcome 内部 createConversation),
      // 再切换模型 —— 顺序不能反,否则 selectChatModel→persistActiveConversation
      // 会把新模型写进旧会话,污染上一个智能体的模型。
      // 显示智能体标识 + 发开场白
      setTimeout(() => {
        const banner = $("#activeAgentBanner");
        if (banner) banner.innerHTML = `<span class="agent-banner-avatar">${escapeHtml(agent.avatar || "🤖")}</span><strong>${escapeHtml(agent.name)}</strong><span class="agent-banner-description">· ${escapeHtml(agent.description || "")}</span>${agent.enableTools !== false ? '<span class="agent-tools-badge" title="联网搜索/网页读取/计算器/时间查询">🔧 工具</span>' : ''}<button type="button" id="exitAgentBtn" class="agent-exit-btn">退出智能体</button>`;
        banner.classList.remove("hidden");
        $("#exitAgentBtn")?.addEventListener("click", exitAgent);
        // 智能体会话:隐藏任务模式选择条(智能体已确定任务类型,无需再选)
        const taskStrip = $("#chatTaskStrip");
        if (taskStrip) taskStrip.classList.add("hidden");
        // 发送开场白(创建新会话 + 绑定 agentId)
        if (agent.welcomeMessage) {
          appendAgentWelcome(agent);
        }
        // 新会话已就位,再切换厂商+模型,保证写回的是新会话
        if (agent.model) {
          selectVendor(modelVendor(agent.model), { skipModelAuto: true });
          selectChatModel(agent.model);
        }
      }, 200);
    });
  });
}

// 智能体开场白(作为助手消息展示,不走 API)
// 每次打开智能体都创建新对话,避免覆盖已有会话
function appendAgentWelcome(agent) {
  // 进入智能体会话前重置任务模式:用户可能先点了功能块/任务条,
  // 输入框里残留着预设文案或任务占位符,需清空以免带入智能体会话。
  selectChatTaskMode("general", { persist: false });
  const conv = createConversation();          // 此时 conv.taskMode = "general"
  conv.agentId = agent.id;           // 会话绑定智能体,切换时据此恢复 banner
  state.chatMessages = conv.messages;
  conv.messages.push({ role: "assistant", content: agent.welcomeMessage, model: agent.name, isWelcome: true });
  persistConversation(conv.id);
  renderChat();
  // 清空输入框残留的功能块预设文字
  const input = $("#chatInput");
  if (input) input.value = "";
}

function exitAgent() {
  state.selectedAgent = null;
  state.activeAgentId = null;
  // 当前会话解绑智能体
  const conv = findConversation(state.activeConversationId);
  if (conv) { conv.agentId = null; saveConversations(); }
  const banner = $("#activeAgentBanner");
  if (banner) { banner.classList.add("hidden"); banner.innerHTML = ""; }
  closeAgentPreview();
}

// 根据会话绑定的智能体恢复 banner + agent 状态(切换会话时调用)
function syncAgentStateForConversation(conv) {
  const banner = $("#activeAgentBanner");
  const taskStrip = $("#chatTaskStrip");
  const agent = conv && conv.agentId ? state.agents.find((a) => a.id === conv.agentId) : null;
  if (agent) {
    state.selectedAgent = agent;
    state.activeAgentId = agent.id;
    if (banner) {
      banner.innerHTML = `<span class="agent-banner-avatar">${escapeHtml(agent.avatar || "🤖")}</span><strong>${escapeHtml(agent.name)}</strong><span class="agent-banner-description">· ${escapeHtml(agent.description || "")}</span>${agent.enableTools !== false ? '<span class="agent-tools-badge" title="联网搜索/网页读取/计算器/时间查询">🔧 工具</span>' : ''}<button type="button" id="exitAgentBtn" class="agent-exit-btn">退出智能体</button>`;
      banner.classList.remove("hidden");
      $("#exitAgentBtn")?.addEventListener("click", exitAgent);
    }
    // 智能体会话:隐藏任务模式选择条(智能体已确定任务类型,无需再选)
    if (taskStrip) taskStrip.classList.add("hidden");
  } else {
    state.selectedAgent = null;
    state.activeAgentId = null;
    if (banner) { banner.classList.add("hidden"); banner.innerHTML = ""; }
    // 普通会话:恢复任务模式选择条
    if (taskStrip) taskStrip.classList.remove("hidden");
  }
  closeAgentPreview();
}

// ===== 智能体右侧 Canvas 侧边栏 =====
// 语言分类常量
const WEB_LANGS = ["html", "htm", "css", "js", "javascript"];
const RUNNABLE_LANGS = ["python", "py", "python3", "javascript", "js", "node", "typescript", "ts", "c", "cpp", "java", "go", "rust", "rs", "ruby", "rb", "php", "bash", "sh", "shell", "sql", "csharp", "cs", "kotlin", "kt", "swift", "scala"];
const LANG_EXTENSIONS = {
  python: "py", py: "py", python3: "py", javascript: "js", js: "js", node: "js",
  typescript: "ts", ts: "ts", c: "c", cpp: "cpp", "c++": "cpp", java: "java",
  go: "go", rust: "rs", rs: "rs", ruby: "rb", rb: "rb", php: "php",
  bash: "sh", sh: "sh", shell: "sh", sql: "sql", csharp: "cs", "c#": "cs", cs: "cs",
  html: "html", htm: "html", css: "css", kotlin: "kt", kt: "kt", swift: "swift", scala: "scala",
};

// 从文本中提取所有 ``` 代码块,返回 { lang, code }[]
function extractCodeBlocks(text) {
  const blocks = [];
  const regex = /```(\w*)\n?([\s\S]*?)```/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    blocks.push({ lang: (m[1] || "").toLowerCase(), code: m[2].replace(/\n$/, "") });
  }
  return blocks;
}

// 取主要代码块(最后一个,通常是最终答案)
function getPrimaryBlock(blocks) {
  if (!blocks.length) return null;
  return blocks[blocks.length - 1];
}

// 判断是否为网页代码(HTML/CSS/JS 组合)
function isWebCode(block) {
  if (!block) return false;
  return WEB_LANGS.includes(block.lang) || (!block.lang && /<[a-z!][\s\S]*>/i.test(block.code));
}

// 把 HTML/CSS/JS 代码块组合成可运行的完整 HTML 文档
function buildRunnableHtml(blocks) {
  let html = "", css = "", js = "";
  for (const b of blocks) {
    if (b.lang === "html" || b.lang === "htm" || (!b.lang && /<[a-z!][\s\S]*>/i.test(b.code))) html += b.code + "\n";
    else if (b.lang === "css") css += b.code + "\n";
    else if (b.lang === "js" || b.lang === "javascript") js += b.code + "\n";
  }
  if (!html && !css && !js) return null;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:system-ui,sans-serif;margin:8px;}</style><style>${css}</style></head><body>${html}<script>try{${js}}catch(e){document.body.insertAdjacentHTML('beforeend','<pre style=color:red>'+e+'</pre>')}<\/script></body></html>`;
}

// 打开右侧 Canvas 侧边栏
function openAgentPreview(messageIdx) {
  const conv = findConversation(state.activeConversationId);
  const agent = conv?.agentId ? state.agents.find((a) => a.id === conv.agentId) : null;
  const msg = state.chatMessages[messageIdx];
  if (!msg) return;
  const isWebTask = msg.taskMode === "webpage";
  if (!agent && !isWebTask) return;

  const panel = $("#agentPreviewPanel");
  const body = $("#agentPreviewBody");
  const runBtn = $("#agentPreviewRun");
  const downloadBtn = $("#agentPreviewDownload");
  const codeTab = panel.querySelector('.agent-preview-tab[data-tab="code"]');
  const previewTab = panel.querySelector('.agent-preview-tab[data-tab="preview"]');
  const consoleTab = panel.querySelector('.agent-preview-tab[data-tab="console"]');
  const isCode = isWebTask || agent?.name === "代码助手";

  state.previewMessageIdx = messageIdx;

  if (isCode) {
    const blocks = extractCodeBlocks(msg.content);
    const block = getPrimaryBlock(blocks);
    state.previewBlock = block;
    state.previewBlocks = blocks;
    const webCode = block && isWebCode(block);
    state.previewRunnable = webCode ? buildRunnableHtml(blocks) : null;
    state.previewDownloadType = block ? "code" : "";
    downloadBtn.title = "下载代码";
    downloadBtn.setAttribute("aria-label", "下载代码");

    // 代码 tab 始终显示;网页代码 → 预览 tab(隐藏控制台);非网页代码 → 控制台 tab(隐藏预览)
    codeTab.classList.remove("hidden");
    downloadBtn.classList.remove("hidden");
    if (webCode) {
      // 网页代码:代码 + 预览,不需要运行按钮(预览直接渲染)
      previewTab.classList.remove("hidden");
      consoleTab.classList.add("hidden");
      runBtn.classList.add("hidden");
    } else {
      // 非网页代码:代码 + 控制台,需要运行按钮
      previewTab.classList.add("hidden");
      consoleTab.classList.remove("hidden");
      runBtn.classList.remove("hidden");
    }

    if (block) {
      switchPreviewTab("code");
    } else {
      codeTab.classList.add("hidden");
      consoleTab.classList.add("hidden");
      previewTab.classList.add("hidden");
      runBtn.classList.add("hidden");
      downloadBtn.classList.add("hidden");
      body.className = "agent-preview-body";
      body.innerHTML = renderPreviewEmpty();
    }
  } else {
    // 文案/翻译:隐藏所有代码相关 tab,纯文本阅读视图
    state.previewBlock = null;
    state.previewBlocks = [];
    state.previewRunnable = null;
    state.previewDownloadType = "docx";
    codeTab.classList.add("hidden");
    previewTab.classList.add("hidden");
    consoleTab.classList.add("hidden");
    runBtn.classList.add("hidden");
    downloadBtn.classList.remove("hidden");
    downloadBtn.title = "下载 Word 文档";
    downloadBtn.setAttribute("aria-label", "下载 Word 文档");
    body.className = "agent-preview-body preview-text";
    body.textContent = msg.content;
  }
  panel.classList.remove("hidden");
  $("#customerApp")?.classList.add("mobile-preview-open");
  if (typeof syncMobileOverlayLock === "function") syncMobileOverlayLock();
}

// 切换 代码 / 预览 / 控制台 tab
function switchPreviewTab(tab) {
  const panel = $("#agentPreviewPanel");
  const body = $("#agentPreviewBody");
  if (!panel || !body) return;

  panel.querySelectorAll(".agent-preview-tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tab === tab),
  );

  if (tab === "code") {
    const block = state.previewBlock;
    if (!block) return;
    body.className = "agent-preview-body view-code";
    body.innerHTML = `
      <textarea id="agentPreviewTextarea" spellcheck="false" autocomplete="off">${escapeHtml(block.code)}</textarea>
      <div class="agent-preview-code-toolbar">
        <span class="agent-preview-code-lang">${escapeHtml(block.lang || "text")}</span>
      </div>`;
  } else if (tab === "preview") {
    if (state.previewRunnable) {
      body.className = "agent-preview-body preview-code";
      body.innerHTML = `<iframe sandbox="allow-scripts" title="代码预览"></iframe>`;
      body.querySelector("iframe").srcdoc = state.previewRunnable;
    } else {
      body.className = "agent-preview-body";
      body.innerHTML = renderPreviewEmpty();
    }
  } else if (tab === "console") {
    body.className = "agent-preview-body view-console";
    body.innerHTML = `<div class="agent-preview-console"><div class="console-info">点击「运行」按钮执行代码,结果将显示在这里。</div></div>`;
  }
}

// 运行代码
async function runCode() {
  const block = state.previewBlock;
  if (!block) return;
  const textarea = $("#agentPreviewTextarea");
  const code = textarea ? textarea.value : block.code;
  const lang = block.lang || "";
  const panel = $("#agentPreviewPanel");
  const body = $("#agentPreviewBody");
  const consoleTab = panel.querySelector('.agent-preview-tab[data-tab="console"]');

  // 切到控制台 tab
  consoleTab.classList.remove("hidden");
  switchPreviewTab("console");
  body.querySelector(".agent-preview-console").innerHTML = `<div class="console-running">⏳ 运行中...</div>`;

  if (isWebCode(block)) {
    // 网页代码:在 iframe 中运行并捕获 console.log
    const html = buildRunnableHtml([{ lang: "html", code: code }, ...state.previewBlocks.filter(b => b !== block)]);
    const captureHtml = html.replace("</body>", `<script>
      (function(){
        var orig={log:console.log,error:console.error,warn:console.warn};
        ['log','error','warn'].forEach(function(k){
          console[k]=function(){orig[k].apply(console,arguments);
            var msg=Array.prototype.map.call(arguments,function(a){return typeof a==='object'?JSON.stringify(a):String(a)}).join(' ');
            parent.postMessage({__console:true,level:k,text:msg},'*');
          };
        });
        window.onerror=function(m,s,l,c,e){parent.postMessage({__console:true,level:'error',text:m+' ('+l+':'+c+')'},'*')};
      })();
    <\/script></body>`);
    // 先渲染预览 iframe,再监听 message
    switchPreviewTab("preview");
    body.innerHTML = `<iframe sandbox="allow-scripts" id="agentPreviewFrame" title="代码预览"></iframe>`;
    const frame = body.querySelector("#agentPreviewFrame");
    let consoleOutput = "";
    const msgHandler = (e) => {
      if (e.data?.__console) {
        consoleOutput += `\n[${e.data.level}] ${e.data.text}`;
        // 同时更新控制台 tab
        const consoleBody = $("#agentPreviewBody");
        // 切回控制台显示输出
      }
    };
    window.addEventListener("message", msgHandler);
    frame.srcdoc = captureHtml;
    // 切回控制台显示捕获的输出
    setTimeout(() => {
      window.removeEventListener("message", msgHandler);
      switchPreviewTab("console");
      const conBody = $("#agentPreviewBody");
      conBody.querySelector(".agent-preview-console").innerHTML =
        `<div class="console-info">▶ 网页代码已运行(见预览 tab)</div>` +
        (consoleOutput ? `<div class="console-stdout">${escapeHtml(consoleOutput.trim())}</div>` : `<div class="console-empty">(无 console 输出)</div>`);
    }, 500);
    return;
  }

  // 非网页代码:调用 /api/customer/run-code
  if (!RUNNABLE_LANGS.includes(lang)) {
    body.querySelector(".agent-preview-console").innerHTML = `<div class="console-error">不支持运行 ${escapeHtml(lang || "该")} 语言</div>`;
    return;
  }
  try {
    const resp = await fetch("/api/customer/run-code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: lang, sourceCode: code }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      body.querySelector(".agent-preview-console").innerHTML = `<div class="console-error">运行失败: ${escapeHtml(data.error || "未知错误")}</div>`;
      return;
    }
    body.querySelector(".agent-preview-console").innerHTML = renderConsoleOutput(data);
  } catch (err) {
    body.querySelector(".agent-preview-console").innerHTML = `<div class="console-error">请求失败: ${escapeHtml(err.message)}</div>`;
  }
}

// 控制台输出渲染
function renderConsoleOutput(data) {
  const parts = [];
  const status = data.status?.description || "";
  if (data.compile_output) parts.push(`<div class="console-compile">${escapeHtml(data.compile_output)}</div>`);
  if (data.stdout) parts.push(`<div class="console-stdout">${escapeHtml(data.stdout)}</div>`);
  if (data.stderr) parts.push(`<div class="console-stderr">${escapeHtml(data.stderr)}</div>`);
  if (data.message) parts.push(`<div class="console-error">${escapeHtml(data.message)}</div>`);
  if (data.status?.id && data.status.id !== 3) parts.push(`<div class="console-error">状态: ${escapeHtml(status)}</div>`);
  if (!parts.length) parts.push(`<div class="console-empty">(无输出,退出码 ${data.status?.id ?? "?"})</div>`);
  else if (data.status?.id === 3) parts.unshift(`<div class="console-info">✓ 运行完成</div>`);
  return parts.join("");
}

// 下载代码
function downloadCode() {
  const block = state.previewBlock;
  if (!block) return;
  const textarea = $("#agentPreviewTextarea");
  const code = textarea ? textarea.value : block.code;
  const ext = LANG_EXTENSIONS[block.lang] || "txt";
  const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `code.${ext}`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// 阅读视图下载:代码视图导出源码,文案/翻译等纯文本视图生成可编辑 Word 文档。
function downloadAgentPreview() {
  const downloadBtn = $("#agentPreviewDownload");
  if (!downloadBtn) return;
  if (state.previewDownloadType === "docx" && state.previewMessageIdx != null) {
    return downloadChatArtifact("docx", state.previewMessageIdx, downloadBtn);
  }
  downloadCode();
}

// 空状态
function renderPreviewEmpty() {
  return `<div class="agent-preview-empty">
    <svg viewBox="0 0 24 24" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
    <p style="margin:0;font-size:14px">未检测到代码块</p>
  </div>`;
}

function closeAgentPreview() {
  const panel = $("#agentPreviewPanel");
  if (!panel) return;
  panel.classList.add("hidden");
  $("#customerApp")?.classList.remove("mobile-preview-open");
  if (typeof syncMobileOverlayLock === "function") syncMobileOverlayLock();
  const body = $("#agentPreviewBody");
  if (body) body.innerHTML = "";
  state.previewMessageIdx = null;
  state.previewBlock = null;
  state.previewBlocks = [];
  state.previewRunnable = null;
  state.previewDownloadType = "";
}

function refreshAgentPreview() {
  if (state.previewMessageIdx == null) return;
  openAgentPreview(state.previewMessageIdx);
}

// 加载管理后台智能体列表(全部,含草稿/下线)
async function loadAdminAgents() {
  try {
    const { agents, categories } = await request("/api/agents");
    state.adminAgents = agents || [];
    state.agentCategories = categories || [];
    renderAgentMgr();
    // 填充分类下拉
    const sel = $("#agentCategorySelect");
    if (sel) sel.innerHTML = state.agentCategories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("") + '<option value="其他">其他</option>';
  } catch (e) { console.log("loadAdminAgents err:", e.message); }
}

// 渲染管理后台智能体列表
function renderAgentMgr() {
  const wrap = $("#agentMgrTable");
  if (!wrap) return;
  if (!state.adminAgents.length) { wrap.innerHTML = '<p class="muted" style="padding:20px">还没有智能体,点击右上角「新建智能体」创建。</p>'; return; }
  wrap.innerHTML = `<table class="admin-table"><thead><tr><th>头像</th><th>名称</th><th>分类</th><th>状态</th><th>模型</th><th>使用次数</th><th>操作</th></tr></thead><tbody>
    ${state.adminAgents.map((a) => `<tr>
      <td style="font-size:20px">${escapeHtml(a.avatar || "🤖")}</td>
      <td><strong>${escapeHtml(a.name)}</strong><br><small class="muted">${escapeHtml((a.description||"").slice(0,40))}</small></td>
      <td>${escapeHtml(a.category || "-")}</td>
      <td><span class="agent-status agent-status-${escapeHtml(a.status)}">${a.status === "published" ? "已发布" : a.status === "draft" ? "草稿" : "已下线"}</span></td>
      <td>${escapeHtml(a.model || "默认")}</td>
      <td>${a.usageCount || 0}</td>
      <td class="agent-actions">
        <button type="button" class="link-btn" data-edit="${escapeHtml(a.id)}">编辑</button>
        <button type="button" class="link-btn" data-toggle="${escapeHtml(a.id)}">${a.status === "published" ? "下线" : "发布"}</button>
        <button type="button" class="link-btn danger" data-del="${escapeHtml(a.id)}">删除</button>
      </td>
    </tr>`).join("")}
  </tbody></table>`;
  // 绑定操作按钮
  wrap.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => openAgentEditor(b.dataset.edit)));
  wrap.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", () => toggleAgentStatus(b.dataset.toggle)));
  wrap.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => deleteAgent(b.dataset.del)));
}

// 打开智能体编辑器(新建或编辑)
function openAgentEditor(agentId) {
  const overlay = $("#agentEditOverlay");
  const form = $("#agentEditForm");
  const title = $("#agentEditTitle");
  // 填充模型下拉(用 state.chatModels 或 state.modelPricing)
  const modelSel = $("#agentModelSelect");
  const models = (state.chatModels?.length ? state.chatModels : state.modelPricing.map((m) => m.model_name)).filter(Boolean);
  modelSel.innerHTML = '<option value="">默认(用户选择)</option>' + models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join("");
  // 填充知识库下拉(供智能体绑定)
  const kbSel = $("#agentKbSelect");
  if (kbSel) {
    kbSel.innerHTML = '<option value="">不绑定</option>' + (state.adminKnowledgeBases || []).map((kb) => `<option value="${escapeHtml(kb.id)}">${escapeHtml(kb.name)}</option>`).join("");
  }
  if (agentId) {
    const a = state.adminAgents.find((x) => x.id === agentId);
    if (!a) return;
    title.textContent = "编辑智能体";
    form.id.value = a.id;
    form.name.value = a.name;
    form.avatar.value = a.avatar || "";
    form.category.value = a.category;
    form.status.value = a.status;
    form.model.value = a.model || "";
    form.temperature.value = a.temperature ?? "";
    form.enableTools.checked = a.enableTools !== false;
    if (form.knowledgeBaseId) form.knowledgeBaseId.value = a.knowledgeBaseId || "";
    form.description.value = a.description || "";
    form.welcomeMessage.value = a.welcomeMessage || "";
    form.systemPrompt.value = a.systemPrompt || "";
  } else {
    title.textContent = "新建智能体";
    form.reset();
    form.id.value = "";
  }
  overlay.style.display = "flex";
}

// ===== 知识库管理(后台) =====
async function loadAdminKnowledgeBases() {
  try {
    const data = await request("/api/knowledge-bases");
    state.adminKnowledgeBases = data.knowledgeBases || [];
    state.kbEmbeddingReady = data.embeddingReady;
    state.kbEmbeddingModel = data.embeddingModel;
    renderKbMgrTable();
    renderKbEmbeddingStatus();
  } catch (e) { console.log("loadAdminKnowledgeBases err:", e.message); }
}

function renderKbEmbeddingStatus() {
  const el = $("#kbEmbeddingStatus");
  if (!el) return;
  if (state.kbEmbeddingReady) {
    el.className = "kb-status-badge ready";
    el.textContent = `✓ 语义检索(${state.kbEmbeddingModel || "bge-m3"})`;
  } else {
    el.className = "kb-status-badge notready";
    el.textContent = "⚠ 关键词模式(未配 embedding)";
  }
}

function renderKbMgrTable() {
  const box = $("#kbMgrTable");
  if (!box) return;
  const kbs = state.adminKnowledgeBases || [];
  if (!kbs.length) {
    box.innerHTML = '<p style="color:#94a3b8;text-align:center;padding:40px">还没有知识库,点击「新建知识库」创建第一个</p>';
    return;
  }
  box.innerHTML = kbs.map((kb) => `
    <div class="kb-mgr-card">
      <div>
        <div class="kb-name">${escapeHtml(kb.name)}</div>
        <div class="kb-desc">${escapeHtml(kb.description || "无简介")}</div>
        <div class="kb-stats">📄 ${kb.documentCount || 0} 文档 · ${kb.chunkCount || 0} 分块</div>
      </div>
      <div class="kb-mgr-actions">
        <button type="button" class="secondary" data-kb-docs="${escapeHtml(kb.id)}">文档管理</button>
        <button type="button" class="secondary" data-kb-edit="${escapeHtml(kb.id)}">编辑</button>
        <button type="button" data-kb-del="${escapeHtml(kb.id)}">删除</button>
      </div>
    </div>`).join("");
  box.querySelectorAll("[data-kb-edit]").forEach((b) => b.addEventListener("click", () => openKbEditor(b.dataset.kbEdit)));
  box.querySelectorAll("[data-kb-del]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("删除知识库会同时删除所有文档和向量,确定?")) return;
    await request(`/api/knowledge-bases/${b.dataset.kbDel}`, { method: "DELETE" });
    await loadAdminKnowledgeBases();
    toast("知识库已删除");
  }));
  box.querySelectorAll("[data-kb-docs]").forEach((b) => b.addEventListener("click", () => openKbDocs(b.dataset.kbDocs)));
}

function openKbEditor(kbId) {
  const overlay = $("#kbEditOverlay");
  const form = $("#kbEditForm");
  const title = $("#kbEditTitle");
  // 填充智能体绑定下拉(供 agent 编辑时用)
  if (kbId) {
    const kb = state.adminKnowledgeBases.find((x) => x.id === kbId);
    if (!kb) return;
    title.textContent = "编辑知识库";
    form.id.value = kb.id;
    form.name.value = kb.name;
    form.description.value = kb.description || "";
  } else {
    title.textContent = "新建知识库";
    form.reset();
    form.id.value = "";
  }
  overlay.style.display = "flex";
}

async function openKbDocs(kbId) {
  const kb = state.adminKnowledgeBases.find((x) => x.id === kbId);
  if (!kb) return;
  state.activeKbId = kbId;
  $("#kbDocsTitle").textContent = `知识库:${kb.name}`;
  $("#kbDocsOverlay").style.display = "flex";
  await loadKbDocuments(kbId);
}

async function loadKbDocuments(kbId) {
  try {
    const data = await request(`/api/knowledge-bases/${kbId}/documents`);
    const docs = data.documents || [];
    const box = $("#kbDocsList");
    if (!docs.length) {
      box.innerHTML = '<p style="color:#94a3b8;text-align:center;padding:20px">还没有文档,上传第一个文档开始构建知识库</p>';
      return;
    }
    box.innerHTML = docs.map((d) => `
      <div class="kb-doc-item">
        <span>📄</span>
        <div class="kb-doc-name">${escapeHtml(d.filename)}</div>
        <span class="kb-doc-meta">${d.chunk_count} 块 · ${formatKbSize(d.file_size)}</span>
        <span class="kb-doc-status ${escapeHtml(d.status)}">${escapeHtml(kbDocStatusLabel(d.status))}</span>
        ${d.error_msg ? `<span title="${escapeHtml(d.error_msg)}" style="color:#dc2626">!</span>` : ""}
      </div>`).join("");
  } catch (e) { console.log("loadKbDocuments err:", e.message); }
}

function kbDocStatusLabel(s) {
  return { ready: "✓ 就绪", processing: "处理中", failed: "失败", pending: "等待" }[s] || s;
}
function formatKbSize(bytes) {
  if (!bytes) return "0";
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + "KB";
  return (bytes / 1048576).toFixed(1) + "MB";
}

async function handleKbFileUpload(event) {
  const file = event.target.files?.[0];
  if (!file || !state.activeKbId) return;
  const prog = $("#kbUploadProgress");
  prog.classList.remove("hidden", "error");
  prog.textContent = `正在解析 ${file.name}...`;
  try {
    // 客户端解析文档为纯文本(复用 vendor 库)
    const text = await extractDocumentText(file);
    prog.textContent = `解析完成(${text.length} 字符),正在分块和向量化...`;
    const result = await request(`/api/knowledge-bases/${state.activeKbId}/ingest`, {
      method: "POST",
      body: JSON.stringify({ text, filename: file.name }),
    });
    prog.textContent = `✓ 上传成功:${result.chunkCount} 个分块${result.embedded ? `(已向量化 ${result.embedded})` : "(关键词模式)"}`;
    await loadKbDocuments(state.activeKbId);
    await loadAdminKnowledgeBases();
    toast("文档已加入知识库");
  } catch (e) {
    prog.classList.add("error");
    prog.textContent = `✗ 处理失败:${e.message}`;
  }
  event.target.value = "";  // 允许重复上传同一文件
}

/**
 * 客户端文档解析:用 vendor 库把 File 转纯文本。
 * 复用已有的 mammoth/pdf.js/xlsx 加载逻辑。
 */
async function extractDocumentText(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".txt") || name.endsWith(".md")) {
    return await file.text();
  }
  if (name.endsWith(".pdf")) {
    // 复用已有的 PDF 解析(2559 行附近的 pdfjs 调用)
    if (typeof pdfjs === "undefined") throw new Error("PDF 解析库未加载");
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    let text = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map((it) => it.str).join(" ") + "\n\n";
    }
    return text;
  }
  if (name.endsWith(".docx")) {
    if (typeof mammoth === "undefined") throw new Error("Word 解析库未加载");
    const arrayBuffer = await file.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer });
    return result.value || "";
  }
  if (name.endsWith(".xlsx") || name.endsWith(".csv")) {
    if (typeof XLSX === "undefined") throw new Error("Excel 解析库未加载");
    const data = await file.arrayBuffer();
    const wb = XLSX.read(data, { type: "array" });
    let text = "";
    for (const sheetName of wb.SheetNames) {
      text += XLSX.utils.sheet_to_csv(wb.Sheets[sheetName]) + "\n\n";
    }
    return text;
  }
  throw new Error(`不支持的文件格式:${file.name}`);
}

async function toggleAgentStatus(agentId) {
  const a = state.adminAgents.find((x) => x.id === agentId);
  if (!a) return;
  const newStatus = a.status === "published" ? "offline" : "published";
  await request("/api/agents/" + agentId, { method: "PUT", body: JSON.stringify({ ...a, status: newStatus }) });
  await loadAdminAgents();
  toast(`${newStatus === "published" ? "已发布" : "已下线"}: ${a.name}`);
}

async function deleteAgent(agentId) {
  const a = state.adminAgents.find((x) => x.id === agentId);
  if (!a || !confirm(`确定删除智能体「${a.name}」?`)) return;
  await request("/api/agents/" + agentId, { method: "DELETE" });
  await loadAdminAgents();
  toast("已删除");
}

// Seedance 视频模型（仅通过 Ark 兼容 /api/v3 视频接口提供，不在对话模型价格表中）。
// 价格与 docs.html#seedance-video 计费表一致；这里只做展示，计费以后端为准。
const SEEDANCE_SQUARE_MODELS = [
  // Temporary: legacy official 2.0 (doubao-seedance-2.0) and Fast/Mini stay hidden.
  { id: "doubao-seedance-2-0-260128", name: "Seedance 2.0", sub: "260128", duration: "4–15 秒", resolutions: "480p / 720p / 1080p", prices: { std: 46, hd: 51, uhd: 26, videoInputStd: 28, videoInputHd: 31, videoInputUhd: 16 } },
  { id: "doubao-seedance-2-5-260628", name: "Seedance 2.5", sub: "260628", duration: "4–30 秒", resolutions: "480p / 720p / 1080p", prices: { std: 70, hd: 77, videoInputStd: 42, videoInputHd: 46 } },
  { id: "doubao-seedance-2.0-adv", name: "Seedance 2.0 画质增强版", sub: "画质增强", duration: "4–15 秒", resolutions: "480p / 720p / 1080p", prices: { std: 46, hd: 51, videoInputStd: 28, videoInputHd: 31 } },
  { id: "doubao-seedance-2.5-adv", name: "Seedance 2.5 画质增强版", sub: "画质增强", duration: "4–30 秒", resolutions: "480p / 720p / 1080p", prices: { std: 70, hd: 77, videoInputStd: 42, videoInputHd: 46 } },
];
const SEEDANCE_SQUARE_FEATURES = ["文生视频", "图生视频", "参考视频/音频", "可选生成声音"];

function seedanceSquarePrices(model) {
  const p = model.prices;
  if (Array.isArray(p)) return { std: p[0], hd: p[1], videoInputStd: p[2], videoInputHd: p[3] };
  return p || {};
}

function seedanceSquareMinPrice(model) {
  const p = seedanceSquarePrices(model);
  const keys = ["std", "hd", "videoInputStd", "videoInputHd"];
  if (/4k/i.test(String(model.resolutions || ""))) keys.push("uhd", "videoInputUhd");
  const values = keys
    .map((key) => Number(p[key]))
    .filter((value) => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : 0;
}

function seedanceSquarePriceGrid(model) {
  const p = seedanceSquarePrices(model);
  const cols = [{ key: "std", vi: "videoInputStd", label: "480p/720p" }];
  if (p.hd != null) cols.push({ key: "hd", vi: "videoInputHd", label: "1080p" });
  if (p.uhd != null && /4k/i.test(String(model.resolutions || ""))) cols.push({ key: "uhd", vi: "videoInputUhd", label: "4k" });
  const heads = cols.map((col) => `<span class="sd-ph">${escapeHtml(col.label)}</span>`).join("");
  const noRef = cols.map((col) => `<b>¥${p[col.key]}</b>`).join("");
  const withRef = cols.map((col) => `<b>¥${p[col.vi]}</b>`).join("");
  const colClass = cols.length === 1 ? " sd-cols-1" : cols.length >= 3 ? " sd-cols-3" : "";
  return `<div class="sd-price${colClass}">
            <span></span>${heads}
            <span class="sd-pl">无视频输入</span>${noRef}
            <span class="sd-pl">含视频输入</span>${withRef}
          </div>`;
}

function seedanceSquareSection(q) {
  const list = SEEDANCE_SQUARE_MODELS.filter((m) => !q
    || m.id.includes(q) || m.name.toLowerCase().includes(q) || "seedance 视频 字节跳动 豆包".includes(q));
  if (!list.length) return { html: "", count: 0 };
  const feats = SEEDANCE_SQUARE_FEATURES.map((f) => `<span class="sd-chip">${escapeHtml(f)}</span>`).join("");
  const cards = list.map((m) => `
    <article class="sd-card" tabindex="0" aria-expanded="false" aria-label="${escapeHtml(m.name)}，悬停或回车展开详情">
      <div class="sd-inner">
        <header class="sd-top">
          <img class="sd-logo" src="${vendorIcons.Seedance || vendorIcons.Other}" alt="Seedance" onerror="this.onerror=null;this.src='/assets/vendor-other.svg';" />
          <span class="sd-vendor">字节跳动 · Seedance</span>
          <span class="sd-type">视频生成</span>
          <span class="sd-caret" aria-hidden="true">▾</span>
        </header>
        <div class="sd-name">${escapeHtml(m.name)}</div>
        <div class="sd-id"><code>${escapeHtml(m.id)}</code><button type="button" class="sd-copy" data-sd-copy="${escapeHtml(m.id)}">复制</button></div>
        <div class="sd-min">¥${seedanceSquareMinPrice(m)} 起 <span>/ 百万 token</span></div>
        <div class="sd-more"><div class="sd-more-in">
          <div class="sd-feats">${feats}</div>
          ${m.duration || m.resolutions ? `<div class="sd-unit">时长 ${escapeHtml(m.duration || "")}　分辨率 ${escapeHtml(m.resolutions || "")}</div>` : ""}
          ${seedanceSquarePriceGrid(m)}
          <div class="sd-unit">单位：元 / 百万 token，按实际用量结算，失败全额退款</div>
          <div class="sd-actions"><a class="sd-btn" href="/docs.html#seedance-video" target="_blank" rel="noopener">接入文档</a></div>
        </div></div>
      </div>
    </article>`).join("");
  return {
    count: list.length,
    html: `<section class="sd-section"><div class="sd-section-head"><h3>视频生成 · Seedance</h3><span>通过 API 调用：POST /api/v3/contents/generations/tasks</span></div><div class="sd-grid">${cards}</div></section>`,
  };
}

function wireSeedanceCopy(grid) {
  if (grid._sdWired) return;
  grid._sdWired = true;
  const sdMeasure = () => {
    const sec = grid.querySelector(".sd-section");
    if (!sec) return;
    let extra = 0;
    grid.querySelectorAll(".sd-card").forEach((card) => {
      const inner = card.querySelector(".sd-inner"), more = card.querySelector(".sd-more"), mi = card.querySelector(".sd-more-in");
      if (!inner || !more || !mi) return;
      const full = inner.offsetHeight - more.offsetHeight + mi.scrollHeight;
      extra = Math.max(extra, full - card.offsetHeight + 4);
    });
    sec.style.setProperty("--sd-extra", Math.max(0, Math.ceil(extra)) + "px");
  };
  grid.addEventListener("mouseover", sdMeasure, true);
  grid.addEventListener("focusin", sdMeasure, true);
  grid.addEventListener("touchstart", sdMeasure, { capture: true, passive: true });
  window.addEventListener("resize", sdMeasure);
  const sdSet = (card, open) => { card.classList.toggle("sd-open", open); card.setAttribute("aria-expanded", open ? "true" : "false"); };
  grid.addEventListener("mouseover", (e) => { const card = e.target.closest && e.target.closest(".sd-card"); if (card && !card.classList.contains("sd-open")) card.setAttribute("aria-expanded", "true"); });
  grid.addEventListener("mouseout", (e) => { const card = e.target.closest && e.target.closest(".sd-card"); if (card && !card.contains(e.relatedTarget) && !card.classList.contains("sd-open") && !card.contains(document.activeElement)) card.setAttribute("aria-expanded", "false"); });
  grid.addEventListener("focusin", (e) => { const card = e.target.closest && e.target.closest(".sd-card"); if (card) card.setAttribute("aria-expanded", "true"); });
  grid.addEventListener("focusout", (e) => { const card = e.target.closest && e.target.closest(".sd-card"); if (card && !card.contains(e.relatedTarget)) sdSet(card, false); });
  grid.addEventListener("keydown", (e) => {
    const card = e.target.closest && e.target.closest(".sd-card");
    if (!card) return;
    if (e.key === "Escape") { sdSet(card, false); card.classList.add("sd-shut"); card.blur(); }
    else if ((e.key === "Enter" || e.key === " ") && e.target === card) { e.preventDefault(); card.classList.remove("sd-shut"); sdSet(card, !card.classList.contains("sd-open")); }
  });
  grid.addEventListener("mouseleave", () => grid.querySelectorAll(".sd-card.sd-shut").forEach((c) => c.classList.remove("sd-shut")), true);
  grid.addEventListener("click", (e) => {
    const card = e.target.closest && e.target.closest(".sd-card");
    if (card && !(e.target.closest("[data-sd-copy]") || e.target.closest(".sd-btn"))) {
      if (window.matchMedia && window.matchMedia("(hover: none)").matches) {
        const open = !card.classList.contains("sd-open");
        grid.querySelectorAll(".sd-card.sd-open").forEach((c) => c !== card && sdSet(c, false));
        sdSet(card, open);
      }
      return;
    }
    const btn = e.target.closest && e.target.closest("[data-sd-copy]");
    if (!btn) return;
    e.stopPropagation();
    e.preventDefault();
    const text = btn.dataset.sdCopy;
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast("模型 ID 已复制")).catch(() => toast("复制失败"));
  });
}

function renderModelSquare() {
  const grid = $("#modelSquareGrid");
  if (!grid) return;
  const q = ($("#modelSquareSearch")?.value || "").trim().toLowerCase();
  // 价格接口仍可能返回 New API 中残留的旧对话模型；模型广场只显示
  // 客户侧实际可用的对话模型。当前没有对外开放对话模型，Seedance
  // 由下方专用卡片区展示，避免旧 Qwen/DeepSeek/Kimi 等重新出现。
  const availableChatModels = new Set(state.chatModels || []);
  const seedanceSquareIds = new Set(SEEDANCE_SQUARE_MODELS.map((m) => m.id));
  const isSeedancePlazaModel = (name) => {
    const raw = String(name || "").trim();
    const id = raw.startsWith("totas/") ? raw.slice("totas/".length) : raw;
    return /seedance/i.test(id) || seedanceSquareIds.has(raw) || seedanceSquareIds.has(id);
  };
  // Seedance 只走上方专用卡片，避免和下方通用媒体卡重复。
  let models = state.modelPricing.filter((m) => availableChatModels.has(m.model_name) && !isSeedancePlazaModel(m.model_name));
  if (q) models = models.filter((m) => {
    const name = String(m.model_name).toLowerCase();
    return name.includes(q)
      || shortModelName(m.model_name).toLowerCase().includes(q)
      || chatModelDisplayName(m.model_name).toLowerCase().includes(q);
  });
  wireSeedanceCopy(grid);
  const sd = seedanceSquareSection(q);
  if (!models.length) {
    grid.innerHTML = sd.html || `<div class="ms-loading">暂无模型</div>`;
    const sm = $("#msStatModels"), sv = $("#msStatVendors");
    if (sm) sm.textContent = sd.count;
    if (sv) sv.textContent = sd.count ? 1 : 0;
    return;
  }
  // 不分组:全部模型统一铺成一个网格,按厂商+简化名排序
  const sorted = [...models].sort((a, b) => {
    const va = modelVendor(a.model_name), vb = modelVendor(b.model_name);
    if (va !== vb) return va.localeCompare(vb);
    // 同厂商内按简化名排序(glm-5 < glm-5.1 < glm-5.2),保证版本号顺序正确;
    // 简化名相同时(如 GLM-5.2 与 z-ai/glm-5.2)按原始名次级排序,让 z-ai/ 在后(便于去重保留)
    const sa = shortModelName(a.model_name), sb = shortModelName(b.model_name);
    return sa !== sb ? sa.localeCompare(sb, undefined, { numeric: true }) : String(a.model_name).localeCompare(String(b.model_name));
  });
  // 去重:不同原始名经 shortModelName 简化后可能撞名(如 GLM-5.2 与 z-ai/glm-5.2 都成 glm-5.2)。
  // 排序后保留靠后的(即 z-ai/glm-5.2),跳过靠前的(即 GLM-5.2),避免广场出现两张同名卡片。
  const deduped = [];
  const seenShort = new Set();
  for (const m of sorted) {
    const s = modelSquareKey(m.model_name);
    if (seenShort.has(s)) continue;
    seenShort.add(s);
    deduped.push(m);
  }
  const cards = deduped
    .map((m) => {
      const v = modelVendor(m.model_name);
      const mediaKind = String(m.media_kind || m.mediaKind || "").toLowerCase();
      const isMedia = mediaKind === "image" || mediaKind === "video";
      if (isMedia) {
        const taskLabel = mediaKind === "image" ? "图片任务" : "视频任务";
        const description = m.desc || (mediaKind === "image"
          ? "使用当前图片模型生成图片，支持文字描述与公开参考图。"
          : "使用 Seedance 生成视频，支持文生视频。");
        const mediaDate = m.date || "2026-06-13";
        const features = (m.features || [])
          .map((f) => `<span class="ms-feat-chip">${escapeHtml(f)}</span>`)
          .join("");
        return `
          <article class="ms-card ms-card-media ms-card-media-${mediaKind}" tabindex="0" aria-label="${escapeHtml(chatModelDisplayName(m.model_name))} 价格与详情">
            <header class="ms-card-top">
              <img class="ms-logo" src="${vendorIcons[v] || vendorIcons.Other}" alt="${escapeHtml(v)}" onerror="this.onerror=null;this.src='/assets/vendor-other.svg';" />
              <span class="ms-vendor">${escapeHtml(v)}</span>
              <span class="ms-type">${escapeHtml(m.type || taskLabel)}</span>
            </header>
            <div class="ms-id" title="${escapeHtml(m.model_name)}">${escapeHtml(chatModelDisplayName(m.model_name))}</div>
            <div class="ms-date ms-media-date">📅 发布时间 ${escapeHtml(mediaDate)}</div>
            <div class="ms-media-meta">
              <div class="ms-media-price-stack">
                <span class="ms-media-price" title="${escapeHtml(m.pricing_reference_label || "平台参考价")}">${escapeHtml(m.pricing_label || "管理员待配置媒体价格")}</span>
                ${m.pricing_pro_label ? `<span class="ms-media-pro">${escapeHtml(m.pricing_pro_label)}</span>` : ""}
              </div>
              <span>${escapeHtml(m.pricing_unit_label || "按任务计费")}</span>
            </div>
            <div class="ms-media-desc-full ms-media-desc-full-media">
              <strong class="ms-hover-id">${escapeHtml(chatModelDisplayName(m.model_name))}</strong>
              <p class="ms-hover-desc">${escapeHtml(description)}</p>
              <div class="ms-media-hover-date">📅 发布时间 ${escapeHtml(mediaDate)}</div>
              <div class="ms-media-hover-meta"><span class="ms-media-hover-reference">${escapeHtml(m.pricing_reference_label || "平台参考价")}</span><span>${escapeHtml(m.pricing_unit_label || "按任务计费")}</span></div>
              ${features ? `<div class="ms-media-features">${features}</div>` : ""}
              <div class="ms-media-hover-price"><strong>${escapeHtml(m.pricing_label || "管理员待配置媒体价格")}</strong>${m.pricing_pro_label ? `<span>${escapeHtml(m.pricing_pro_label)}</span>` : ""}</div>
            </div>
          </article>`;
      }
      const pricingTiers = Array.isArray(m.pricing_tiers) ? m.pricing_tiers : [];
      const firstTier = pricingTiers[0];
      const isTiered = pricingTiers.length > 0;
      const inR = Number(m.model_ratio || 0);
      const yin = firstTier ? Number(firstTier.input_cny) : inR * state.pricingBaseCny;
      const yout = firstTier ? Number(firstTier.output_cny) : inR * Number(m.completion_ratio || 0) * state.pricingBaseCny;
      const tierSuffix = pricingTiers.length > 1 ? " 起" : "";
      const hoverPrice = isTiered
        ? pricingTiers.map((tier) => `<div>${escapeHtml(tier.label)}：输入 ￥${Number(tier.input_cny).toFixed(2)}　输出 ￥${Number(tier.output_cny).toFixed(2)} <em>/ M Tokens</em></div>`).join("")
        : `输入 ￥${yin.toFixed(2)}　输出 ￥${yout.toFixed(2)} <em>/ M Tokens</em>`;
      const featChips = (m.features || [])
        .map((f) => `<span class="ms-feat-chip">${FEAT_ICON[f] || "•"} ${escapeHtml(f)}</span>`)
        .join("");
      return `
        <article class="ms-card">
          <header class="ms-card-top">
            <img class="ms-logo" src="${vendorIcons[v] || vendorIcons.Other}" alt="${v}" onerror="this.onerror=null;this.src='/assets/vendor-other.svg';" />
            <span class="ms-vendor">${escapeHtml(v)}</span>
            <span class="ms-type">${escapeHtml(m.type || "对话")}</span>
          </header>
          <div class="ms-id" title="${escapeHtml(m.model_name)}">${escapeHtml(chatModelDisplayName(m.model_name))}</div>
          ${m.date ? `<div class="ms-date">📅 发布时间 ${escapeHtml(m.date)}</div>` : ""}
          <div class="ms-price">
            <div class="ms-price-cell"><small>输入</small><strong>￥${yin.toFixed(2)}${tierSuffix}</strong><em>/M Tokens</em></div>
            <div class="ms-price-cell"><small>输出</small><strong>￥${yout.toFixed(2)}${tierSuffix}</strong><em>/M Tokens</em></div>
          </div>
          <div class="ms-desc-full">
            <strong class="ms-hover-id">${escapeHtml(chatModelDisplayName(m.model_name))}</strong>
            <p class="ms-hover-desc">${escapeHtml(m.desc || "暂无介绍。")}</p>
            ${featChips ? `<div class="ms-hover-feats"><span class="ms-hover-label">支持功能</span><div class="ms-feat">${featChips}</div></div>` : ""}
            ${m.context ? `<div class="ms-hover-meta">📏 上下文长度 ${escapeHtml(m.context)}</div>` : ""}
            <div class="ms-hover-price ${isTiered ? "ms-hover-price-tiered" : ""}">${hoverPrice}</div>
          </div>
        </article>`;
    })
    .join("");
  grid.innerHTML = `${sd.html}<div class="ms-vendor-grid">${cards}</div>`;
  // 更新 hero 统计数字
  const statModels = $("#msStatModels");
  const statVendors = $("#msStatVendors");
  const vendorSet = new Set(deduped.map((m) => modelVendor(m.model_name)));
  if (sd.count) vendorSet.add("Seedance");
  if (statModels) statModels.textContent = deduped.filter((m) => !String(m.model_name).includes("seedance")).length + sd.count;
  if (statVendors) statVendors.textContent = vendorSet.size;
}

function renderVendorGrid(models) {
  const vendors = vendorSummary(models);
  const preferred = ["Seedance", "Qwen", "DeepSeek", "Kimi", "GLM", "MiniMax", "Doubao", "Llama", "Other"];
  $("#vendorGrid").innerHTML = preferred
    .filter((vendor) => vendors[vendor]?.length)
    .map(
      (vendor) => `
        <article class="vendor-card vendor-${vendor.toLowerCase()}" data-vendor="${vendor}" style="cursor:pointer">
          <img src="${vendorIcons[vendor] || vendorIcons.Other}" alt="${vendor}" />
          <strong>${vendor}</strong>
          <small>${vendors[vendor]?.length || 0} 个模型</small>
        </article>
      `,
    )
    .join("");

  $$(".vendor-card").forEach((card) => {
    card.addEventListener("click", () => {
      const vendor = card.dataset.vendor;
      const vendorModels = vendors[vendor] || [];
      showVendorModels(vendor, vendorModels);
    });
  });
}

function showVendorModels(vendor, models) {
  $("#vendorModelIcon").src = vendorIcons[vendor] || vendorIcons.Other;
  $("#vendorModelIcon").alt = vendor;
  $("#vendorModelName").textContent = vendor;
  $("#vendorModelCount").textContent = `共 ${models.length} 个模型`;
  $("#vendorModelGrid").innerHTML = models
    .map(
      (model) => `
        <div class="vendor-model-item">
          <span class="vendor-model-name">${escapeHtml(shortModelName(model))}</span>
          <button class="mini secondary vendor-model-copy" data-model="${escapeHtml(model)}">复制</button>
        </div>
      `,
    )
    .join("");

  $$(".vendor-model-copy").forEach((btn) => {
    btn.addEventListener("click", () => {
      navigator.clipboard.writeText(btn.dataset.model).then(() => toast("模型名称已复制"));
    });
  });

  switchCustomerView("vendor-models");
}

function renderChannelCards(models) {
  const vendors = vendorSummary(models);
  const entries = Object.entries(vendors).sort((a, b) => b[1].length - a[1].length);
  $("#channelCards").innerHTML = entries.length
    ? entries
        .map(
          ([vendor, items]) => `
            <article class="channel-card">
              <div>
                <span class="status-dot"></span>
                <strong>${escapeHtml(vendor)}</strong>
              </div>
              <p>${items.length} 个模型已同步</p>
              <small>${escapeHtml(items.slice(0, 5).map(shortModelName).join(" / "))}${items.length > 5 ? " ..." : ""}</small>
            </article>
          `,
        )
        .join("")
    : `<div class="empty-state">暂无已同步渠道。Seedance 视频通道就绪后将显示可用模型。</div>`;
}

function renderVendorList() {
  const list = $("#chatVendorList");
  if (!list) return;
  const summary = vendorSummary(state.chatModels);
  const preferred = ["Qwen", "DeepSeek", "Kimi", "GLM", "Seedance", "MiniMax", "Doubao", "Llama", "OpenAI", "Claude", "Gemini", "Other"];
  const vendors = preferred.filter((v) => summary[v]?.length);
  if (!vendors.length) {
    list.innerHTML = `<div class="chat-model-empty">暂无可用厂商</div>`;
    return;
  }
  list.innerHTML = vendors
    .map(
      (vendor) => `
        <div class="vendor-card-item ${state.selectedVendor === vendor ? "active" : ""}" data-vendor="${vendor}">
          <div class="vendor-card-row">
            <img class="vendor-card-icon" src="${vendorIcons[vendor] || vendorIcons.Other}" alt="${vendor}" />
            <strong>${vendor}</strong>
            <span class="vendor-card-count">${summary[vendor].length} 个模型</span>
          </div>
          <p class="vendor-card-desc">${vendorDescriptions[vendor] || ""}</p>
        </div>
      `,
    )
    .join("");
  // 默认选中第一个厂商
  if (!state.selectedVendor && vendors.length) {
    selectVendor(vendors[0], { skipModelAuto: false });
  }
}

function selectVendor(vendor, { skipModelAuto = false } = {}) {
  state.selectedVendor = vendor;
  const nameEl = $("#chatVendorName");
  if (nameEl) nameEl.textContent = vendor;
  const iconEl = $("#chatVendorIcon");
  if (iconEl) iconEl.innerHTML = `<img src="${vendorIcons[vendor] || vendorIcons.Other}" alt="" />`;
  $$("#chatVendorList .vendor-card-item").forEach((opt) =>
    opt.classList.toggle("active", opt.dataset.vendor === vendor),
  );
  // 切换厂商后，模型列表刷新，默认选该厂商第一个模型
  const summary = vendorSummary(state.chatModels);
  const models = summary[vendor] || [];
  renderChatModelList(models);
  if (!skipModelAuto && models.length && !models.includes(state.selectedModel)) {
    selectChatModel(models[0]);
  }
}

function renderChatModelList(models) {
  const list = $("#chatModelList");
  if (!list) return;
  if (!models || !models.length) {
    list.innerHTML = `<div class="chat-model-empty">该厂商暂无可用模型</div>`;
    return;
  }
  list.innerHTML = models
    .map(
      (model) => `
        <div class="chat-model-option ${state.selectedModel === model ? "active" : ""}" data-model="${escapeHtml(model)}">
          <span class="chat-model-label">
            <strong class="chat-model-text">${escapeHtml(chatModelDisplayName(model))}</strong>
            ${chatModelMeta(model)?.hint ? `<small>${escapeHtml(chatModelMeta(model).hint)}</small>` : ""}
          </span>
          ${chatModelMeta(model)?.source ? `<span class="chat-model-vendor">${escapeHtml(chatModelMeta(model).source)}</span>` : ""}
        </div>
      `,
    )
    .join("");
}

function selectChatModel(model) {
  state.selectedModel = model;
  const nameEl = $("#chatModelName");
  if (nameEl) nameEl.textContent = chatModelDisplayName(model);
  $$("#chatModelList .chat-model-option").forEach((opt) =>
    opt.classList.toggle("active", opt.dataset.model === model),
  );
  // 切换模型后立即写回当前会话，避免 conv.model 仍是旧值、
  // 导致后续 renderChat/loadCustomer 回填时把显示与调用都还原成旧模型。
  persistActiveConversation();
}

function normalizeChatTaskMode(mode) {
  return Object.hasOwn(chatTaskModes, mode) ? mode : "general";
}

function selectChatTaskMode(mode, { persist = true } = {}) {
  const nextMode = normalizeChatTaskMode(mode);
  state.chatTaskMode = nextMode;
  $$("#chatTaskStrip .chat-task-btn").forEach((button) => {
    const active = button.dataset.task === nextMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const input = $("#chatInput");
  if (input) {
    input.placeholder = chatTaskModes[nextMode].placeholder;
    // 选中具体任务模式(非自由对话)时,输入框文字使用偏淡色
    input.classList.toggle("task-active", nextMode !== "general");
  }
  if (persist) {
    const conv = findConversation(state.activeConversationId);
    if (conv) {
      conv.taskMode = nextMode;
      saveConversations();
    }
  }
}

// ===== 会话管理（本地持久化，按用户隔离） =====
function conversationStorageKey() {
  const user = state.customer?.user;
  return `ybyun_conversations_${user?.id || "guest"}`;
}

function loadConversations() {
  // 重新加载前先把当前内存中的对话写回，避免因 loadCustomer 刷新而丢失
  if (state.activeConversationId && state.chatMessages.length) {
    persistActiveConversation();
  }
  try {
    const raw = localStorage.getItem(conversationStorageKey());
    state.conversations = raw ? JSON.parse(raw) : [];
  } catch {
    state.conversations = [];
  }
  // 清理加载状态残留
  state.conversations.forEach((c) => {
    c.taskMode = normalizeChatTaskMode(c.taskMode);
    if (Array.isArray(c.messages)) {
      c.messages = c.messages.filter((m) => !m.loading);
    }
  });
  // 保留已有的 activeConversationId（若仍存在），否则取最新一条
  if (!findConversation(state.activeConversationId)) {
    state.activeConversationId = state.conversations[0]?.id || null;
  }
}

function saveConversations() {
  try {
    // 持久化前剥离图片 data URL(base64 体积大,存 localStorage 会撑爆 ~5MB 配额)。
    // 只保留文件名和类型标记,刷新后历史消息里的图片不再可预览,但不影响会话完整性。
    const slim = state.conversations.map((conv) => {
      if (!Array.isArray(conv.messages)) return conv;
      const slimConv = { ...conv, messages: conv.messages.map((m) => {
        const sm = { ...m };
        if (Array.isArray(sm.attachments)) {
          sm.attachments = sm.attachments.map((att) => att.kind === "image"
            ? { kind: "image", name: att.name || "图片" }
            : att);
        }
        if (sm.imageUrl && String(sm.imageUrl).startsWith("data:")) {
          delete sm.imageUrl;
          delete sm.imageName;
        }
        return sm;
      })};
      return slimConv;
    });
    localStorage.setItem(conversationStorageKey(), JSON.stringify(slim));
  } catch {
    /* 存储已满或不可用时静默忽略 */
  }
}

function findConversation(id) {
  return state.conversations.find((c) => c.id === id) || null;
}

function currentConversationFiles() {
  const files = [];
  const seen = new Set();
  for (const conv of state.conversations) {
    for (const [messageIndex, message] of (conv.messages || []).entries()) {
      for (const [fileIndex, file] of (message.attachments || []).entries()) {
        if (!file?.name) continue;
        const workspaceKey = `${conv.id}:${messageIndex}:${fileIndex}`;
        if (seen.has(workspaceKey)) continue;
        seen.add(workspaceKey);
        files.push({
          ...file,
          workspaceKey,
          conversationTitle: conv.title || "未命名对话",
          conversationId: conv.id,
        });
      }
    }
  }
  return files.slice(0, 100);
}

function workspaceFiles() {
  const staged = selectedChatAttachments().map((file, index) => ({
    ...file,
    workspaceKey: `draft:${index}`,
    conversationTitle: "待发送附件",
  }));
  return [...staged, ...currentConversationFiles()];
}

function renderChatFileCenter() {
  const el = $("#chatFileCenter");
  if (!el) return;
  const files = workspaceFiles();
  el.innerHTML = files.length
    ? files.map((file) => `<button type="button" class="workspace-file-item" data-reuse-file="${escapeHtml(file.workspaceKey)}"><span class="workspace-file-icon">${file.kind === "image" ? "▧" : "□"}</span><span><strong>${escapeHtml(file.name)}</strong><small>${escapeHtml(file.conversationTitle)}</small></span><em>${file.workspaceKey.startsWith("draft:") ? "已选" : "复用"}</em></button>`).join("")
    : `<div class="workspace-empty">暂未上传文件。可点击输入框左下角的「+」添加文件，发送后会保留在这里。</div>`;
}

async function loadArtifactCenter() {
  const el = $("#chatArtifactCenter");
  if (!el) return;
  if (!state.customer?.user) {
    el.innerHTML = `<div class="workspace-empty">请登录后查看已生成的产物。</div>`;
    return;
  }
  el.innerHTML = `<div class="workspace-empty">正在加载产物…</div>`;
  try {
    const data = await request("/api/customer/artifacts", { cache: "no-store" });
    const items = Array.isArray(data.artifacts) ? data.artifacts : [];
    el.innerHTML = items.length
      ? items.map((item) => `<div class="workspace-artifact-item"><span class="workspace-file-icon">□</span><span><strong>${escapeHtml(item.title || "未命名产物")}</strong><small>${escapeHtml(String(item.type || "").toUpperCase())} · ${time(item.createdAt)}</small></span><button type="button" data-download-artifact="${escapeHtml(item.id)}">下载</button></div>`).join("")
      : `<div class="workspace-empty">暂无可下载产物。生成 Word、Excel 或 PPT 后会自动保存在这里。</div>`;
  } catch (error) {
    el.innerHTML = `<div class="workspace-empty">产物加载失败：${escapeHtml(error.message || "请稍后重试")}</div>`;
  }
}

function switchChatWorkspace(name) {
  if (!["conversations", "files", "artifacts"].includes(name)) return;
  state.chatWorkspace = name;
  const panelIds = {
    conversations: "chatConversationWorkspace",
    files: "chatFileWorkspace",
    artifacts: "chatArtifactWorkspace",
  };
  $$(".chat-workspace-tab").forEach((button) => {
    const active = button.dataset.chatWorkspace === name;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  $$(".chat-workspace-panel").forEach((panel) => {
    const active = panel.id === panelIds[name];
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
  if (name === "files") renderChatFileCenter();
  if (name === "artifacts") loadArtifactCenter();
}

function ensureActiveConversation() {
  if (state.activeConversationId && findConversation(state.activeConversationId)) {
    const conv = findConversation(state.activeConversationId);
    conv.model = state.selectedModel || conv.model;
    conv.taskMode = normalizeChatTaskMode(state.chatTaskMode || conv.taskMode);
    conv.updatedAt = Date.now();
    return conv;
  }
  return createConversation();
}

function createConversation() {
  const now = Date.now();
  const conv = {
    id: `conv_${now}_${Math.random().toString(36).slice(2, 8)}`,
    title: "新对话",
    model: state.selectedModel || "",
    messages: [],
    agentId: null,         // 绑定的智能体 ID(非智能体会话为 null)
    taskMode: state.chatTaskMode || "general",
    createdAt: now,
    updatedAt: now,
  };
  state.conversations.unshift(conv);
  state.activeConversationId = conv.id;
  saveConversations();
  renderConversationList();
  return conv;
}

function persistActiveConversation() {
  persistConversation(state.activeConversationId);
}

// 按会话 ID 持久化:runChat 直接操作 conv.messages,故只需同步元数据+标题
function persistConversation(convId) {
  const conv = findConversation(convId);
  if (!conv) return;
  // 剥离运行态字段(streaming/loading/reasoning 不持久化)
  // 注意：必须原地修改，不能重新赋值 conv.messages，否则会断开 state.chatMessages 与 conv.messages 的共享引用，
  // 导致 runChat 往 conv.messages push 的流式气泡在 renderChat(读 state.chatMessages) 里看不到。
  const arr = conv.messages || [];
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i].loading || arr[i].streaming) { arr.splice(i, 1); continue; }
    delete arr[i].reasoning;
  }
  conv.model = state.selectedModel || conv.model;
  conv.taskMode = conv.id === state.activeConversationId
    ? normalizeChatTaskMode(state.chatTaskMode || conv.taskMode)
    : normalizeChatTaskMode(conv.taskMode);
  conv.updatedAt = Date.now();
  // 用首条用户消息自动生成标题
  const firstUser = conv.messages.find((m) => m.role === "user");
  if (firstUser) {
    const text = (firstUser.content || "").replace(/\s+/g, " ").trim();
    conv.title = text ? text.slice(0, 20) : "新对话";
  }
  saveConversations();
  renderConversationList();
}

// 发送按钮状态按当前会话运行态显示:运行中→暂停图标,否则→发送
function updateSendBtnState() {
  const sendBtn = document.querySelector("#chatForm .chat-send");
  if (!sendBtn) return;
  const running = runningChats.has(state.activeConversationId);
  console.log("[updateSendBtnState] convId=", state.activeConversationId, "running=", running, "runningChats.size=", runningChats.size);
  if (running) {
    sendBtn.innerHTML = `<svg class="pause-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>`;
    sendBtn.classList.add("paused");
    sendBtn.classList.add("is-ready");
    sendBtn.title = "暂停生成";
  } else {
    sendBtn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`;
    sendBtn.classList.remove("paused");
    sendBtn.title = "发送";
    sendBtn.disabled = false;
    const input = $("#chatInput");
    const hasText = !!(input && input.value.trim());
    sendBtn.classList.toggle("is-ready", hasText);
  }
}

function openConversation(id) {
  const conv = findConversation(id);
  if (!conv) return;
  state.editingMessageIdx = null;
  state.activeConversationId = id;
  // 切到正在生成的会话:直接引用其 messages(共享),流式输出实时可见;
  // 切到普通会话:拷贝副本(原行为,编辑等操作不影响源)
  if (runningChats.has(id)) {
    state.chatMessages = conv.messages;
  } else {
    state.chatMessages = (conv.messages || []).map((m) => ({ ...m }));
  }
  // 根据会话绑定的智能体恢复/清除 banner + agent 状态
  syncAgentStateForConversation(conv);
  selectChatTaskMode(conv.taskMode, { persist: false });
  if (conv.model) {
    // GLM-5.x 已下线：旧会话若仍绑定 GLM，不再自动迁移到可用名。
    const MODEL_ALIASES = {};
    if (MODEL_ALIASES[conv.model]) { conv.model = MODEL_ALIASES[conv.model]; saveConversations(); }
    state.selectedModel = conv.model;
    state.selectedVendor = modelVendor(conv.model);
    const vName = $("#chatVendorName");
    if (vName) vName.textContent = state.selectedVendor;
    const vIcon = $("#chatVendorIcon");
    if (vIcon) vIcon.innerHTML = `<img src="${vendorIcons[state.selectedVendor] || vendorIcons.Other}" alt="" />`;
    $$("#chatVendorList .vendor-card-item").forEach((opt) =>
      opt.classList.toggle("active", opt.dataset.vendor === state.selectedVendor),
    );
    const nameEl = $("#chatModelName");
    if (nameEl) nameEl.textContent = chatModelDisplayName(conv.model);
  }
  renderChat();
  renderConversationList();
  updateSendBtnState();
  // 切到非生成中的会话时，确保输入框可用（上个会话的 runChat 可能还锁着 disabled）
  const input = $("#chatInput");
  if (input) {
    input.disabled = runningChats.has(id);
    input.focus();
  }
}

function newConversation() {
  state.editingMessageIdx = null;
  state.chatTaskMode = "general";
  createConversation();
  state.chatMessages = [];
  selectChatTaskMode("general", { persist: false });
  // 新建空白对话:清除智能体状态 + 隐藏 banner
  syncAgentStateForConversation(null);
  renderChat();
  updateSendBtnState();
  // 新会话没在生成中，确保输入框可用（上个会话的 runChat 可能还锁着 disabled）
  const input = $("#chatInput");
  if (input) {
    input.disabled = false;
    input.focus();
  }
}

function deleteConversation(id) {
  const idx = state.conversations.findIndex((c) => c.id === id);
  if (idx < 0) return;
  // 删除正在生成的会话:先中断其请求,再从运行表移除
  if (runningChats.has(id)) {
    runningChats.get(id).abort.abort();
    runningChats.delete(id);
  }
  state.conversations.splice(idx, 1);
  if (state.activeConversationId === id) {
    state.activeConversationId = state.conversations[0]?.id || null;
    const next = findConversation(state.activeConversationId);
    if (next && runningChats.has(next.id)) {
      state.chatMessages = next.messages; // 切到运行中会话:共享引用
    } else {
      state.chatMessages = next ? next.messages.map((m) => ({ ...m })) : [];
    }
    if (next?.model) state.selectedModel = next.model;
    selectChatTaskMode(next?.taskMode || "general", { persist: false });
    renderChat();
    updateSendBtnState();
  }
  saveConversations();
  renderConversationList();
  if (!state.conversations.length) newConversation();
}

function renderConversationList() {
  const list = $("#conversationList");
  if (!list) return;
  if (!state.conversations.length) {
    list.innerHTML = `<div class="conv-empty">还没有对话</div>`;
    return;
  }
  // 排序：置顶在前（按置顶时间倒序），非置顶在后（按更新时间倒序）
  const query = String($("#conversationSearch")?.value || "").trim().toLowerCase();
  const sorted = [...state.conversations].filter((conv) => !query || `${conv.title || ""} ${(conv.messages || []).map((message) => message.content || "").join(" ")}`.toLowerCase().includes(query)).sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (pa) return (b.pinnedAt || 0) - (a.pinnedAt || 0);
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  if (!sorted.length) {
    list.innerHTML = `<div class="conv-empty">没有匹配的对话</div>`;
    return;
  }
  list.innerHTML = sorted
    .map(
      (conv) => `
      <div class="conv-item ${conv.id === state.activeConversationId ? "active" : ""} ${conv.pinned ? "pinned" : ""}" data-id="${conv.id}">
        ${conv.pinned ? `<span class="conv-pin" title="已置顶">📌</span>` : ""}
        <span class="conv-title" title="${escapeHtml(conv.title)}">${escapeHtml(conv.title)}</span>
        <button type="button" class="conv-more" data-id="${conv.id}" title="更多操作" aria-label="更多操作"><i class="dot"></i><i class="dot"></i><i class="dot"></i></button>
      </div>`,
    )
    .join("");
}

function renameConversation(id) {
  const conv = findConversation(id);
  if (!conv) return;
  const input = prompt("请输入新的对话名称", conv.title);
  if (input === null) return;
  const name = input.trim();
  if (!name || name === conv.title) return;
  conv.title = name;
  saveConversations();
  renderConversationList();
}

function togglePinConversation(id) {
  const conv = findConversation(id);
  if (!conv) return;
  if (conv.pinned) {
    conv.pinned = false;
    delete conv.pinnedAt;
  } else {
    conv.pinned = true;
    conv.pinnedAt = Date.now();
  }
  saveConversations();
  renderConversationList();
}

function exportConversation(conv) {
  if (!conv) return;
  const summary = conversationUsageSummary(conv);
  const totalLine = summary.total > 0
    ? `> 会话总计：${credits(summary.total)} Token（输入 ${credits(summary.input)} / 输出 ${credits(summary.output)}）· ${summary.estimatedCount ? "含估算数据" : "实际用量"} · 约 ¥${summary.cost.toFixed(4)}\n\n`
    : "";
  const text = (conv.messages || [])
    .filter((message) => !message.loading && !message.streaming)
    .map((message) => {
      return `${message.role === "user" ? "## 用户" : `## ${message.model ? prettyModelName(message.model) : "AI"}`}\n\n${message.content || ""}`;
    })
    .join("\n\n---\n\n");
  const name = (conv.title || "盈倍云对话").replace(/[\\/:*?"<>|]/g, "").slice(0, 48) || "对话";
  const blob = new Blob([`# ${conv.title || "盈倍云对话"}\n\n${totalLine}${text}`], { type: "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = `${name}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("会话已导出为 Markdown");
}

// 会话更多菜单（重命名/置顶/删除）
function showConvMenu(btn) {
  closeConvMenu();
  const id = btn.dataset.id;
  const conv = findConversation(id);
  const pinned = conv?.pinned;
  const menu = document.createElement("div");
  menu.className = "conv-menu open";
  menu.id = "convMenuActive";
  menu.dataset.id = id;
  menu.innerHTML = `
    <button type="button" class="conv-menu-item" data-act="rename">✏️ 重命名</button>
    <button type="button" class="conv-menu-item" data-act="pin">${pinned ? "📌 取消置顶" : "📌 置顶"}</button>
    <button type="button" class="conv-menu-item" data-act="export">↧ 导出 Markdown</button>
    <button type="button" class="conv-menu-item danger" data-act="delete">🗑️ 删除</button>
  `;
  // 用 fixed 定位到按钮右侧（垂直居中于按钮）
  document.body.appendChild(menu);
  const rect = btn.getBoundingClientRect();
  menu.style.position = "fixed";
  const place = () => {
    menu.style.top = `${rect.top + rect.height / 2 - menu.offsetHeight / 2}px`;
    menu.style.left = `${rect.right + 8}px`;
  };
  requestAnimationFrame(place);
}

function closeConvMenu() {
  const m = $("#convMenuActive");
  if (m) m.remove();
}

function artifactTypeForTask(mode) {
  return window.YbyArtifactPolicy?.artifactTypeForTask(mode)
    || { presentation: "pptx", document: "docx", spreadsheet: "xlsx", translation: "docx" }[mode]
    || "";
}

function artifactTitle(message) {
  const heading = String(message?.content || "").match(/^#\s+(.+)$/m)?.[1]?.trim();
  return heading || findConversation(state.activeConversationId)?.title || "AI生成内容";
}

function artifactActionHtml(message, idx) {
  if (!message?.content || message.streaming || message.loading || /^调用失败[:：]/.test(message.content)) return "";
  const type = artifactTypeForTask(message.taskMode);
  if (!type) return "";
  const labels = { pptx: "生成 PPT", docx: "下载 Word", xlsx: "导出 Excel" };
  return `<button type="button" class="msg-artifact-btn" data-artifact-type="${type}" data-artifact-idx="${idx}">
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
    ${labels[type]}
  </button>`;
}

async function downloadChatArtifact(type, messageIdx, button) {
  const message = state.chatMessages[messageIdx];
  if (!message?.content) return;
  const labels = { pptx: "PPT", docx: "Word", xlsx: "Excel" };
  const original = button.innerHTML;
  button.disabled = true;
  button.textContent = `正在生成 ${labels[type] || "文件"}…`;
  try {
    const response = await fetch(`/api/customer/artifacts/${type}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: artifactTitle(message), content: message.content }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "文件生成失败");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeTitle = artifactTitle(message).replace(/[\\/:*?"<>|]/g, "").slice(0, 48) || "AI生成内容";
    link.href = url;
    link.download = `${safeTitle}.${type}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`${labels[type] || "文件"} 已生成`);
  } catch (error) {
    toast(error.message || "文件生成失败");
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

function modelPricingFor(model) {
  return state.modelPricing.find((item) => item.model_name === model) || {};
}

function usageCostEstimate(model, usage = {}) {
  const price = modelPricingFor(model);
  const input = Number(usage.prompt_tokens || usage.input_tokens || 0);
  const output = Number(usage.completion_tokens || usage.output_tokens || 0);
  const inputRate = Number(price.model_ratio || 0) * Number(state.pricingBaseCny || 14);
  const outputRate = inputRate * Number(price.completion_ratio || 1);
  return (input * inputRate + output * outputRate) / 1_000_000;
}

function usageHasTokens(usage = {}) {
  return Number(usage.prompt_tokens || usage.input_tokens || 0) > 0
    || Number(usage.completion_tokens || usage.output_tokens || 0) > 0
    || Number(usage.total_tokens || 0) > 0;
}

function estimateTextTokens(value) {
  const text = String(value || "");
  if (!text) return 0;
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length;
  return Math.max(1, Math.round(cjk + (text.length - cjk) * 0.28));
}

function estimatedChatUsage(messages = [], content = "") {
  const promptText = messages.map((message) => String(message?.content || "")).join("\n");
  const promptTokens = estimateTextTokens(promptText);
  const completionTokens = estimateTextTokens(content);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

function completedMessageMetrics({ model, usage, messages, content, requestId, routedVia, latencyMs }) {
  const receivedUsage = usage && typeof usage === "object" ? usage : {};
  const estimated = !usageHasTokens(receivedUsage);
  const normalizedUsage = estimated ? estimatedChatUsage(messages, content) : { ...receivedUsage };
  if (!normalizedUsage.total_tokens) {
    normalizedUsage.total_tokens = Number(normalizedUsage.prompt_tokens || normalizedUsage.input_tokens || 0)
      + Number(normalizedUsage.completion_tokens || normalizedUsage.output_tokens || 0);
  }
  return {
    requestId: requestId || "",
    routedVia: routedVia || "统一网关自动路由",
    latencyMs: Number(latencyMs || 0),
    usage: normalizedUsage,
    estimated,
    cost: usageCostEstimate(model, normalizedUsage),
  };
}

function messageMetricsHtml(message) {
  if (!message?.metrics) return "";
  const metrics = message.metrics;
  const usage = metrics.usage || {};
  const input = Number(usage.prompt_tokens || usage.input_tokens || 0);
  const output = Number(usage.completion_tokens || usage.output_tokens || 0);
  const total = Number(usage.total_tokens || input + output || 0);
  const estimated = Boolean(metrics.estimated);
  const cost = Number(metrics.cost ?? usageCostEstimate(message.model, usage));
  const usageLabel = total ? `${estimated ? "估算" : "实际"} ${credits(total)} Token` : "Token 统计中";
  const detail = input || output ? `${credits(input)} 输入 · ${credits(output)} 输出` : "";
  const costLabel = cost > 0 ? `${estimated ? "预估" : "费用"} ¥${cost.toFixed(4)}` : "费用以账单为准";
  const latency = Number(metrics.latencyMs || 0) ? `${(Number(metrics.latencyMs) / 1000).toFixed(1)} 秒` : "";
  return `<div class="message-metrics${estimated ? " estimated" : ""}" title="请求 ID：${escapeHtml(metrics.requestId || "-")}"><strong>${usageLabel}</strong>${detail ? `<span>${detail}</span>` : ""}<span>${costLabel}</span>${latency ? `<span>${latency}</span>` : ""}</div>`;
}

function addUsageToSummary(summary, metrics) {
  const usage = metrics?.usage || {};
  const input = Number(usage.prompt_tokens || usage.input_tokens || 0);
  const output = Number(usage.completion_tokens || usage.output_tokens || 0);
  const total = Number(usage.total_tokens || input + output || 0);
  if (!total) return;
  summary.input += input;
  summary.output += output;
  summary.total += total;
  summary.cost += Number(metrics.cost ?? usageCostEstimate(metrics.model, usage)) || 0;
  if (metrics.estimated) summary.estimatedCount += 1;
  else summary.actualCount += 1;
}

function conversationUsageSummary(conv) {
  const summary = { input: 0, output: 0, total: 0, cost: 0, actualCount: 0, estimatedCount: 0 };
  const context = [];
  for (const message of conv?.messages || []) {
    if (message.loading || message.streaming) continue;
    if (message.role === "assistant" && message.content && !message.isWelcome && !/^调用失败[:：]/.test(message.content)) {
      const metrics = message.metrics || completedMessageMetrics({
        model: message.model,
        messages: context,
        content: message.content,
      });
      addUsageToSummary(summary, { ...metrics, model: message.model });
    }
    context.push(message);
  }
  return summary;
}

function renderConversationUsage(summary = conversationUsageSummary(findConversation(state.activeConversationId))) {
  const container = $("#chatSessionUsage");
  const tokenEl = $("#chatSessionTokens");
  const costEl = $("#chatSessionCost");
  if (!container || !tokenEl || !costEl) return;
  const cost = Number(summary?.cost);
  tokenEl.textContent = "";
  costEl.textContent = `¥${(Number.isFinite(cost) ? cost : 0).toFixed(4)}`;
  container.classList.toggle("has-estimate", summary.estimatedCount > 0);
  container.title = summary.total
    ? `本次对话累计费用${summary.estimatedCount ? `（其中 ${summary.estimatedCount} 次为估算）` : ""}`
    : "本次对话尚无消费";
}

function chatConversationUsageHtml(summary) {
  if (!summary || summary.total <= 0) return "";
  const estimated = summary.estimatedCount > 0;
  const cost = Number(summary.cost);
  return `<div class="chat-conversation-total${estimated ? " estimated" : ""}" role="status" aria-label="本次对话累计消费">
    <span>本次对话已消费</span>
    <strong>¥${(Number.isFinite(cost) ? cost : 0).toFixed(4)}</strong>
    ${estimated ? "<em>含估算</em>" : ""}
  </div>`;
}

function renderChat() {
  const box = $("#chatMessages");
  const usageSummary = conversationUsageSummary(findConversation(state.activeConversationId));
  renderConversationUsage(usageSummary);
  const chatFormEl = $("#chatForm");
  const chatMainEl = document.querySelector("#c-chat .chat-main");
  const isEmpty = !state.chatMessages.length;
  chatFormEl?.classList.toggle("chat-is-empty", isEmpty);
  chatMainEl?.classList.toggle("chat-is-empty", isEmpty);
  if (isEmpty) {
    const modelId = state.selectedModel || "";
    const modelLabel = modelId ? chatModelDisplayName(modelId) : "选择模型";
    const modelOptions = (state.chatModels || []).filter(Boolean);
    const modelMenu = modelOptions.length
      ? modelOptions.map((model) => `
          <button type="button" class="chat-welcome-model-option${state.selectedModel === model ? " active" : ""}" data-welcome-model="${escapeHtml(model)}">
            <strong>${escapeHtml(chatModelDisplayName(model))}</strong>
            <small>${escapeHtml(model)}</small>
          </button>`).join("")
      : `<div class="chat-welcome-model-empty">暂无可用模型</div>`;
    box.innerHTML = `
      <div class="chat-welcome">
        <div class="chat-welcome-head">
          <h3>欢迎使用</h3>
          <div class="chat-welcome-model">
            <button type="button" class="chat-welcome-model-btn" aria-haspopup="listbox" aria-expanded="false">
              <span class="chat-welcome-model-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M12 3.2 19.2 7.4v9.2L12 20.8 4.8 16.6V7.4L12 3.2Z" fill="#4f6ef7" fill-opacity=".18" stroke="#4f6ef7" stroke-width="1.4" stroke-linejoin="round"/>
                  <path d="M12 8.2v7.6M8.6 10.2 12 12.2l3.4-2" stroke="#4f6ef7" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </span>
              <span class="chat-welcome-model-name">${escapeHtml(modelLabel)}</span>
              <span class="chat-caret">▾</span>
            </button>
            <div class="chat-welcome-model-menu hidden" role="listbox">${modelMenu}</div>
          </div>
        </div>
        <p class="chat-welcome-sub">试试这些开场</p>
        <div class="chat-welcome-prompt-grid">
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="帮我写一份本周工作周报提纲，包含本周完成、进行中、风险与下周计划">周报提纲</button>
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="用通俗易懂的比喻，向非技术同事解释什么是 LLM、它能做什么、不能做什么">通俗讲 LLM</button>
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="帮我起草一份产品需求文档（PRD）大纲，包含背景、目标、用户故事、功能范围与验收标准">PRD 大纲</button>
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="请帮我润色一封商务邮件，语气专业得体，结构清晰，并给出优化后的完整正文">邮件润色</button>
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="针对「AI 助手提升团队效率」这个主题，帮我头脑风暴 8 个可落地的应用场景">场景 brainstorm</button>
          <button type="button" class="chat-welcome-prompt" data-chat-task="general" data-chat-prompt="请从可读性、边界条件、性能与可维护性点评这段代码，并给出改进建议（我会粘贴代码）">代码点评</button>
        </div>
      </div>`;
    return;
  }
  const user = state.customer?.user;
  const userInitial = (user?.name || "我").trim().charAt(0) || "我";
  box.innerHTML = state.chatMessages
    .map((message, idx) => {
      // 提前算出当前会话绑定的智能体:智能体会话里助手头像优先用 agent.model
      // (welcome 消息的 message.model 存的是智能体名字,算不出厂商图标)
      const conv = findConversation(state.activeConversationId);
      const agent = conv?.agentId ? state.agents.find((a) => a.id === conv.agentId) : null;
      const avatarModel = agent?.model || message.model || state.selectedModel;
      if (message.loading) {
        return `
        <div class="msg assistant">
          ${vendorAvatarHtml(avatarModel, message.model ? modelVendor(message.model) : "AI")}
          <div class="bubble">
            <small>${escapeHtml(message.model ? modelVendor(message.model) : "AI 助手")}</small>
            <p class="thinking">模型正在思考</p>
          </div>
        </div>`;
      }
      if (message.role === "user") {
        // 普通态：消息内容 + 编辑按钮（流式输出中隐藏编辑按钮）
        const editBtn = runningChats.has(state.activeConversationId) ? "" : `<button type="button" class="msg-edit-btn" data-idx="${idx}" title="编辑后重新发送"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>`;
        return `
        <div class="msg user">
          <span class="avatar">${escapeHtml(userInitial)}</span>
          <div class="bubble">
            ${messageAttachmentsHtml(message)}
            <p>${escapeHtml(message.content)}</p>
          </div>
          ${editBtn}
        </div>`;
      }
      const vendorLabel = message.model ? modelVendor(message.model) : "AI 助手";
      const taskLabel = message.taskMode && message.taskMode !== "general" ? chatTaskModes[normalizeChatTaskMode(message.taskMode)]?.label : "";
      const reasoningBlock = message.reasoning
        ? `<details class="reasoning"${message.thinking ? " open" : ""}><summary>${message.thinking ? "思考中…" : "思考过程"}</summary><div class="reasoning-body">${escapeHtml(message.reasoning)}</div></details>`
        : "";
      // 工具调用轨迹卡片:agent loop 命中工具时显示
      const toolTraceBlock = renderToolTraceHtml(message);
      const blocks = !message.streaming && !message.loading && !message.isWelcome && message.content ? extractCodeBlocks(message.content) : [];
      const hasCode = blocks.length > 0;
      const isWebTask = message.taskMode === "webpage" && !message.streaming && message.content;

      // 流式生成中:代码块逐字显示在白框里(边生成边出现)
      // 全部生成完成 + 含代码:代码折叠成紧凑「产物气泡」,不再内联铺开
      // 纯文字消息:透明背景文字
      let contentHtml;
      let actionsHtml = "";
      if (message.streaming) {
        // 流式:文字段 + 白框代码段(容忍未闭合的 ```)
        contentHtml = renderMessageContent(message.content, { streaming: true });
      } else if (hasCode) {
        // 完成 + 含代码:代码块折叠为产物气泡,内联在文字中间(非底部)
        // 前面的说明文字 → 气泡 → 后面的解释文字,气泡宽度撑满消息区
        contentHtml = renderCompletedContent(message.content, idx, message.ts);
        // 其他产物(PPT/Word/Excel)仍走底部按钮
        const artifactBtn = artifactActionHtml(message, idx);
        actionsHtml = artifactBtn ? `<div class="msg-result-actions">${artifactBtn}</div>` : "";
      } else {
        contentHtml = renderMessageContent(message.content);
        // 网页任务但无代码块 / 文案翻译智能体 → 保留旧的阅读视图按钮
        const previewBtn = isWebTask
          ? `<button type="button" class="msg-preview-btn" data-preview-idx="${idx}">打开网页 Canvas</button>`
          : (agent && message.content && !message.isWelcome)
            ? `<button type="button" class="msg-preview-btn msg-reading-btn" data-preview-idx="${idx}">📖 阅读视图</button>`
            : "";
        const artifactBtn = artifactActionHtml(message, idx);
        actionsHtml = (previewBtn || artifactBtn) ? `<div class="msg-result-actions">${previewBtn}${artifactBtn}</div>` : "";
      }
      return `
        <div class="msg assistant">
          ${vendorAvatarHtml(avatarModel, vendorLabel)}
          <div class="assistant-content">
            <div class="bubble">
              <small>${escapeHtml(vendorLabel)}</small>
              ${taskLabel ? `<span class="chat-task-result-badge">${escapeHtml(taskLabel)}</span>` : ""}
              ${toolTraceBlock}
              ${reasoningBlock}
              ${contentHtml}
            </div>
            ${actionsHtml}
            ${messageMetricsHtml(message)}
          </div>
        </div>`;
    })
    .join("") + chatConversationUsageHtml(usageSummary);
  box.scrollTop = box.scrollHeight;
}

// 工具调用元信息:名称 → 图标 + 友好描述
const TOOL_META = {
  time_now: { icon: "🕐", label: "时间查询", desc: (a) => "查询当前时间" },
  calculator: { icon: "🧮", label: "计算器", desc: (a) => `计算 ${a?.expression || "表达式"}` },
  web_search: { icon: "🔍", label: "联网搜索", desc: (a) => `搜索「${(a?.query || "").slice(0, 30)}」` },
  web_fetch: { icon: "📄", label: "读取网页", desc: (a) => `读取 ${((a?.url || "").slice(0, 40))}` },
};

/**
 * 渲染工具调用轨迹卡片。
 * - 正在运行(toolRunning):显示带动画的"正在搜索/计算..."
 * - 已完成:折叠为"已使用 N 个工具"可展开列表
 * @param {Object} message 助手消息(含 toolTrace 数组)
 * @returns {string} HTML
 */
function renderToolTraceHtml(message) {
  const trace = Array.isArray(message.toolTrace) ? message.toolTrace : [];
  if (!trace.length) return "";
  const running = message.toolRunning;
  const lastTool = trace[trace.length - 1];
  const meta = TOOL_META[lastTool?.tool] || { icon: "🔧", label: lastTool?.tool || "工具", desc: () => "" };
  if (running) {
    // 正在运行:显示醒目的"正在 XXX"动效卡片
    return `<div class="tool-trace tool-trace-running">
      <span class="tool-trace-icon">${meta.icon}</span>
      <span class="tool-trace-spin">正在${meta.label}…</span>
      <span class="tool-trace-detail">${escapeHtml(meta.desc(lastTool.arguments))}</span>
    </div>`;
  }
  // 已完成:折叠列表(默认折叠,避免占空间)
  const items = trace.map((t) => {
    const m = TOOL_META[t.tool] || { icon: "🔧", label: t.tool, desc: () => "" };
    const okIcon = t.status === "ok" ? '<span class="tool-ok">✓</span>' : '<span class="tool-err">✕</span>';
    return `<div class="tool-trace-item">
      <span class="tool-trace-icon-sm">${m.icon}</span>
      <span class="tool-trace-label">${escapeHtml(m.label)}</span>
      <span class="tool-trace-desc">${escapeHtml(m.desc(t.arguments))}</span>
      ${okIcon}
      <span class="tool-trace-time">${t.duration_ms || 0}ms</span>
    </div>`;
  }).join("");
  return `<details class="tool-trace tool-trace-done">
    <summary>🔧 已使用 ${trace.length} 个工具调用</summary>
    <div class="tool-trace-list">${items}</div>
  </details>`;
}

function apiChatMessage(message) {
  if (message.role === "user") {
    const attachments = Array.isArray(message.attachments) && message.attachments.length
      ? message.attachments
      : message.imageUrl
        ? [{ kind: "image", name: message.imageName || "图片", url: message.imageUrl }]
        : [];
    const imageAttachments = attachments.filter((att) => att?.kind === "image" && att.url);
    if (imageAttachments.length > 0) {
      const parts = [];
      if (message.content) parts.push({ type: "text", text: message.content });
      for (const att of imageAttachments) {
        parts.push({ type: "image_url", image_url: { url: att.url } });
      }
      return { role: "user", content: parts.length === 1 && parts[0].type === "text" ? parts[0].text || "" : parts };
    }
  }
  return { role: message.role, content: message.content };
}

function cloneAttachment(att) {
  if (!att) return null;
  if (att.kind === "image") {
    if (!att.url) return null;
    return { kind: "image", name: att.name || "图片", url: att.url };
  }
  if (att.kind === "text") {
    return { kind: "text", name: att.name || "文件", text: att.text || "" };
  }
  return null;
}

function normalizeAttachments(value) {
  return Array.isArray(value) ? value.map(cloneAttachment).filter(Boolean) : [];
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)}MB`;
}

function selectedChatAttachments() {
  return Array.isArray(state.chatAttachments) ? state.chatAttachments : [];
}

function updateAttachmentPreview() {
  const preview = $("#attachmentPreview");
  const attachments = selectedChatAttachments();
  if (!attachments.length) {
    preview.classList.add("hidden");
    preview.innerHTML = "";
    return;
  }
  preview.innerHTML = attachments
    .map((att, index) => `
      <div class="attachment-preview-item">
        ${attachmentStagedPreviewHtml(att)}
        <button type="button" class="attachment-remove" data-remove-index="${index}" title="移除附件">&times;</button>
      </div>
    `)
    .join("");
  preview.classList.remove("hidden");
  preview.querySelectorAll(".attachment-remove").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.removeIndex);
      if (!Number.isInteger(index)) return;
      state.chatAttachments = attachments.filter((_, i) => i !== index);
      $("#chatImageInput").value = "";
      updateAttachmentPreview();
    });
  });
}

function attachmentStagedPreviewHtml(att) {
  if (!att) return "";
  if (att.kind === "image" && att.url) {
    return `
      <img src="${att.url}" alt="${escapeHtml(att.name)}" />
      <span>${escapeHtml(att.name)}</span>
    `;
  }
  return `
    <svg class="attach-file-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
    <span>${escapeHtml(att.name || "文件")}</span>
  `;
}

async function stageAttachmentFile(file) {
  if (file.type.startsWith("image/")) {
    return { kind: "image", name: file.name, url: await readImageFile(file) };
  }
  return { kind: "file", name: file.name, file, size: file.size, mime: file.type };
}

function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

// 文本类文件白名单(按扩展名判断,这些会直接读取文本内容发给模型)
const TEXT_LIKE_EXTS = new Set([
  "txt","md","markdown","json","csv","xml","log","py","js","ts","tsx","jsx",
  "java","go","rs","c","cpp","h","hpp","css","html","htm","yml","yaml",
  "sh","sql","ini","conf",
]);

function fileExt(name) {
  const i = String(name || "").lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

function isTextLikeFile(name) {
  return TEXT_LIKE_EXTS.has(fileExt(name));
}

// 提取附件内容:图片→data URL(image_url 通道); 文档类→纯文本(拼进 content)。
// PDF 用自托管的 pdf.js(动态 import);Word .docx 用全局 mammoth;Excel 用 SheetJS;文本类直接读。
// 文本统一截断到 20 万字符,避免超出上游 token 上限。
const ATTACH_TEXT_LIMIT = 200000;

async function readAttachmentFile(file) {
  // 图片:走 image_url 多模态通道(七牛云实测单张 20MB 仍可接受)
  if (file.type.startsWith("image/")) {
    if (file.size > 10 * 1024 * 1024) throw new Error("单张图片请控制在 10MB 以内");
    return { kind: "image", name: file.name, url: await readImageFile(file) };
  }
  // 文档类体积限制(PDF/Word/Excel 在前端解析为文本,截断 20 万字符)
  if (file.size > 15 * 1024 * 1024) throw new Error("单个文档请控制在 15MB 以内");

  // PDF
  if (fileExt(file.name) === "pdf" || file.type === "application/pdf") {
    const pdfjs = await import("/assets/vendor/pdf.min.mjs?v=1");
    pdfjs.GlobalWorkerOptions.workerSrc = "/assets/vendor/pdf.worker.min.mjs?v=1";
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    let txt = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      txt += content.items.map((s) => s.str || "").join(" ") + "\n";
      if (txt.length > ATTACH_TEXT_LIMIT) break;
    }
    if (!txt.trim()) throw new Error("该 PDF 可能是扫描件,无法提取文字内容");
    return { kind: "text", name: file.name, text: txt.slice(0, ATTACH_TEXT_LIMIT) };
  }
  // Word .docx(mammoth 不支持老 .doc)
  if (fileExt(file.name) === "docx") {
    const arrayBuffer = await file.arrayBuffer();
    const result = await window.mammoth.extractRawText({ arrayBuffer });
    const txt = String(result.value || "");
    if (!txt.trim()) throw new Error("该 Word 文档无法提取文字内容");
    return { kind: "text", name: file.name, text: txt.slice(0, ATTACH_TEXT_LIMIT) };
  }
  // Excel .xlsx/.xls(SheetJS 逐 sheet 拼成 CSV 风格文本)
  if (["xlsx", "xls", "xlsm"].includes(fileExt(file.name))) {
    if (!window.XLSX) throw new Error("Excel 解析库未加载,请刷新页面重试");
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: "array" });
    let txt = "";
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const csv = window.XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      txt += `【工作表: ${sheetName}】\n${csv}\n\n`;
      if (txt.length > ATTACH_TEXT_LIMIT) break;
    }
    if (!txt.trim()) throw new Error("该 Excel 文件无法提取内容(可能为空)");
    return { kind: "text", name: file.name, text: txt.slice(0, ATTACH_TEXT_LIMIT) };
  }
  // 其余文本类
  if (isTextLikeFile(file.name)) {
    const txt = await file.text();
    if (!txt.trim()) throw new Error("该文件内容为空");
    return { kind: "text", name: file.name, text: txt.slice(0, ATTACH_TEXT_LIMIT) };
  }
  throw new Error("暂不支持该文件类型,请上传图片、PDF、Word、Excel 或文本文件");
}

// 把附件渲染成可移除的预览 HTML 片段(主输入框与编辑框共用)
function attachmentPreviewHtml(att) {
  if (!att) return "";
  if (att.kind === "image") {
    return `
      <img src="${att.url}" alt="${escapeHtml(att.name)}" />
      <span>${escapeHtml(att.name)}</span>
    `;
  }
  // 文本类:用文件图标 + 文件名
  return `
    <svg class="attach-file-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
    <span>${escapeHtml(att.name)}</span>
  `;
}

function messageAttachmentsHtml(message) {
  const attachments = normalizeAttachments(message?.attachments);
  const legacyAttachments = attachments.length
    ? attachments
    : message?.imageUrl
      ? [{ kind: "image", name: message.imageName || "图片", url: message.imageUrl }]
      : [];
  if (!legacyAttachments.length) return "";
  return `
    <div class="message-attachments">
      ${legacyAttachments.map((att) => `<div class="message-attachment">${attachmentPreviewHtml(att)}</div>`).join("")}
    </div>
  `;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeExternalUrl(value) {
  if (!value) return "";
  try {
    const parsed = new URL(String(value), window.location.origin);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

// 渲染消息内容:文字段透明背景,代码段白色圆角框包裹
// 流式兼容:未闭合的 ``` 代码块(只有开头无结尾)也渲染为白框
function renderMessageContent(text, { streaming = false } = {}) {
  if (!text) return "";
  const parts = text.split(/```/);
  let html = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      // 文字段
      const t = parts[i].trim();
      if (t) html += `<p>${escapeHtml(parts[i])}</p>`;
    } else {
      // 代码段:第一个换行前是语言名,后面是代码
      const nl = parts[i].indexOf("\n");
      const lang = nl >= 0 ? parts[i].slice(0, nl).trim() : "";
      const code = nl >= 0 ? parts[i].slice(nl + 1) : parts[i];
      html += `<div class="code-block"><div class="code-block-head"><span class="code-block-lang">${escapeHtml(lang || "code")}</span></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
    }
  }
  return html;
}

// 代码生成完成后,把代码折叠成一个「产物气泡」卡片
// 内联在消息内容中间(文字说明之间),宽度撑满消息区
// 左上角项目名 + 下方生成时间 + 右侧「打开代码预览」按钮
// 参数:block 代码块,idx 消息索引,ts 生成时间戳
function artifactBubbleHtml(block, idx, ts) {
  if (!block) return "";
  const lang = (block.lang || "code").toLowerCase();
  const ext = LANG_EXTENSIONS[lang] || "txt";
  const projectType = isWebCode(block) ? "网页" : (LANG_EXTENSIONS[lang] ? lang : "代码");
  const timeStr = ts ? new Date(ts).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  return `
    <div class="artifact-bubble" data-preview-idx="${idx}">
      <div class="artifact-bubble-icon">${isWebCode(block) ? "🌐" : "📄"}</div>
      <div class="artifact-bubble-info">
        <div class="artifact-bubble-name">${escapeHtml(projectType)}项目</div>
        <div class="artifact-bubble-meta">${escapeHtml(ext.toUpperCase())}${timeStr ? " · " + escapeHtml(timeStr) : ""}</div>
      </div>
      <button type="button" class="artifact-bubble-open" data-preview-idx="${idx}">
        打开代码预览
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
      </button>
    </div>`;
}

// 渲染已完成消息:文字段透明背景,代码段折叠为内联产物气泡(放在文字中间)
function renderCompletedContent(text, idx, ts) {
  if (!text) return "";
  const parts = text.split(/```/);
  let html = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      // 文字段
      const t = parts[i].trim();
      if (t) html += `<p>${escapeHtml(parts[i])}</p>`;
    } else {
      // 代码段 → 产物气泡(内联,替代代码块位置)
      const nl = parts[i].indexOf("\n");
      const lang = nl >= 0 ? parts[i].slice(0, nl).trim().toLowerCase() : "";
      const code = nl >= 0 ? parts[i].slice(nl + 1) : parts[i];
      html += artifactBubbleHtml({ lang, code }, idx, ts);
    }
  }
  return html;
}

function switchView(view) {
  state.view = view;
  $$(".view").forEach((node) => node.classList.toggle("hidden", node.id !== view));
  $$(".nav").forEach((node) => node.classList.toggle("active", node.dataset.view === view));
  const t = titles[view] || ["", ""];
  $("#viewTitle").textContent = t[0];
  $("#viewSubTitle").textContent = t[1];
  if (view === "agents-mgr") loadAdminAgents();
  if (view === "kb-mgr") loadAdminKnowledgeBases();
  if (view === "support-mgr") loadAdminSupport();
  if (view === "finance-monitor") loadFinanceMonitor();
  if (view === "billing-review") loadBillingReviews();
}

const mobileLayoutQuery = window.matchMedia("(max-width: 768px)");

function syncMobileOverlayLock() {
  const app = $("#customerApp");
  const locked = mobileLayoutQuery.matches && Boolean(
    app?.classList.contains("mobile-chat-history-open")
    || app?.classList.contains("mobile-preview-open"),
  );
  document.body.classList.toggle("mobile-overlay-open", locked);
}

function closeMobileChatHistory() {
  const app = $("#customerApp");
  app?.classList.remove("mobile-chat-history-open");
  $("#mobileConversationBtn")?.setAttribute("aria-expanded", "false");
  syncMobileOverlayLock();
}

function toggleMobileChatHistory() {
  if (!mobileLayoutQuery.matches) return;
  const app = $("#customerApp");
  if (!app) return;
  const open = app.classList.toggle("mobile-chat-history-open");
  $("#mobileConversationBtn")?.setAttribute("aria-expanded", String(open));
  syncMobileOverlayLock();
}

function switchCustomerView(view, { accountTab } = {}) {
  // 旧「充值」路由并入「账户」页，避免书签/外链 404
  if (view === "recharge") view = "usage";
  if (!customerTitles[view] || !document.getElementById(`c-${view}`)) view = "home";
  state.customerView = view;
  $("#customerApp")?.classList.toggle("customer-chat-active", view === "chat");
  const title = customerTitles[view] || customerTitles.home;
  $$(".customer-view").forEach((node) => node.classList.toggle("hidden", node.id !== `c-${view}`));
  $$(".customer-nav").forEach((node) => node.classList.toggle("active", node.dataset.cview === view));
  $("#cViewTitle").textContent = title[0];
  $("#cViewSubTitle").textContent = title[1];
  if ($("#mobileViewLabel")) $("#mobileViewLabel").textContent = title[0];
  closeMobileChatHistory();
  if (view === "square") loadModelSquare();
  if (view === "media") loadMediaConfig();
  if (view === "agents") loadCustomerAgents();
  if (view === "usage") loadCustomerApiKeyUsage();
  if (view === "chat" && !state.activeAgentId) {
    // 非智能体模式进对话页 → 隐藏 banner
    const banner = $("#activeAgentBanner");
    if (banner && !state.selectedAgent) banner.classList.add("hidden");
  }
  // 跳转到账户中心时可指定要激活的内部 tab（如工作台"创建 API Key"直接切到密钥 tab）
  if (view === "account" && accountTab) {
    const bar = document.querySelector('#c-account .yb-tabs');
    const tab = bar?.querySelector(`.yb-tab[data-tab="${accountTab}"]`);
    if (tab) tab.click();
  }
}

// ===== FX 动效模块(粒子 / 滚动揭示 / 顶栏 / 数字滚动)纯 vanilla,reduced-motion 降级 =====
const ybPrefersReduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function ybInitReveal(extraSel) {
  const els = extraSel ? $$(extraSel) : $$("[data-reveal]");
  if (!els.length) return;
  if (ybPrefersReduced() || !("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } });
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
  els.forEach((e) => io.observe(e));
}

function ybInitTopnavScroll() {
  const nav = document.querySelector(".topnav[data-topnav='landing']");
  if (!nav) return;
  let ticking = false;
  const update = () => { nav.classList.toggle("scrolled", window.scrollY > 24); ticking = false; };
  update();
  window.addEventListener("scroll", () => { if (ticking) return; ticking = true; requestAnimationFrame(update); }, { passive: true });
}

function ybInitHeroFx(cv) {
  cv = cv || document.getElementById("heroFx");
  if (!cv || ybPrefersReduced()) return;
  const ctx = cv.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  let w = 0, h = 0, pts = [], raf = null, running = false, intersecting = true;
  const N = Math.max(28, Math.min(70, Math.floor(window.innerWidth / 18)));
  const resize = () => { w = cv.clientWidth; h = cv.clientHeight; if (!w || !h) return; cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  const build = () => { pts = Array.from({ length: N }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .35, vy: (Math.random() - .5) * .35 })); };
  const step = () => {
    ctx.clearRect(0, 0, w, h);
    for (const p of pts) { p.x += p.vx; p.y += p.vy; if (p.x < 0 || p.x > w) p.vx *= -1; if (p.y < 0 || p.y > h) p.vy *= -1; }
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 14000) { ctx.strokeStyle = `rgba(129,140,248,${(1 - d2 / 14000) * .22})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      }
    }
    for (const p of pts) { ctx.fillStyle = "rgba(167,139,250,.85)"; ctx.beginPath(); ctx.arc(p.x, p.y, 1.6, 0, 6.283); ctx.fill(); }
    raf = requestAnimationFrame(step);
  };
  const start = () => { if (running || !w || !h) return; running = true; raf = requestAnimationFrame(step); };
  const stop = () => { running = false; if (raf) cancelAnimationFrame(raf); raf = null; if (w && h) ctx.clearRect(0, 0, w, h); };
  resize(); build();
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((e) => { intersecting = e[0].isIntersecting; (intersecting && !document.hidden) ? start() : stop(); }, { threshold: 0 });
    io.observe(cv);
    document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); else if (intersecting) start(); });
  }
  window.addEventListener("resize", () => { resize(); build(); });
  start();
}

// 数字滚动:解析文本首段数字,0→目标 easeOutCubic,保留前后缀;非数字/0 跳过
function ybCountUp(el) {
  if (!el || el.dataset.ybCounted) return;
  const raw = (el.textContent || "").trim();
  const m = raw.match(/^([^\d-]*)([\d,]+(?:\.\d+)?)(.*)$/);
  if (!m) { el.dataset.ybCounted = "1"; return; }
  const prefix = m[1], numRaw = m[2], suffix = m[3];
  const target = parseFloat(numRaw.replace(/,/g, ""));
  el.dataset.ybCounted = "1";
  if (!isFinite(target) || target <= 0 || ybPrefersReduced()) return;
  const decPart = numRaw.split(".")[1] || "";
  const fmt = (v) => (decPart ? v.toFixed(decPart.length) : String(Math.round(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const dur = 1100, t0 = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / dur);
    const e = 1 - Math.pow(1 - p, 3);
    el.textContent = prefix + fmt(target * e) + suffix;
    if (p < 1) requestAnimationFrame(tick); else el.textContent = raw;
  };
  requestAnimationFrame(tick);
}
function ybPulse(sel) { $$(sel).forEach(ybCountUp); }

// Phase C: 卡片 3D 倾斜(桌面 pointer 跟随鼠标,reduced-motion/触屏跳过)
function ybInitTilt() {
  if (ybPrefersReduced() || !window.matchMedia("(pointer:fine)").matches) return;
  $$(".landing-card").forEach((card) => {
    let frame = 0;
    let nextPoint = null;

    card.addEventListener("pointermove", (ev) => {
      const r = card.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      const y = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
      nextPoint = { x, y };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!nextPoint) return;
        const { x: nx, y: ny } = nextPoint;
        card.style.setProperty("--mx", (nx * 100).toFixed(1) + "%");
        card.style.setProperty("--my", (ny * 100).toFixed(1) + "%");
      });
    }, { passive: true });

    const reset = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      nextPoint = null;
      card.style.setProperty("--mx", "50%");
      card.style.setProperty("--my", "50%");
    };
    card.addEventListener("pointerleave", reset);
    card.addEventListener("pointercancel", reset);
  });
}

function initMotion() { ybInitReveal(); ybInitTopnavScroll(); ybInitHeroFx(); ybInitTilt(); }

async function init() {
  if (isAdminPortal) $("#adminLoginForm")?.classList.remove("hidden");

  function showAuth(which) {
    $("#loginForm").classList.toggle("hidden", which !== "login");
    $("#registerForm").classList.toggle("hidden", which !== "register");
    $("#forgotForm").classList.toggle("hidden", which !== "forgot");
  }

  $("#showRegister").addEventListener("click", () => showAuth("register"));
  $("#showForgot").addEventListener("click", () => showAuth("forgot"));
  $$(".backLogin").forEach((button) => button.addEventListener("click", () => showAuth("login")));

  const adminLoginButton = $("#showAdminLogin");
  if (adminLoginButton) adminLoginButton.addEventListener("click", () => $("#adminLoginForm").classList.remove("hidden"));
  $("#hideAdminLogin").addEventListener("click", () => $("#adminLoginForm").classList.add("hidden"));

  // 落地页:顶栏/Hero 按钮打开登录浮层
  function openAuth(which) {
    showAuth(which);
    const ov = $("#authOverlay");
    if (ov) ov.classList.add("open");
  }
  const authClose = $("#authClose");
  if (authClose) authClose.addEventListener("click", () => $("#authOverlay")?.classList.remove("open"));
  const authOverlayEl = $("#authOverlay");
  if (authOverlayEl) {
    authOverlayEl.addEventListener("click", (e) => {
      if (e.target === authOverlayEl) authOverlayEl.classList.remove("open");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && authOverlayEl.classList.contains("open")) {
        authOverlayEl.classList.remove("open");
      }
    });
  }
  const wireAuth = (sel, which) => { const el = $(sel); if (el) el.addEventListener("click", () => openAuth(which)); };
  wireAuth("#topnavLoginBtn", "login");
  wireAuth("#topnavRegisterBtn", "register");
  wireAuth("#heroLoginBtn", "login");
  // Hero 的「立即体验」统一打开登录层，注册可在其中完成。
  const heroExp = $("#heroRegisterBtn");
  if (heroExp) heroExp.addEventListener("click", () => openAuth("login"));

  initMotion(); // 落地页:粒子 canvas / 滚动揭示 / 顶栏透明→实色(数字滚动在 Phase B 挂载)

  $("#loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#loginError").textContent = "";
    try {
      await request("/api/customer/login", {
        method: "POST",
        body: JSON.stringify(formData(event.currentTarget)),
      });
      // 登录完成后始终进入控制台；落地页快捷入口保留其目标页面。
      $("#authOverlay")?.classList.remove("open");
      await loadCustomer();
      $("#login").classList.add("hidden");
      $("#customerApp").classList.remove("hidden");
      switchCustomerView(pendingView || "home");
      pendingView = null;
    } catch (error) {
      $("#loginError").textContent = error.message;
    }
  });

  $("#adminLoginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#adminLoginError").textContent = "";
    try {
      await request("/api/login", {
        method: "POST",
        body: JSON.stringify(formData(event.currentTarget)),
      });
      $("#login").classList.add("hidden");
      $("#adminApp").classList.remove("hidden");
      await loadAdmin();
    } catch (error) {
      $("#adminLoginError").textContent = error.message;
    }
  });

  $("#registerForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#registerError").textContent = "";
    try {
      await request("/api/customer/register", {
        method: "POST",
        body: JSON.stringify(formData(event.currentTarget)),
      });
      $("#authOverlay")?.classList.remove("open");
      await loadCustomer();
      toast("注册成功");
      $("#login").classList.add("hidden");
      $("#customerApp").classList.remove("hidden");
      switchCustomerView(pendingView || "home");
      pendingView = null;
    } catch (error) {
      $("#registerError").textContent = error.message;
    }
  });

  $("#sendCodeBtn").addEventListener("click", async () => {
    const email = $("#registerForm input[name='email']").value.trim();
    const err = $("#registerError");
    err.textContent = "";
    if (!email) { err.textContent = "请先填写邮箱"; return; }
    const btn = $("#sendCodeBtn");
    btn.disabled = true;
    try {
      await request("/api/customer/send-code", { method: "POST", body: JSON.stringify({ email }) });
      toast("验证码已发送，请到邮箱查收");
      let n = 60;
      btn.textContent = `${n} 秒后可重发`;
      const timer = setInterval(() => {
        n -= 1;
        if (n <= 0) { clearInterval(timer); btn.disabled = false; btn.textContent = "获取验证码"; }
        else btn.textContent = `${n} 秒后可重发`;
      }, 1000);
    } catch (error) {
      btn.disabled = false;
      btn.textContent = "获取验证码";
      err.textContent = error.message;
    }
  });

  $("#forgotForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("#forgotError").textContent = "";
    $("#forgotResult").classList.add("hidden");
    try {
      const result = await request("/api/customer/forgot-password", {
        method: "POST",
        body: JSON.stringify(formData(event.currentTarget)),
      });
      if (result.temporaryPassword) {
        $("#forgotResult").textContent = `临时密码：${result.temporaryPassword}`;
      } else {
        $("#forgotResult").textContent = "如果该邮箱存在，系统已处理重置请求。";
      }
      $("#forgotResult").classList.remove("hidden");
    } catch (error) {
      $("#forgotError").textContent = error.message;
    }
  });

  $$(".nav").forEach((node) => node.addEventListener("click", () => switchView(node.dataset.view)));
  $("#supportKbNewBtn")?.addEventListener("click", () => openSupportKnowledgeEditor());
  $("#supportKbClose")?.addEventListener("click", closeSupportKnowledgeEditor);
  $("#supportKbCancelBtn")?.addEventListener("click", closeSupportKnowledgeEditor);
  $("#supportKbOverlay")?.addEventListener("click", (event) => {
    if (event.target.id === "supportKbOverlay") closeSupportKnowledgeEditor();
  });
  $("#supportKbSearch")?.addEventListener("input", renderSupportKnowledgeRows);
  $("#supportKbCategoryFilter")?.addEventListener("change", renderSupportKnowledgeRows);
  $("#supportKbVisibilityFilter")?.addEventListener("change", renderSupportKnowledgeRows);
  $("#supportKbStatusFilter")?.addEventListener("change", renderSupportKnowledgeRows);
  $("#supportKbRows")?.addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-support-edit]");
    if (editButton) {
      openSupportKnowledgeEditor(editButton.dataset.supportEdit);
      return;
    }
    const workflowButton = event.target.closest("[data-support-workflow]");
    if (workflowButton) {
      try {
        await request(`/api/admin/support/knowledge/${encodeURIComponent(workflowButton.dataset.supportId)}/workflow`, { method: "POST", body: JSON.stringify({ action: workflowButton.dataset.supportWorkflow }) });
        await loadAdminSupport();
        toast("知识发布状态已更新");
      } catch (error) { toast(error.message || "状态更新失败"); }
      return;
    }
    const versionButton = event.target.closest("[data-support-versions]");
    if (versionButton) { openSupportVersions(versionButton.dataset.supportVersions); return; }
    const deleteButton = event.target.closest("[data-support-delete]");
    if (!deleteButton || !confirm("确定删除这条客服知识吗？删除后客服端将不再使用该答案。")) return;
    try {
      await request(`/api/admin/support/knowledge/${encodeURIComponent(deleteButton.dataset.supportDelete)}`, { method: "DELETE" });
      await loadAdminSupport();
      toast("知识已删除，客服端将在 60 秒内同步");
    } catch (error) {
      toast(error.message || "删除失败");
    }
  });
  $("#supportUnmatchedRows")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-support-convert]");
    const deleteButton = event.target.closest("[data-support-unmatched-delete]");
    if (deleteButton) {
      try { await request(`/api/admin/support/unmatched/${encodeURIComponent(deleteButton.dataset.supportUnmatchedDelete)}`, { method: "DELETE" }); await loadAdminSupport(); toast("已忽略无效问题"); } catch (error) { toast(error.message || "操作失败"); }
      return;
    }
    if (!button) return;
    try {
      await request(`/api/admin/support/unmatched/${encodeURIComponent(button.dataset.supportConvert)}/convert`, { method: "POST", body: JSON.stringify({}) });
      await loadAdminSupport();
      toast("已创建知识草稿，请编辑答案后送审");
    } catch (error) { toast(error.message || "转换失败"); }
  });
  $("#supportVersionClose")?.addEventListener("click", closeSupportVersions);
  $("#supportVersionOverlay")?.addEventListener("click", (event) => { if (event.target.id === "supportVersionOverlay") closeSupportVersions(); });
  $("#supportVersionList")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-support-rollback]");
    if (!button || !confirm("确定恢复这个历史版本吗？当前内容会自动保存为新版本。")) return;
    try {
      await request(`/api/admin/support/knowledge/${encodeURIComponent(button.dataset.supportId)}/rollback`, { method: "POST", body: JSON.stringify({ versionId: button.dataset.supportRollback }) });
      closeSupportVersions(); await loadAdminSupport(); toast("知识已恢复");
    } catch (error) { toast(error.message || "恢复失败"); }
  });
  $("#supportKbForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = $("#supportKbSaveBtn");
    const entryId = form.elements.id.value;
    const payload = {
      category: form.elements.category.value,
      visibility: form.elements.visibility.value,
      status: form.elements.status.value,
      priority: Number(form.elements.priority.value || 0),
      question: form.elements.question.value,
      keywords: form.elements.keywords.value,
      answer: form.elements.answer.value,
      quick: form.elements.quick.checked,
      handoff: form.elements.handoff.checked,
    };
    button.disabled = true;
    button.textContent = "保存中…";
    try {
      await request(entryId
        ? `/api/admin/support/knowledge/${encodeURIComponent(entryId)}`
        : "/api/admin/support/knowledge", {
        method: entryId ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      closeSupportKnowledgeEditor();
      await loadAdminSupport();
      toast("知识已保存，客服端将在 60 秒内同步");
    } catch (error) {
      toast(error.message || "保存失败");
    } finally {
      button.disabled = false;
      button.textContent = "保存知识";
    }
  });
  $("#supportRequestRows")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-support-ticket-edit]");
    if (button) openSupportTicketAdmin(button.dataset.supportTicketEdit);
  });
  $("#supportTicketAdminClose")?.addEventListener("click", closeSupportTicketAdmin);
  $("#supportTicketAdminCancel")?.addEventListener("click", closeSupportTicketAdmin);
  $("#supportTicketOverlay")?.addEventListener("click", (event) => { if (event.target.id === "supportTicketOverlay") closeSupportTicketAdmin(); });
  $("#supportTicketAdminForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request(`/api/admin/support/requests/${encodeURIComponent(form.elements.id.value)}`, { method: "PATCH", body: JSON.stringify({ status: form.elements.status.value, priority: form.elements.priority.value, assignee: form.elements.assignee.value, adminNote: form.elements.adminNote.value, resolution: form.elements.resolution.value }) });
      closeSupportTicketAdmin(); await loadAdminSupport(); toast("人工客服请求已更新");
    } catch (error) { toast(error.message || "保存失败"); }
  });
  $$(".customer-nav, .jump-view").forEach((node) =>
    node.addEventListener("click", () => switchCustomerView(node.dataset.cview, { accountTab: node.dataset.accountTab })),
  );
  $("#mobileConversationBtn")?.addEventListener("click", toggleMobileChatHistory);
  $("#mobileChatBackdrop")?.addEventListener("click", closeMobileChatHistory);
  $("#conversationList")?.addEventListener("click", (event) => {
    if (event.target.closest(".conv-item")) closeMobileChatHistory();
  });
  window.addEventListener("resize", () => {
    if (!mobileLayoutQuery.matches) {
      closeMobileChatHistory();
    }
  }, { passive: true });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    closeMobileChatHistory();
  });

  $("#backToHome").addEventListener("click", () => switchCustomerView("home"));
  // 页面内 tab 切换（账户 / 账户中心）
  $$(".yb-tabs").forEach((bar) =>
    bar.addEventListener("click", (event) => {
      const tab = event.target.closest(".yb-tab");
      if (!tab) return;
      const container = bar.closest(".customer-view");
      bar.querySelectorAll(".yb-tab").forEach((n) => n.classList.toggle("active", n === tab));
      container.querySelectorAll(".yb-tab-panel").forEach((p) =>
        p.classList.toggle("active", p.dataset.panel === tab.dataset.tab),
      );
    }),
  );
  $("#refreshBtn").addEventListener("click", loadAdmin);
  $("#billingReviewRefresh")?.addEventListener("click", loadBillingReviews);
  $("#billingReviewList")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-billing-review-action]");
    if (!button || button.disabled) return;
    const kind = String(button.dataset.billingReviewKind || "");
    const action = String(button.dataset.billingReviewAction || "");
    const id = String(button.dataset.billingReviewId || "");
    if (!["tool", "media"].includes(kind) || !["settle", "refund"].includes(action) || !id) return;
    const actionLabel = action === "settle" ? "结算" : "退款";
    if (!confirm(`确认将这条${kind === "tool" ? "工具" : "媒体"}记录人工标记为${actionLabel}吗？此操作会写入正式额度账本。`)) return;
    button.disabled = true;
    try {
      await request(`/api/admin/billing-reviews/${kind}`, {
        method: "POST",
        body: JSON.stringify({
          id,
          action,
          ...(kind === "tool" ? { billingId: id } : { mediaTaskId: id }),
        }),
      });
      toast(`人工${actionLabel}已完成`);
      await Promise.allSettled([loadBillingReviews(), loadAdmin()]);
    } catch (error) {
      toast(error.message || `人工${actionLabel}失败`);
      button.disabled = false;
    }
  });
  $("#apiKeyUsageRefresh")?.addEventListener("click", loadCustomerApiKeyUsage);
  $("#usageRecordsRefresh")?.addEventListener("click", async () => {
    try {
      state.customer = await request("/api/customer/me");
      renderCustomer();
      toast("调用记录已刷新");
    } catch (error) {
      toast(error.message || "刷新失败");
    }
  });
  $("#fmRefreshBtn")?.addEventListener("click", () => loadFinanceMonitor());
  $("#fmDaysSelect")?.addEventListener("change", () => loadFinanceMonitor());
  setInterval(() => state.view === "finance-monitor" && state.admin && loadFinanceMonitor({ silent: true }), 30_000);
  // 财务监控明细 Tab
  state.fmDetailTab = "overview";
  $$(".fm-detail-tab").forEach((tab) => tab.addEventListener("click", () => {
    $$(".fm-detail-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    state.fmDetailTab = tab.dataset.fmTab;
    if (state.fmDetailTab !== "overview") loadFmDetail(state.fmDetailTab);
    else $("#fmDetailTable").innerHTML = "";
  }));
  $("#fmDetailRefreshBtn")?.addEventListener("click", () => {
    if (state.fmDetailTab && state.fmDetailTab !== "overview") loadFmDetail(state.fmDetailTab);
  });
  $("#fmExportBtn")?.addEventListener("click", exportFmDetail);
  $$(".logoutBtn").forEach((button) =>
    button.addEventListener("click", async () => {
      await request("/api/logout", { method: "POST" });
      location.reload();
    }),
  );

  $("#userForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await request("/api/users", { method: "POST", body: JSON.stringify(formData(event.currentTarget)) });
    event.currentTarget.reset();
    await loadAdmin();
    toast(`用户已创建，初始密码：${result.password}`);
  });

  $("#deleteUserForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const userId = String(form.elements.userId.value || "");
    const password = String(form.elements.password.value || "");
    const submitButton = form.querySelector("button[type='submit']");
    $("#deleteUserError").textContent = "";
    submitButton.disabled = true;
    try {
      await request(`/api/users/${encodeURIComponent(userId)}`, {
        method: "DELETE",
        body: JSON.stringify({ password }),
      });
      closeDeleteUserModal();
      await loadAdmin();
      toast("账户已删除，相关登录会话和 API Key 已停用");
    } catch (error) {
      $("#deleteUserError").textContent = error.message || "删除账户失败";
    } finally {
      submitButton.disabled = false;
    }
  });
  $("#deleteUserClose")?.addEventListener("click", closeDeleteUserModal);
  $("#deleteUserCancel")?.addEventListener("click", closeDeleteUserModal);
  $("#deleteUserOverlay")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeDeleteUserModal();
  });

  $("#rechargeSettingsForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const current = adminRechargeFormState();
    if (!current) return;
    await request("/api/admin/recharge-settings", {
      method: "PATCH",
      body: JSON.stringify({
        amounts: current.form.elements.amounts.value,
        defaultAmount: current.defaultAmount,
        rechargeNotice: current.form.elements.rechargeNotice.value,
      }),
    });
    await loadAdmin();
    toast("充值设置已同步到用户页面");
  });
  $("#rechargeSettingsForm input[name='amounts']")?.addEventListener("input", () => syncAdminRechargeFormPreview({ rebuildDefault: true }));
  $("#adminRechargeDefault")?.addEventListener("change", () => syncAdminRechargeFormPreview());

  // 知识库管理(后台)
  $("#newKbBtn")?.addEventListener("click", () => openKbEditor(null));
  $("#kbEditClose")?.addEventListener("click", () => { $("#kbEditOverlay").style.display = "none"; });
  $("#kbCancelBtn")?.addEventListener("click", () => { $("#kbEditOverlay").style.display = "none"; });
  $("#kbEditOverlay")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.style.display = "none"; });
  $("#kbEditForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = formData(event.currentTarget);
    const method = data.id ? "PUT" : "POST";
    const path = data.id ? `/api/knowledge-bases/${data.id}` : "/api/knowledge-bases";
    await request(path, { method, body: JSON.stringify(data) });
    $("#kbEditOverlay").style.display = "none";
    await loadAdminKnowledgeBases();
    toast(method === "PUT" ? "知识库已更新" : "知识库已创建");
  });
  $("#kbDocsClose")?.addEventListener("click", () => { $("#kbDocsOverlay").style.display = "none"; });
  $("#kbDocsOverlay")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.style.display = "none"; });
  $("#kbFileInput")?.addEventListener("change", handleKbFileUpload);

  // 智能体管理(后台)
  $("#newAgentBtn")?.addEventListener("click", () => openAgentEditor(null));
  $("#agentEditClose")?.addEventListener("click", () => { $("#agentEditOverlay").style.display = "none"; });
  $("#agentCancelBtn")?.addEventListener("click", () => { $("#agentEditOverlay").style.display = "none"; });
  $("#agentEditOverlay")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.style.display = "none"; });
  $("#agentEditForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = formData(event.currentTarget);
    // checkbox 未勾选时 FormData 不含该字段,这里显式转 boolean(默认勾选)
    data.enableTools = Boolean(event.currentTarget.enableTools?.checked ?? true);
    const method = data.id ? "PUT" : "POST";
    const path = data.id ? `/api/agents/${data.id}` : "/api/agents";
    await request(path, { method, body: JSON.stringify(data) });
    $("#agentEditOverlay").style.display = "none";
    await loadAdminAgents();
    toast(method === "PUT" ? "智能体已更新" : "智能体已创建");
  });
  // 智能体搜索(用户端)
  $("#agentSearch")?.addEventListener("input", renderAgentGrid);

  $("#rechargeForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = formData(event.currentTarget);
    if (data.fundingSource === "offline_payment" && !String(data.tradeNo || "").trim()) {
      toast("线下收款必须填写支付参考号");
      return;
    }
    await request("/api/recharges", { method: "POST", body: JSON.stringify(data) });
    await loadAdmin();
    toast(data.fundingSource === "offline_payment" ? "线下收款已入账" : "余额调整已完成");
  });

  $("#adminUsageUserSearch")?.addEventListener("input", renderUsage);
  $("#adminUsageModelFilter")?.addEventListener("change", renderUsage);

  $("#settingsForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    await request("/api/settings", { method: "PATCH", body: JSON.stringify(formData(event.currentTarget)) });
    await loadAdmin();
    toast("设置已保存");
  });

  $("#syncModelsBtn").addEventListener("click", async () => {
    const result = await request("/api/admin/sync-models", { method: "POST" });
    await loadAdmin();
    toast(`已同步 ${result.models.length} 个模型`);
  });

  $("#configurePricingBtn").addEventListener("click", async () => {
    if (!confirm("确定把常用模型价格写入 New API 的 ModelRatio 配置吗？")) return;
    const result = await request("/api/admin/configure-pricing", { method: "POST" });
    await loadAdmin();
    toast(`已配置 ${result.updated} 个模型价格`);
  });

  function syncRechargePayable() {
    const amountInput = $("#rcAmountInput") || $("#walletRechargeForm input[name=amount]");
    const payable = $("#rcPayable");
    if (!amountInput || !payable) return;
    const amount = Number(amountInput.value || 0);
    payable.textContent = formatYuan(amount > 0 ? amount : 0, true);
  }

  function selectRechargeAmount(amount, { custom = false } = {}) {
    const amountInput = $("#rcAmountInput");
    const customWrap = $("#rcCustomWrap");
    const customInput = $("#rcCustomAmount");
    $$(".rc-amount-btn").forEach((btn) => {
      const active = custom ? btn.dataset.amount === "custom" : String(btn.dataset.amount) === String(amount);
      btn.classList.toggle("is-active", active);
    });
    if (customWrap) customWrap.classList.toggle("hidden", !custom);
    if (custom) {
      if (customInput && amountInput) {
        const v = Number(customInput.value || 0);
        amountInput.value = v > 0 ? String(v) : "";
      }
    } else if (amountInput) {
      amountInput.value = String(amount);
      if (customInput) customInput.value = "";
    }
    syncRechargePayable();
  }

  function selectRechargePayType(payType) {
    const input = $("#rcPayTypeInput");
    if (input) input.value = payType;
    $$(".rc-pay-btn").forEach((btn) => {
      const active = btn.dataset.pay === payType;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  $("#rcAmountGrid")?.addEventListener("click", (event) => {
    const button = event.target.closest(".rc-amount-btn");
    if (!button) return;
    if (button.dataset.amount === "custom") {
      selectRechargeAmount(0, { custom: true });
      $("#rcCustomAmount")?.focus();
      return;
    }
    selectRechargeAmount(button.dataset.amount);
  });
  $("#rcCustomAmount")?.addEventListener("input", () => {
    const amountInput = $("#rcAmountInput");
    const v = Number($("#rcCustomAmount")?.value || 0);
    if (amountInput) amountInput.value = v > 0 ? String(v) : "";
    syncRechargePayable();
  });
  $$(".rc-pay-btn").forEach((button) => {
    button.addEventListener("click", () => selectRechargePayType(button.dataset.pay));
  });
  $("#rcJumpOrders")?.addEventListener("click", () => {
    const ordersPanel = document.querySelector("#c-usage #cOrdersTable");
    ordersPanel?.closest("section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  syncRechargePayable();

  $("#walletRechargeForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = formData(form);
    const amount = Number(fd.amount || 0);
    if (!(amount > 0)) {
      toast("请选择或输入有效的充值金额");
      return;
    }
    const submitBtn = $("#rcSubmitBtn");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const result = await request("/api/customer/recharges", {
        method: "POST",
        body: JSON.stringify(fd),
      });
      await loadCustomer();
      // 微信支付:弹出二维码 + 轮询入账
      if (result.codeUrl) {
        showWechatQR(result.codeUrl, result.order.id);
        return;
      }
      const { payUrl, payForm } = result;
      if (payForm) {
        submitPayForm(payForm);
        toast("正在跳转支付宝，付款成功后余额会自动到账");
      } else if (payUrl) {
        window.open(payUrl, "_blank");
        toast("正在跳转支付，付款成功后余额会自动到账");
      } else {
        toast("在线支付暂不可用或未返回支付链接，充值申请已提交，请等待后台确认或联系客服");
      }
    } catch (err) {
      toast(err.message || "发起支付失败，请稍后重试或联系客服");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  $("#invoiceForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const orderIds = Array.from(form.querySelectorAll("input[name='orderIds']:checked")).map((el) => el.value);
    if (!orderIds.length) {
      toast("请至少勾选一笔要开票的订单");
      return;
    }
    const payload = {
      orderIds,
      kind: "enterprise",
      type: "vat_normal",
      title: form.elements.title.value.trim(),
      taxNo: form.elements.taxNo.value.trim(),
      email: form.elements.email.value.trim(),
    };
    if (!payload.title) { toast("请填写企业抬头"); return; }
    if (!payload.taxNo) { toast("请填写税号"); return; }
    try {
      await request("/api/customer/invoices", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      await loadCustomer();
      toast(orderIds.length > 1 ? `发票申请已提交(合并 ${orderIds.length} 单)` : "发票申请已提交,等待后台处理");
    } catch (err) {
      toast(err.message || "提交失败");
    }
  });

  // 管理端发票批量审批绑定(一次性)
  const invSelectAll = $("#invSelectAll");
  if (invSelectAll && !invSelectAll.dataset.bound) {
    invSelectAll.dataset.bound = "1";
    invSelectAll.addEventListener("change", () => {
      $$(".inv-select").forEach((cb) => { cb.checked = invSelectAll.checked; });
    });
  }
  for (const btnId of ["invBatchApprove", "invBatchReject"]) {
    const btn = document.getElementById(btnId);
    if (!btn || btn.dataset.bound) continue;
    btn.dataset.bound = "1";
    btn.addEventListener("click", async () => {
      const ids = Array.from($$(".inv-select:checked")).map((cb) => cb.value);
      if (!ids.length) { toast("请先勾选待审批的发票"); return; }
      const action = btnId === "invBatchApprove" ? "approve" : "reject";
      const adminNote = action === "reject" ? (prompt(`批量驳回 ${ids.length} 条,原因(可留空)`) || "") : "";
      try {
        const r = await request("/api/invoices/batch", { method: "POST", body: JSON.stringify({ ids, action, adminNote }) });
        await loadAdmin();
        const okCount = (r.results || []).filter((x) => x.ok).length;
        toast(`批量${action === "approve" ? "通过" : "驳回"}完成(${okCount}/${ids.length})`);
      } catch (err) {
        toast(err.message || "批量操作失败");
      }
    });
  }

  $("#customerKeyForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const selectedModels = Array.from(form.querySelectorAll("input[name='modelLimits']:checked")).map((input) => input.value);
    const result = await request("/api/customer/api-keys", {
      method: "POST",
      body: JSON.stringify({ name: form.elements.name.value || "API Key", modelLimits: selectedModels }),
    });
    $("#newKeyBox").classList.remove("hidden");
    $("#newKeyBox").textContent = `请立即复制保存：${result.key}`;
    form.reset();
    $("#modelPicker").classList.add("hidden");
    updateSelectedModelCount();
    await loadCustomer();
  });

  $("#toggleModelPicker").addEventListener("click", () => {
    $("#modelPicker").classList.toggle("hidden");
  });

  $("#modelFilter").addEventListener("input", (event) => {
    const keyword = event.currentTarget.value.trim().toLowerCase();
    $$("#cModelOptions .check-item").forEach((item) => {
      item.classList.toggle("hidden", keyword && !item.textContent.toLowerCase().includes(keyword));
    });
  });

  $("#cModelOptions").addEventListener("change", updateSelectedModelCount);

  $("#redeemForm").addEventListener("submit", (event) => {
    event.preventDefault();
    event.currentTarget.reset();
    toast("兑换功能已预留，后续可接入卡密或活动码接口");
  });

  // 聊天厂商选择器交互（左上）
  const vendorBtn = $("#chatVendorBtn");
  const vendorDropdown = $("#chatVendorDropdown");
  const vendorList = $("#chatVendorList");

  if (vendorBtn && vendorDropdown) {
    vendorBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      vendorDropdown.classList.toggle("hidden");
    });
    document.addEventListener("click", (e) => {
      if (!vendorBtn.contains(e.target) && !vendorDropdown.contains(e.target)) {
        vendorDropdown.classList.add("hidden");
      }
    });
  }

  if (vendorList) {
    vendorList.addEventListener("click", (e) => {
      const opt = e.target.closest(".vendor-card-item");
      if (!opt) return;
      selectVendor(opt.dataset.vendor);
      vendorDropdown.classList.add("hidden");
    });
  }

  // 顶部导航栏折叠/展开:收起"模型广场/智能体"等导航按钮,对话区域向上扩展
  const navToggleBtn = $("#navToggleBtn");
  const navToggleHome = navToggleBtn?.parentElement;
  const navToggleHeader = $("#customerApp .portal-topbar");
  function syncTopnavToggle(collapsed) {
    if (!navToggleBtn || !navToggleHome || !navToggleHeader) return;
    const target = collapsed ? navToggleHeader : navToggleHome;
    if (navToggleBtn.parentElement !== target) {
      if (collapsed) target.prepend(navToggleBtn);
      else target.append(navToggleBtn);
    }
    navToggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }
  function toggleTopnav() {
    const app = $("#customerApp");
    if (!app) return;
    const collapsed = app.classList.toggle("nav-collapsed");
    localStorage.setItem("ybyun_nav_collapsed", collapsed ? "1" : "0");
    navToggleBtn?.setAttribute("title", collapsed ? "展开导航" : "收起导航");
    navToggleBtn?.setAttribute("aria-label", collapsed ? "展开导航" : "收起导航");
    syncTopnavToggle(collapsed);
  }
  navToggleBtn?.addEventListener("click", (e) => { e.stopPropagation(); toggleTopnav(); });
  const initiallyCollapsed = localStorage.getItem("ybyun_nav_collapsed") === "1";
  if (initiallyCollapsed) {
    $("#customerApp")?.classList.add("nav-collapsed");
    navToggleBtn?.setAttribute("title", "展开导航");
    navToggleBtn?.setAttribute("aria-label", "展开导航");
  }
  syncTopnavToggle(initiallyCollapsed);

  // 聊天模型选择器交互（左下）
  const modelBtn = $("#chatModelBtn");
  const modelDropdown = $("#chatModelDropdown");
  const modelList = $("#chatModelList");

  if (modelBtn && modelDropdown) {
    modelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      modelDropdown.classList.toggle("hidden");
      if (!modelDropdown.classList.contains("hidden")) {
        const models = (vendorSummary(state.chatModels)[state.selectedVendor]) || [];
        renderChatModelList(models);
        // 用 fixed 定位把下拉窗口从 overflow:hidden 祖先链中解放出来,
        // 否则 .chat-main / .chat-panel 的 overflow:hidden 会裁掉向上展开的下拉。
        const rect = modelBtn.getBoundingClientRect();
        modelDropdown.style.position = "fixed";
        modelDropdown.style.top = "auto";
        modelDropdown.style.bottom = `${window.innerHeight - rect.top + 6}px`;
        modelDropdown.style.left = `${rect.left}px`;
        modelDropdown.style.zIndex = "9999";
      }
    });
    document.addEventListener("click", (e) => {
      if (!modelBtn.contains(e.target) && !modelDropdown.contains(e.target)) {
        modelDropdown.classList.add("hidden");
      }
      if (!e.target.closest(".chat-welcome-model")) {
        document.querySelectorAll(".chat-welcome-model-menu").forEach((menu) => menu.classList.add("hidden"));
        document.querySelectorAll(".chat-welcome-model-btn").forEach((btn) => btn.setAttribute("aria-expanded", "false"));
      }
    });
  }

  if (modelList) {
    modelList.addEventListener("click", (e) => {
      const opt = e.target.closest(".chat-model-option");
      if (!opt) return;
      const model = opt.dataset.model;
      selectChatModel(model);
      modelDropdown.classList.add("hidden");
    });
  }

  const taskStrip = $("#chatTaskStrip");
  if (taskStrip) {
    taskStrip.addEventListener("click", (event) => {
      const button = event.target.closest(".chat-task-btn");
      if (!button) return;
      selectChatTaskMode(button.dataset.task);
      // 切换任务模式时清空输入框:用户可能先点了中央功能块,输入框里
      // 残留着功能块预设文案,切任务后应回到该任务的空白占位态。
      const input = $("#chatInput");
      if (input) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      }
    });
  }

  $("#conversationSearch")?.addEventListener("input", renderConversationList);
  $("#chatWorkspaceTabs")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-chat-workspace]");
    if (button) switchChatWorkspace(button.dataset.chatWorkspace);
  });
  $("#refreshArtifactCenter")?.addEventListener("click", loadArtifactCenter);
  $("#chatFileCenter")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-reuse-file]");
    if (!button) return;
    const file = workspaceFiles().find((item) => item.workspaceKey === button.dataset.reuseFile);
    if (!file) return;
    if (file.workspaceKey.startsWith("draft:")) {
      toast(`「${file.name}」已在当前待发送附件中`);
      return;
    }
    if (file.kind === "text" && file.text) {
      state.chatAttachments.push({ kind: "text", name: file.name, text: file.text });
    } else if (file.kind === "image" && file.url) {
      state.chatAttachments.push({ kind: "image", name: file.name, url: file.url });
    } else if (file.file) {
      state.chatAttachments.push({ ...file });
    } else {
      toast("该文件已记录，但刷新页面后需要重新上传才能再次发送");
      return;
    }
    updateAttachmentPreview();
    switchChatWorkspace("files");
    toast(`已将「${file.name}」加入当前对话`);
  });
  $("#chatArtifactCenter")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-download-artifact]");
    if (!button) return;
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "下载中…";
    try {
      const response = await fetch(`/api/customer/artifacts/${encodeURIComponent(button.dataset.downloadArtifact)}/download`, { cache: "no-store" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "下载失败");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "盈倍云产物";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("产物已下载");
    } catch (error) {
      toast(error.message || "下载失败");
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  // 对话侧栏折叠/展开（桌面；手机仍用抽屉）
  const CHAT_SIDEBAR_COLLAPSE_KEY = "ybyun_chat_sidebar_collapsed";
  function syncChatSidebarCollapsed(collapsed) {
    const chat = $("#c-chat");
    const toggleBtn = $("#chatSidebarToggle");
    const expandBtn = $("#chatSidebarExpand");
    if (!chat) return;
    // 窄屏不应用桌面折叠态，避免和 mobile 抽屉冲突
    const apply = collapsed && !mobileLayoutQuery.matches;
    chat.classList.toggle("chat-sidebar-collapsed", apply);
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", apply ? "false" : "true");
      toggleBtn.setAttribute("title", apply ? "展开侧栏" : "收起侧栏");
      toggleBtn.setAttribute("aria-label", apply ? "展开侧栏" : "收起侧栏");
    }
    if (expandBtn) {
      if (apply) expandBtn.removeAttribute("hidden");
      else expandBtn.setAttribute("hidden", "");
      expandBtn.setAttribute("aria-expanded", apply ? "false" : "true");
    }
  }
  function setChatSidebarCollapsed(collapsed) {
    try { localStorage.setItem(CHAT_SIDEBAR_COLLAPSE_KEY, collapsed ? "1" : "0"); } catch {}
    syncChatSidebarCollapsed(collapsed);
  }
  function toggleChatSidebar() {
    if (mobileLayoutQuery.matches) return;
    const chat = $("#c-chat");
    if (!chat) return;
    setChatSidebarCollapsed(!chat.classList.contains("chat-sidebar-collapsed"));
  }
  $("#chatSidebarToggle")?.addEventListener("click", (e) => { e.stopPropagation(); toggleChatSidebar(); });
  $("#chatSidebarExpand")?.addEventListener("click", (e) => { e.stopPropagation(); setChatSidebarCollapsed(false); });
  try {
    syncChatSidebarCollapsed(localStorage.getItem(CHAT_SIDEBAR_COLLAPSE_KEY) === "1");
  } catch {
    syncChatSidebarCollapsed(false);
  }
  mobileLayoutQuery.addEventListener?.("change", () => {
    try { syncChatSidebarCollapsed(localStorage.getItem(CHAT_SIDEBAR_COLLAPSE_KEY) === "1"); }
    catch { syncChatSidebarCollapsed(false); }
  });

  // 新建对话
  const newConvBtn = $("#newConversationBtn");
  if (newConvBtn) {
    newConvBtn.addEventListener("click", () => newConversation());
  }

  // 会话列表：点击切换 / ⋯ 更多菜单
  const convList = $("#conversationList");
  if (convList) {
    convList.addEventListener("click", (e) => {
      // ⋯ 按钮点击：弹出菜单
      const moreBtn = e.target.closest(".conv-more");
      if (moreBtn) {
        e.stopPropagation();
        const existing = $("#convMenuActive");
        if (existing) {
          closeConvMenu();
          if (existing.dataset.id === moreBtn.dataset.id) return;
        }
        showConvMenu(moreBtn);
        return;
      }
      const item = e.target.closest(".conv-item");
      if (!item) return;
      openConversation(item.dataset.id);
    });
  }
  // 菜单项点击（菜单挂在 body 上，用 document 委托）
  document.addEventListener("click", (e) => {
    const menuItem = e.target.closest(".conv-menu-item");
    if (menuItem) {
      e.stopPropagation();
      const menu = menuItem.closest(".conv-menu");
      const id = menu?.dataset.id;
      const act = menuItem.dataset.act;
      closeConvMenu();
      if (act === "rename") renameConversation(id);
      else if (act === "pin") togglePinConversation(id);
      else if (act === "export") exportConversation(findConversation(id));
      else if (act === "delete") deleteConversation(id);
      return;
    }
    // 点击外部关闭菜单
    if (!e.target.closest(".conv-menu") && !e.target.closest(".conv-more")) {
      closeConvMenu();
    }
  });

  $("#attachImageBtn").addEventListener("click", () => $("#chatImageInput").click());

  function bindChatToolChip(btn, key) {
    if (!btn) return;
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(next));
      btn.classList.toggle("active", next);
      state[key] = next;
      toast("即将支持");
    });
  }
  bindChatToolChip($("#chatDeepThinkBtn"), "chatDeepThink");
  bindChatToolChip($("#chatSearchBtn"), "chatSearch");

  $("#chatImageInput").addEventListener("change", async (event) => {
    const files = Array.from(event.currentTarget.files || []);
    if (!files.length) return;
    if (files.length > MAX_CHAT_ATTACHMENTS) {
      toast(`最多一次上传 ${MAX_CHAT_ATTACHMENTS} 个文件`);
      event.currentTarget.value = "";
      return;
    }
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > MAX_CHAT_ATTACHMENT_BYTES) {
      toast(`附件总大小不能超过 ${formatBytes(MAX_CHAT_ATTACHMENT_BYTES)}，当前为 ${formatBytes(totalBytes)}`);
      event.currentTarget.value = "";
      return;
    }
    try {
      const staged = [];
      for (const file of files) {
        staged.push(await stageAttachmentFile(file));
      }
      state.chatAttachments = [...selectedChatAttachments(), ...staged];
      updateAttachmentPreview();
    } catch (error) {
      toast(error.message);
    }
    event.currentTarget.value = "";
  });

  $("#chatInput").addEventListener("input", (event) => {
    event.currentTarget.style.height = "auto";
    event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 160)}px`;
    const sendBtn = document.querySelector("#chatForm .chat-send");
    if (sendBtn && !sendBtn.classList.contains("paused")) {
      sendBtn.classList.toggle("is-ready", !!event.currentTarget.value.trim());
    }
  });

  // Enter 发送，Shift+Enter 换行；中文输入法组字时 Enter 用于确认候选词，不触发发送
  $("#chatInput").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    $("#chatForm").requestSubmit();
  });

  $("#editProfileName").addEventListener("click", async () => {
    const nameEl = $("#profileName");
    const current = nameEl.textContent.trim();
    const input = prompt("请输入新的用户名称", current);
    if (input === null) return;
    const name = input.trim();
    if (!name || name === current) return;
    try {
      const data = await request("/api/customer/me", {
        method: "PATCH",
        body: JSON.stringify({ name }),
      });
      if (data?.user) {
        state.customer.user = data.user;
        nameEl.textContent = data.user.name;
        $("#cWelcome").textContent = `${data.user.name}，欢迎回来`;
        toast("用户名称已更新");
      }
    } catch (err) {
      toast(err.message || "修改失败");
    }
  });

$("#chatForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("#chatInput");
    const form = event.currentTarget;
    const sendBtn = form.querySelector(".chat-send");

    const content = input.value.trim();
    const attachments = selectedChatAttachments();
    if (!content && !attachments.length) return;
    if (!state.selectedModel) {
      toast("请先选择模型");
      return;
    }
    // 确保当前存在一个会话（首次发送时自动新建）
    const conv = ensureActiveConversation();
    const selectedTaskMode = normalizeChatTaskMode(state.chatTaskMode);
    const activeAgent = state.activeAgentId
      ? state.agents.find((agent) => agent.id === state.activeAgentId)
      : null;
    const inferredTaskMode = window.YbyArtifactPolicy?.inferTaskMode({
      selectedMode: selectedTaskMode,
      attachments,
      prompt: content,
      agentName: activeAgent?.name || "",
    }) || selectedTaskMode;
    const taskMode = normalizeChatTaskMode(inferredTaskMode);
    if (taskMode !== selectedTaskMode) {
      selectChatTaskMode(taskMode, { persist: false });
      toast(`已根据文件和任务自动切换为「${chatTaskModes[taskMode].label}」`);
    }
    conv.taskMode = taskMode;
    // 让 state.chatMessages 引用回 conv.messages(共享),后续 push 同时进会话源
    state.chatMessages = conv.messages;
    // 文本类附件内容拼进用户消息文本(上游多模态 API 只接受 image_url)
    const finalAttachments = [];
    for (const att of attachments) {
      if (att?.kind === "image" || att?.kind === "text") {
        finalAttachments.push(att);
      } else if (att?.kind === "file" && att.file) {
        finalAttachments.push(await readAttachmentFile(att.file));
      }
    }
    const imageAttachments = finalAttachments.filter((att) => att.kind === "image");
    const textAttachments = finalAttachments.filter((att) => att.kind === "text");
    let userText = content || "";
    for (const attachment of textAttachments) {
      userText = (userText ? userText + "\n\n" : "") + `[文件: ${attachment.name}]\n${attachment.text}`;
    }
    const userMessage = {
      role: "user",
      content: userText || (imageAttachments.length ? "请分析这些图片" : ""),
      attachments: finalAttachments,
      imageUrl: imageAttachments[0]?.url,
      imageName: imageAttachments[0]?.name,
      taskMode,
    };
    state.chatMessages.push(userMessage);
    persistActiveConversation();
    input.value = "";
    input.style.height = "auto";
    state.chatAttachments = [];
    $("#chatImageInput").value = "";
    updateAttachmentPreview();
    await runChat({ input, sendBtn });
  });

  // 核心流式对话逻辑，普通发送与编辑后重发共用。
  // 入参 messages 为待发送的完整消息数组（不含 loading）；若不传则取当前会话消息过滤 loading。
  // 绑定到发起时的会话 convId,操作该会话的 messages 源;切换会话不打断本请求。
  async function runChat({ input, sendBtn, messages } = {}) {
    const convId = state.activeConversationId;
    console.log("[runChat] START convId=", convId, "selectedModel=", state.selectedModel);
    const conv = findConversation(convId);
    if (!conv) { console.log("[runChat] no conv, abort"); return; }
    // 快照发起时的模型名：并发场景下用户切到别的会话换模型后，
    // state.selectedModel 会变；本会话的请求和回复必须始终用发起时的模型。
    const chatModel = state.selectedModel;
    const taskMode = normalizeChatTaskMode(conv.taskMode || state.chatTaskMode);
    // 并发上限:本会话已在跑则忽略(防重复点);全局超 3 个则拦截
    if (runningChats.has(convId)) return;
    if (runningChats.size >= MAX_CONCURRENT_CHATS) {
      toast("最多同时进行 3 个对话，请先等其中一个完成或暂停");
      return;
    }
    const msgs = messages || conv.messages.filter((m) => !m.loading && !m.streaming).map((m) => ({ ...m }));
    const loadingMsg = { role: "assistant", loading: true, model: chatModel, taskMode };
    conv.messages.push(loadingMsg);
    // state.chatMessages 与 conv.messages 共享(发送时已对齐),故 renderChat 能看到
    const isActive = () => state.activeConversationId === convId;
    if (isActive()) renderChat();
    const abortController = new AbortController();
    runningChats.set(convId, { abort: abortController, sendBtn, input });
    updateSendBtnState();
    if (input) input.disabled = true;
    // 连接超时:60 秒内没收到响应头(首字节)就中止(联网搜索+模型 warmup 需要较长时间)
    const connectTimer = setTimeout(() => {
      if (!resReceived) abortController.abort("连接超时");
    }, 60000);
    let resReceived = false;
    const requestStartedAt = Date.now();
    try {
      const res = await fetch("/api/customer/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: abortController.signal,
        body: JSON.stringify({
          model: chatModel,
          agentId: state.activeAgentId || undefined,
          taskMode,
          messages: msgs.map(apiChatMessage),
        }),
      });
      resReceived = true;
      clearTimeout(connectTimer);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        // 友好提示:502/503/504 等网关错误 → 上游临时故障;429 → 并发限制
        const statusHints = { 429: "对话并发数已达上限，请稍等正在进行的对话完成", 502: "模型服务暂时不可用，请稍后重试", 503: "模型服务暂时不可用，请稍后重试", 504: "模型服务响应超时，请稍后重试" };
        throw new Error(statusHints[res.status] || errData.error || `请求失败(${res.status})`);
      }
      // 流式 SSE：逐块读取并实时渲染到气泡
      const contentType = res.headers.get("content-type") || "";
      let reply = "";
      if (contentType.includes("text/event-stream") && res.body) {
        // 把 loading 气泡替换成实时流式气泡
        const assistantMsg = {
          role: "assistant",
          content: "",
          model: chatModel,
          taskMode,
          streaming: true,
          metrics: {
            requestId: res.headers.get("x-yby-request-id") || "",
            routedVia: res.headers.get("x-yby-route") || "统一网关自动路由",
            usage: {},
          },
        };
        conv.messages.splice(conv.messages.indexOf(loadingMsg), 1, assistantMsg);
        if (isActive()) renderChat();
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let pendingToolTrace = false;
        let pendingRoute = false;
        for (;;) {
          // 流式 stall 超时:180 秒没收到新数据就中止(防止 warmup/网络中断后永久挂起)
          // 推理模型思考阶段可能长时间无 content chunk,故放宽到 180 秒
          let stallTimeoutId;
          const stallTimer = new Promise((_, reject) => { stallTimeoutId = setTimeout(() => reject(new Error("响应超时")), 180000); });
          let readResult;
          try {
            readResult = await Promise.race([reader.read(), stallTimer]);
          } catch (e) {
            console.error("[runChat] 流式超时或中断:", e.message);
            break;
          } finally {
            clearTimeout(stallTimeoutId);
          }
          const { done, value } = readResult;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            // tool_trace 事件:agent loop 命中工具时服务端先发 event: tool_trace + data: [...]
            if (trimmed.startsWith("event: tool_trace")) {
              pendingToolTrace = true;
              continue;
            }
            if (trimmed.startsWith("event: route")) {
              pendingRoute = true;
              continue;
            }
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (data === "[DONE]") continue;
            if (pendingRoute) {
              pendingRoute = false;
              try {
                assistantMsg.metrics = { ...assistantMsg.metrics, ...JSON.parse(data) };
              } catch { /* 忽略异常路由元数据 */ }
              continue;
            }
            // 解析 tool_trace 数据(数组)
            if (pendingToolTrace) {
              pendingToolTrace = false;
              try {
                const trace = JSON.parse(data);
                if (Array.isArray(trace) && trace.length) {
                  assistantMsg.toolTrace = trace;
                  assistantMsg.toolRunning = true;
                  if (isActive()) renderChat();
                }
              } catch { /* 忽略 */ }
              continue;
            }
            try {
              const json = JSON.parse(data);
              if (json.usage) assistantMsg.metrics.usage = json.usage;
              const deltaObj = json.choices?.[0]?.delta || json.choices?.[0]?.message || {};
              const contentDelta = deltaObj.content || "";
              // vLLM(glm45) 用 reasoning 字段流式输出思考;部分上游用 reasoning_content
              const reasoningDelta = deltaObj.reasoning || deltaObj.reasoning_content || "";
              // 思考过程:实时累加,显示在可折叠的"思考过程"块里
              if (reasoningDelta) {
                assistantMsg.reasoning = (assistantMsg.reasoning || "") + reasoningDelta;
                assistantMsg.thinking = true;
                if (isActive()) renderChat();
              }
              // 收到最终答案 content:结束思考态(折叠思考过程),开始填答案
              if (contentDelta) {
                if (assistantMsg.thinking) assistantMsg.thinking = false;
                // 收到正文 → 工具调用阶段结束,tool_trace 折叠为"已使用工具"卡片
                if (assistantMsg.toolRunning) assistantMsg.toolRunning = false;
                reply += contentDelta;
                assistantMsg.content = reply;
                console.log("[runChat] content delta:", JSON.stringify(contentDelta).slice(0, 60), "reply.len=", reply.length);
                if (isActive()) renderChat();
              }
            } catch { /* 忽略解析失败的 chunk */ }
          }
        }
        assistantMsg.streaming = false;
        assistantMsg.thinking = false;
        assistantMsg.toolRunning = false;
        assistantMsg.ts = Date.now();
        console.log("[runChat] stream done. reply.len=", reply.length, "content.len=", assistantMsg.content.length, "reasoning.len=", (assistantMsg.reasoning||"").length, "buffer残留=", JSON.stringify(buffer).slice(0, 80));
        if (!assistantMsg.content.trim() || assistantMsg.content === "模型正在思考…") {
          console.log("[runChat] content 为空,显示\"模型没有返回内容\"");
          assistantMsg.content = "模型没有返回内容。";
        }
        assistantMsg.metrics = completedMessageMetrics({
          model: chatModel,
          usage: assistantMsg.metrics.usage,
          messages: msgs,
          content: assistantMsg.content,
          requestId: assistantMsg.metrics.requestId,
          routedVia: assistantMsg.metrics.routedVia,
          latencyMs: Date.now() - requestStartedAt,
        });
      } else {
        // 兜底：非流式 JSON 响应
        const result = await res.json().catch(() => ({}));
        reply = result.choices?.[0]?.message?.content || result.choices?.[0]?.text || "模型没有返回内容。";
        conv.messages.splice(conv.messages.indexOf(loadingMsg), 1);
        conv.messages.push({
          role: "assistant",
          content: reply,
          model: chatModel,
          taskMode,
          ts: Date.now(),
          metrics: completedMessageMetrics({
            model: chatModel,
            usage: result.usage,
            messages: msgs,
            content: reply,
            requestId: res.headers.get("x-yby-request-id") || "",
            routedVia: res.headers.get("x-yby-route") || "统一网关自动路由",
            latencyMs: Date.now() - requestStartedAt,
          }),
        });
      }
      // 清理残留的 loading 消息（原地删除，不重新赋值，避免断开 state.chatMessages 共享引用）
      for (let i = conv.messages.length - 1; i >= 0; i--) { if (conv.messages[i].loading) conv.messages.splice(i, 1); }
      persistConversation(convId);
      if (isActive()) renderChat();
    } catch (error) {
      if (error.name === "AbortError") {
        // 用户主动暂停：清掉 loading 气泡
        for (let i = conv.messages.length - 1; i >= 0; i--) { if (conv.messages[i].loading) conv.messages.splice(i, 1); }
        persistConversation(convId);
        if (isActive()) renderChat();
      } else {
        console.error("[runChat] 调用失败:", error.name, error.message, error.stack);
        const idx = conv.messages.indexOf(loadingMsg);
        if (idx >= 0) conv.messages.splice(idx, 1);
        for (let i = conv.messages.length - 1; i >= 0; i--) { if (conv.messages[i].loading) conv.messages.splice(i, 1); }
        conv.messages.push({ role: "assistant", content: `调用失败：${error.message || "请稍后重试"}`, model: chatModel, taskMode, ts: Date.now() });
        persistConversation(convId);
        if (isActive()) renderChat();
      }
    } finally {
      clearTimeout(connectTimer);
      runningChats.delete(convId);
      // 只有当前会话才更新输入/按钮(别的会话完成不影响当前显示)
      if (isActive()) {
        updateSendBtnState();
        if (input) {
          input.disabled = false;
          input.focus();
        }
        // 重新渲染以露出用户消息的"编辑"按钮（暂停后可立即编辑）。
        renderChat();
      }
    }
  }

  // 联网搜索由服务端默认启用，前端不提供关闭入口。
  // 暂停按钮：流式输出期间点击发送按钮(此时为暂停态)即中断"当前会话"的请求。
  // 独立 click 监听，避免依赖 form submit 在按钮内容变化时的触发差异。
  const chatSendBtn = document.querySelector("#chatForm .chat-send");
  if (chatSendBtn) {
    chatSendBtn.addEventListener("click", (e) => {
      const convId = state.activeConversationId;
      if (!runningChats.has(convId)) return; // 非暂停态，交给 form submit 正常发送
      e.preventDefault();
      e.stopPropagation();
      runningChats.get(convId).abort.abort();
    });
  }

  // 编辑用户消息：点击铅笔按钮打开模态框编辑
  const chatBoxEl = $("#chatMessages");
  const editOverlay = $("#editMessageOverlay");
  const editInput = $("#editMessageInput");
  const editAttachBtn = $("#editAttachBtn");
  const editImageInput = $("#editImageInput");
  const editAttachmentPreview = $("#editAttachmentPreview");
  let editAttachments = [];

  function openEditModal(idx) {
    const msg = state.chatMessages[idx];
    if (!msg || msg.role !== "user") return;
    state.editingMessageIdx = idx;
    editInput.value = msg.content || "";
    // 携带原消息已有图片(只回填图片,历史文本附件已并入 content 无需回填)
    editAttachments = normalizeAttachments(msg.attachments).length
      ? normalizeAttachments(msg.attachments)
      : msg.imageUrl
        ? [{ kind: "image", name: msg.imageName || "图片", url: msg.imageUrl }]
        : [];
    renderEditAttachmentPreview();
    editOverlay.classList.add("open");
    setTimeout(() => {
      editInput.focus();
      editInput.style.height = "auto";
      editInput.style.height = `${Math.min(editInput.scrollHeight, 360)}px`;
    }, 0);
  }

  function closeEditModal() {
    state.editingMessageIdx = null;
    editAttachments = [];
    editOverlay.classList.remove("open");
    editImageInput.value = "";
  }

  function renderEditAttachmentPreview() {
    if (!editAttachments.length) {
      editAttachmentPreview.innerHTML = "";
      editAttachmentPreview.classList.remove("has-item");
      return;
    }
    editAttachmentPreview.classList.add("has-item");
    editAttachmentPreview.innerHTML = `
      <div class="edit-attachment-list">
        ${editAttachments.map((att, index) => `<div class="edit-attachment-item">${attachmentPreviewHtml(att)}<button type="button" class="edit-attachment-remove" data-remove-index="${index}" title="绉婚櫎闄勪欢">&times;</button></div>`).join("")}
      </div>`;
  }

  if (chatBoxEl) {
    chatBoxEl.addEventListener("click", (e) => {
      const welcomeModelBtn = e.target.closest(".chat-welcome-model-btn");
      if (welcomeModelBtn) {
        const wrap = welcomeModelBtn.closest(".chat-welcome-model");
        const menu = wrap?.querySelector(".chat-welcome-model-menu");
        if (menu) {
          const open = menu.classList.toggle("hidden") === false;
          welcomeModelBtn.setAttribute("aria-expanded", String(open));
        }
        return;
      }
      const welcomeModelOpt = e.target.closest("[data-welcome-model]");
      if (welcomeModelOpt) {
        const model = welcomeModelOpt.dataset.welcomeModel;
        if (model) {
          selectVendor(modelVendor(model), { skipModelAuto: true });
          selectChatModel(model);
          if (!state.chatMessages.length) renderChat();
        }
        return;
      }
      const promptBtn = e.target.closest("[data-chat-prompt]");
      if (promptBtn) {
        const input = $("#chatInput");
        selectChatTaskMode(promptBtn.dataset.chatTask || "general");
        if (input) {
          input.value = promptBtn.dataset.chatPrompt || promptBtn.textContent.trim();
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
        return;
      }
      const artifactBtn = e.target.closest(".msg-artifact-btn");
      if (artifactBtn) {
        downloadChatArtifact(artifactBtn.dataset.artifactType, Number(artifactBtn.dataset.artifactIdx), artifactBtn);
        return;
      }
      const editBtn = e.target.closest(".msg-edit-btn");
      if (editBtn) { openEditModal(Number(editBtn.dataset.idx)); return; }
      const artifactBubble = e.target.closest(".artifact-bubble");
      if (artifactBubble) { openAgentPreview(Number(artifactBubble.dataset.previewIdx)); return; }
      const previewBtn = e.target.closest(".msg-preview-btn");
      if (previewBtn) { openAgentPreview(Number(previewBtn.dataset.previewIdx)); return; }
    });
  }

  // 智能体右侧 Canvas 侧边栏:关闭 / 运行 / 下载 / 复制 / tab 切换
  $("#agentPreviewClose")?.addEventListener("click", closeAgentPreview);
  $("#agentPreviewRun")?.addEventListener("click", runCode);
  $("#agentPreviewDownload")?.addEventListener("click", downloadAgentPreview);
  $("#agentPreviewCopy")?.addEventListener("click", () => {
    const block = state.previewBlock;
    const body = $("#agentPreviewBody");
    if (!body) return;
    // 代码视图:复制 textarea 内容;文本视图:复制文本
    const textarea = $("#agentPreviewTextarea");
    const text = textarea ? textarea.value : (block ? block.code : body.textContent);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => toast("已复制")).catch(() => toast("复制失败"));
    }
  });
  // tab 切换(代码 / 预览 / 控制台)
  $("#agentPreviewTabs")?.addEventListener("click", (e) => {
    const tab = e.target.closest(".agent-preview-tab");
    if (tab && !tab.classList.contains("hidden")) switchPreviewTab(tab.dataset.tab);
  });

  // 编辑 textarea 自动高度
  if (editInput) {
    editInput.addEventListener("input", () => {
      editInput.style.height = "auto";
      editInput.style.height = `${Math.min(editInput.scrollHeight, 360)}px`;
    });
  }

  // 编辑模态框：添加附件(图片/文档)
  if (editAttachBtn) {
    editAttachBtn.addEventListener("click", () => editImageInput.click());
  }
  if (editImageInput) {
    editImageInput.addEventListener("change", async (event) => {
      const files = Array.from(event.currentTarget.files || []);
      if (!files.length) return;
      if (files.length > MAX_CHAT_ATTACHMENTS) {
        toast(`最多一次上传 ${MAX_CHAT_ATTACHMENTS} 个文件`);
        event.currentTarget.value = "";
        return;
      }
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > MAX_CHAT_ATTACHMENT_BYTES) {
        toast(`附件总大小不能超过 ${formatBytes(MAX_CHAT_ATTACHMENT_BYTES)}，当前为 ${formatBytes(totalBytes)}`);
        event.currentTarget.value = "";
        return;
      }
      try {
        const staged = [];
        for (const file of files) {
          staged.push(await stageAttachmentFile(file));
        }
        editAttachments = [...editAttachments, ...staged];
        renderEditAttachmentPreview();
      } catch (error) { toast(error.message); }
      event.currentTarget.value = "";
    });
  }
  // 移除图片附件（事件委托）
  if (editAttachmentPreview) {
    editAttachmentPreview.addEventListener("click", (e) => {
      const removeBtn = e.target.closest(".edit-attachment-remove");
      if (removeBtn) {
        const index = Number(removeBtn.dataset.removeIndex);
        if (Number.isInteger(index)) {
          editAttachments = editAttachments.filter((_, i) => i !== index);
        }
        renderEditAttachmentPreview();
      }
    });
  }

  // 关闭/取消
  $("#editMessageClose").addEventListener("click", closeEditModal);
  $("#editMessageCancel").addEventListener("click", closeEditModal);
  if (editOverlay) {
    editOverlay.addEventListener("click", (e) => { if (e.target === editOverlay) closeEditModal(); });
  }

  // 更新并发送
  $("#editMessageSubmit").addEventListener("click", async () => {
    const idx = state.editingMessageIdx;
    if (idx === null) return;
    const newContent = editInput.value.trim();
    if (!newContent && !editAttachments.length) { toast("内容不能为空"); return; }
    // 文本类附件拼进内容;图片走 imageUrl
    let finalContent = newContent;
    const finalAttachments = [];
    for (const att of editAttachments) {
      if (att?.kind === "image" || att?.kind === "text") {
        finalAttachments.push(att);
      } else if (att?.kind === "file" && att.file) {
        finalAttachments.push(await readAttachmentFile(att.file));
      }
    }
    const editImageAttachments = finalAttachments.filter((att) => att.kind === "image");
    for (const attachment of finalAttachments.filter((att) => att.kind === "text")) {
      finalContent = (finalContent ? finalContent + "\n\n" : "") + `[文件: ${attachment.name}]\n${attachment.text}`;
    }
    // 更新该用户消息内容与图片，丢弃其后所有消息（含旧 AI 回复），基于新内容重新生成
    state.chatMessages[idx].content = finalContent || (editImageAttachments.length ? "请分析这些图片" : "");
    state.chatMessages[idx].attachments = finalAttachments;
    state.chatMessages[idx].imageUrl = editImageAttachments[0]?.url;
    state.chatMessages[idx].imageName = editImageAttachments[0]?.name;
    // 截断后同步回会话源(slice 产生新数组,需重新对齐 conv.messages 引用)
    const editedConv = findConversation(state.activeConversationId);
    if (editedConv) editedConv.messages = state.chatMessages.slice(0, idx + 1);
    state.chatMessages = editedConv ? editedConv.messages : state.chatMessages.slice(0, idx + 1);
    persistActiveConversation();
    closeEditModal();
    renderChat();
    const form = $("#chatForm");
    const sendBtn = form.querySelector(".chat-send");
    const input = $("#chatInput");
    await runChat({ input, sendBtn });
  });

  // 智能客服
  bindSupportWidget();

  // 所有访客/用户首屏都停在落地页；已登录用户点「进入控制台」才进应用。
  // 全局：进入控制台（已登录直接进，未登录弹登录浮层）
  let pendingView = null; // 记住登录后要进的目标页面
  async function enterConsole(view) {
    try {
      const me = await request("/api/me");
      $("#login").classList.add("hidden");
      if (me.role === "admin") {
        $("#adminApp").classList.remove("hidden");
        await loadAdmin();
      } else {
        $("#customerApp").classList.remove("hidden");
        switchCustomerView(view || "square");
        await loadCustomer();
      }
      pendingView = null;
    } catch {
      // 未登录 → 记住目标 + 弹出登录浮层
      pendingView = view || null;
      const ov = $("#authOverlay");
      if (ov) ov.classList.add("open");
    }
  }
  window.__enterConsole = enterConsole;
  // 落地页顶栏/hero 的「进入控制台」按钮
  const enterBtn = $("#enterConsoleBtn");
  if (enterBtn) enterBtn.addEventListener("click", () => enterConsole());
  // 落地页能力卡片 → 点击进对应功能区
  $$(".landing-card[data-target-view]").forEach((card) => {
    card.style.cursor = "pointer";
    card.addEventListener("click", () => enterConsole(card.dataset.targetView));
  });
  // 模型厂商卡片 → 进入模型广场，并支持键盘操作
  $$(".landing-vendor-card[data-target-view]").forEach((card) => {
    const openVendorModels = () => enterConsole(card.dataset.targetView);
    card.style.cursor = "pointer";
    card.addEventListener("click", openVendorModels);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openVendorModels();
      }
    });
  });
  // 模型卡片支持直接跳转到价格/规格页
  $$(".landing-vendor-card[data-href]").forEach((card) => {
    const goHref = () => { window.location.href = card.dataset.href; };
    card.style.cursor = "pointer";
    card.addEventListener("click", goHref);
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        goHref();
      }
    });
  });
  // 落地页顶栏「模型」导航 → 平滑定位到已接入模型区
  const navModels = $("#navModelsBtn");
  if (navModels) navModels.addEventListener("click", (e) => {
    e.preventDefault();
    const target = $("#models") || $("#adv");
    if (target) target.scrollIntoView({ behavior: "smooth" });
    else window.location.href = "/pricing.html#model-prices";
  });

  // 点应用顶栏 LOGO → 回落地页(不移除登录态,随时点「进入控制台」再回来)
  function backToLanding() {
    $("#customerApp")?.classList.add("hidden");
    $("#adminApp")?.classList.add("hidden");
    $("#login")?.classList.remove("hidden");
    window.scrollTo(0, 0);
  }
  window.__backToLanding = backToLanding;
  $$(".topnav[data-topnav='customer'] .topnav-brand, .topnav[data-topnav='admin'] .topnav-brand").forEach((el) => {
    el.style.cursor = "pointer";
    el.addEventListener("click", backToLanding);
  });
}

function normalizeApiKeyModelId(model) {
  const raw = String(model || "").trim();
  if (!raw) return "";
  if (raw.startsWith("totas/")) return raw.slice("totas/".length);
  return raw;
}

function collectApiKeyModelOptions(data = {}) {
  // API Key 模型限制：仅当前可用的 Seedance 公开 id，totas/ 别名不进下拉。
  const source = Array.isArray(data.apiKeyModels) && data.apiKeyModels.length
    ? data.apiKeyModels
    : ((typeof SEEDANCE_SQUARE_MODELS !== "undefined" && Array.isArray(SEEDANCE_SQUARE_MODELS))
      ? SEEDANCE_SQUARE_MODELS.map((item) => item && item.id).filter(Boolean)
      : ["doubao-seedance-2.0-adv", "doubao-seedance-2.5-adv"]);
  return [...new Set(source.map(normalizeApiKeyModelId).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function fillApiKeyModelOptions(models = []) {
  const box = $("#cModelOptions");
  if (!box) return;
  const selected = new Set(
    Array.from(box.querySelectorAll("input[name='modelLimits']:checked"))
      .map((input) => normalizeApiKeyModelId(input.value))
      .filter(Boolean),
  );
  const unique = [...new Set((models || []).map(normalizeApiKeyModelId).filter(Boolean))];
  box.innerHTML = unique
    .map(
      (model) => `
        <label class="check-item">
          <input type="checkbox" name="modelLimits" value="${escapeHtml(model)}" ${selected.has(model) ? "checked" : ""} />
          ${escapeHtml(chatModelDisplayName(model) || shortModelName(model) || model)}
        </label>
      `,
    )
    .join("");
  updateSelectedModelCount();
}

function updateSelectedModelCount() {
  const count = $$("#cModelOptions input[name='modelLimits']:checked").length;
  $("#selectedModelCount").textContent = count ? `已选 ${count} 个` : "未限制";
}

// ===== 盈倍云智能客服（后台知识库 + 本地会话 + 反馈/人工请求） =====
let supportMessages = [];
let supportLoadedUserId = "";
let supportKnowledgeEntries = [];
let supportQuickQuestions = [];
let supportKnowledgeVersion = 0;

function supportUserId() {
  return String(state.customer?.user?.id || state.customer?.user?.email || "guest");
}

function supportStorageKey() {
  return `ybyun_support_conversation_v1_${supportUserId()}`;
}

function syncSupportUnreadBadge() {
  const badge = $("#supportUnreadBadge");
  if (!badge) return;
  let seen = false;
  try { seen = localStorage.getItem(`ybyun_support_seen_${supportUserId()}`) === "1"; } catch {}
  badge.classList.toggle("hidden", seen);
}

function renderSupportQuickQuestions() {
  const quickBox = $("#supportQuickQuestions");
  if (!quickBox) return;
  const questions = supportQuickQuestions.length
    ? supportQuickQuestions
    : (window.YbySupport?.quickQuestions || []);
  const visibleQuestions = ["查询我的账户信息", ...questions]
    .filter((question, index, rows) => rows.indexOf(question) === index)
    .slice(0, 6);
  quickBox.innerHTML = visibleQuestions
    .map((question) => `<button type="button" data-support-question="${escapeHtml(question)}">${escapeHtml(question)}</button>`)
    .join("");
}

async function refreshSupportKnowledge({ force = false } = {}) {
  if (!state.customer?.user) return;
  try {
    const data = await request("/api/customer/support/knowledge", { cache: "no-store" });
    if (!force && Number(data.version || 0) === supportKnowledgeVersion) return;
    supportKnowledgeVersion = Number(data.version || 0);
    supportKnowledgeEntries = Array.isArray(data.entries) ? data.entries : [];
    supportQuickQuestions = Array.isArray(data.quickQuestions) ? data.quickQuestions : [];
    renderSupportQuickQuestions();
    const modeNote = $("#supportPanel .support-mode-note");
    if (modeNote) modeNote.textContent = "当前使用后台实时知识库";
  } catch {
    /* 服务器知识库暂不可用时继续使用前端内置问答，不中断客服 */
  }
}

function newSupportWelcome() {
  return {
    id: `support_${Date.now()}_welcome`,
    role: "assistant",
    text: "你好，我是盈倍云智能客服。可以帮你解决 Seedance 模型选择、视频生成、参考素材、API 接入、账户充值和平台操作等问题，也可以查询当前登录账户的余额、用量和订单信息。",
    faqId: "welcome",
    createdAt: Date.now(),
  };
}

function loadSupportConversation({ reset = false } = {}) {
  const userId = supportUserId();
  if (!reset && supportLoadedUserId === userId && supportMessages.length) return;
  supportLoadedUserId = userId;
  if (!reset) {
    try {
      const saved = JSON.parse(localStorage.getItem(supportStorageKey()) || "[]");
      supportMessages = Array.isArray(saved)
        ? saved.filter((item) => item && (item.role === "user" || item.role === "assistant") && item.text).slice(-60)
        : [];
    } catch {
      supportMessages = [];
    }
  } else {
    supportMessages = [];
  }
  if (!supportMessages.length) supportMessages = [newSupportWelcome()];
  persistSupportConversation();
}

function persistSupportConversation() {
  try {
    const safeMessages = supportMessages
      .filter((item) => !item.sensitive
        && !String(item.faqId || "").startsWith("account_")
        && !(item.role === "user" && window.YbySupport?.isAccountQuery(item.text)))
      .slice(-60);
    localStorage.setItem(supportStorageKey(), JSON.stringify(safeMessages));
  } catch {
    /* 本地存储不可用时仍允许本次客服会话继续 */
  }
}

function supportRatingIcon(rating) {
  if (rating === "up") {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 10.5 11 4.8c.5-.8 1.7-.6 1.9.3l.4 2.2c.1.7-.1 1.4-.5 2h5.1c1.2 0 2.1 1.1 1.8 2.3l-1.4 6a2 2 0 0 1-2 1.5H9.8a2.3 2.3 0 0 1-2.3-2.3v-6.3Z"/><path d="M4 10.5h3.5v8.6H4a1 1 0 0 1-1-1v-6.6a1 1 0 0 1 1-1Z"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7.5 13.5 3.5 5.7c.5.8 1.7.6 1.9-.3l.4-2.2c.1-.7-.1-1.4-.5-2h5.1c1.2 0 2.1-1.1 1.8-2.3l-1.4-6a2 2 0 0 0-2-1.5H9.8a2.3 2.3 0 0 0-2.3 2.3v6.3Z"/><path d="M4 13.5h3.5V4.9H4a1 1 0 0 0-1 1v6.6a1 1 0 0 0 1 1Z"/></svg>';
}

function supportMessageHtml(message) {
  const assistant = message.role === "assistant";
  const rated = message.rating || "";
  const feedback = assistant && message.faqId && message.faqId !== "welcome"
    ? `<div class="support-message-actions" aria-label="评价回答">
        <button type="button" class="up ${rated === "up" ? "active" : ""}" data-support-rating="up" data-support-id="${escapeHtml(message.id)}" aria-label="有帮助">${supportRatingIcon("up")}</button>
        <button type="button" class="down ${rated === "down" ? "active" : ""}" data-support-rating="down" data-support-id="${escapeHtml(message.id)}" aria-label="没帮助">${supportRatingIcon("down")}</button>
      </div>`
    : "";
  const ticket = assistant && message.handoff
    ? `<button type="button" class="support-message-ticket" data-support-ticket="${escapeHtml(message.question || "")}">联系人工客服</button>`
    : "";
  return `<div class="support-message ${assistant ? "assistant" : "user"}">
    <div>
      <div class="support-message-bubble">${escapeHtml(message.text)}</div>
      ${feedback}
      ${ticket}
    </div>
  </div>`;
}

function renderSupportMessages() {
  const box = $("#supportMessages");
  if (!box) return;
  box.innerHTML = supportMessages.map(supportMessageHtml).join("");
  box.scrollTop = box.scrollHeight;
}

function appendSupportMessage(message) {
  supportMessages.push({
    id: `support_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    ...message,
  });
  supportMessages = supportMessages.slice(-60);
  persistSupportConversation();
  renderSupportMessages();
}

function openSupportTicket(prefill = "") {
  $("#supportChatView")?.classList.add("hidden");
  $("#supportTicketView")?.classList.remove("hidden");
  const field = $("#supportTicketForm textarea[name='message']");
  if (field && prefill && !field.value.trim()) field.value = prefill;
  loadCustomerSupportTickets();
  field?.focus();
}

async function loadCustomerSupportTickets() {
  const box = $("#supportTicketHistory");
  if (!box) return;
  try {
    const data = await request("/api/customer/support/tickets", { cache: "no-store" });
    const labels = { open: "待处理", in_progress: "处理中", waiting_user: "等待用户", resolved: "已解决", closed: "已关闭" };
    box.innerHTML = (data.tickets || []).slice(0, 3).map((ticket) => `<div class="support-ticket-history-item"><strong>${escapeHtml(ticket.ticketNo)}</strong><span>${escapeHtml(labels[ticket.status] || ticket.status)}</span><small>${escapeHtml(ticket.message || "")}</small>${ticket.resolution ? `<p>${escapeHtml(ticket.resolution)}</p>` : ""}</div>`).join("");
  } catch { box.innerHTML = ""; }
}

function closeSupportTicket() {
  $("#supportTicketView")?.classList.add("hidden");
  $("#supportChatView")?.classList.remove("hidden");
  $("#supportInput")?.focus();
}

function openSupportPanel() {
  const widget = $("#customerApp .support-widget");
  const panel = $("#supportPanel");
  if (!widget || !panel) return;
  loadSupportConversation();
  renderSupportMessages();
  closeSupportTicket();
  panel.classList.remove("hidden");
  widget.classList.add("open");
  $("#supportLauncher")?.setAttribute("aria-expanded", "true");
  $("#supportUnreadBadge")?.classList.add("hidden");
  try { localStorage.setItem(`ybyun_support_seen_${supportUserId()}`, "1"); } catch {}
  refreshSupportKnowledge({ force: true });
  $("#supportInput")?.focus();
}

function closeSupportPanel() {
  $("#supportPanel")?.classList.add("hidden");
  $("#customerApp .support-widget")?.classList.remove("open");
  $("#supportLauncher")?.setAttribute("aria-expanded", "false");
}

async function sendSupportQuestion(rawQuestion) {
  const question = String(rawQuestion || "").trim().slice(0, 1000);
  if (!question) return;
  const accountQuery = Boolean(window.YbySupport?.isAccountQuery(question));
  appendSupportMessage({ role: "user", text: question, sensitive: accountQuery });
  let resolved = null;
  if (accountQuery) {
    try {
      const data = await request("/api/customer/support/account-query", {
        method: "POST",
        body: JSON.stringify({ question }),
      });
      if (data?.matched && data.result?.answer) resolved = { ...data.result, source: "account" };
    } catch {
      resolved = {
        id: "account_unavailable",
        answer: "暂时无法读取当前账户信息，请稍后重试，或进入账户中心查看。",
        handoff: false,
      };
    }
  }
  resolved ||= window.YbySupport?.resolve(question, supportKnowledgeEntries) || {
    id: "fallback",
    answer: "暂时没有找到匹配的标准答案，你可以联系人工客服进一步处理。",
    handoff: true,
  };
  if (resolved.id === "fallback") {
    request("/api/customer/support/unmatched", { method: "POST", body: JSON.stringify({ question }) }).catch(() => {});
  }
  appendSupportMessage({
    role: "assistant",
    text: resolved.answer,
    faqId: resolved.id,
    handoff: Boolean(resolved.handoff),
    question,
    sensitive: accountQuery || resolved.source === "account" || String(resolved.id || "").startsWith("account_"),
  });
}

function supportLauncherPositionKey() {
  return `ybyun_support_launcher_position_v1_${supportUserId()}`;
}

function supportLauncherSafeArea(launcher) {
  const mobile = window.matchMedia("(max-width: 768px)").matches;
  const height = launcher.getBoundingClientRect().height || (mobile ? 52 : 60);
  const top = mobile ? 72 : 16;
  const bottom = mobile ? 148 : 16;
  return {
    mobile,
    gap: mobile ? 12 : 20,
    minY: top,
    maxY: Math.max(top, window.innerHeight - bottom - height),
  };
}

function applySupportLauncherPosition(position, { persist = false } = {}) {
  const widget = $("#customerApp .support-widget");
  const launcher = $("#supportLauncher");
  if (!widget || !launcher || !position) return;
  const safe = supportLauncherSafeArea(launcher);
  const width = launcher.getBoundingClientRect().width || (safe.mobile ? 52 : 142);
  const side = position.side === "left" ? "left" : "right";
  const ratio = Math.max(0, Math.min(1, Number(position.yRatio) || 0));
  const top = safe.minY + ((safe.maxY - safe.minY) * ratio);
  const left = side === "left" ? safe.gap : Math.max(safe.gap, window.innerWidth - safe.gap - width);

  widget.style.left = `${Math.round(left)}px`;
  widget.style.top = `${Math.round(top)}px`;
  widget.style.right = "auto";
  widget.style.bottom = "auto";
  widget.dataset.positioned = "1";
  widget.classList.toggle("dock-left", side === "left");
  widget.classList.toggle("dock-right", side === "right");

  if (persist) {
    try { localStorage.setItem(supportLauncherPositionKey(), JSON.stringify({ side, yRatio: ratio })); } catch {}
  }
}

function restoreSupportLauncherPosition() {
  try {
    const saved = JSON.parse(localStorage.getItem(supportLauncherPositionKey()) || "null");
    if (saved && (saved.side === "left" || saved.side === "right")) applySupportLauncherPosition(saved);
  } catch {}
}

function positionSupportPanel() {
  const launcher = $("#supportLauncher");
  const panel = $("#supportPanel");
  if (!launcher || !panel || window.matchMedia("(max-width: 768px)").matches) return;
  const rect = launcher.getBoundingClientRect();
  const margin = 16;
  const gap = 12;
  const width = Math.min(390, window.innerWidth - (margin * 2));
  const height = Math.min(620, window.innerHeight - (margin * 2));
  const alignLeft = rect.left + (rect.width / 2) < window.innerWidth / 2;
  let left = alignLeft ? rect.left : rect.right - width;
  let top = rect.top - height - gap;
  if (top < margin) top = rect.bottom + gap;
  left = Math.max(margin, Math.min(window.innerWidth - width - margin, left));
  top = Math.max(margin, Math.min(window.innerHeight - height - margin, top));
  panel.style.setProperty("--support-panel-left", `${Math.round(left)}px`);
  panel.style.setProperty("--support-panel-top", `${Math.round(top)}px`);
}

function bindSupportLauncherDrag(launcher) {
  const widget = $("#customerApp .support-widget");
  if (!widget) return () => false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let originLeft = 0;
  let originTop = 0;
  let moved = false;
  let suppressClickUntil = 0;

  launcher.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const rect = launcher.getBoundingClientRect();
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    originLeft = rect.left;
    originTop = rect.top;
    moved = false;
    launcher.setPointerCapture?.(event.pointerId);
  });

  launcher.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    const deltaX = event.clientX - startX;
    const deltaY = event.clientY - startY;
    if (!moved && Math.hypot(deltaX, deltaY) < 6) return;
    moved = true;
    widget.classList.add("dragging");
    const rect = launcher.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, originLeft + deltaX));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, originTop + deltaY));
    widget.style.left = `${Math.round(left)}px`;
    widget.style.top = `${Math.round(top)}px`;
    widget.style.right = "auto";
    widget.style.bottom = "auto";
    widget.dataset.positioned = "1";
    event.preventDefault();
  });

  const finishDrag = (event) => {
    if (event.pointerId !== pointerId) return;
    try { launcher.releasePointerCapture?.(event.pointerId); } catch {}
    pointerId = null;
    widget.classList.remove("dragging");
    if (!moved) return;
    const rect = launcher.getBoundingClientRect();
    const safe = supportLauncherSafeArea(launcher);
    const top = Math.max(safe.minY, Math.min(safe.maxY, rect.top));
    const yRatio = safe.maxY === safe.minY ? 0 : (top - safe.minY) / (safe.maxY - safe.minY);
    const side = rect.left + (rect.width / 2) < window.innerWidth / 2 ? "left" : "right";
    applySupportLauncherPosition({ side, yRatio }, { persist: true });
    suppressClickUntil = Date.now() + 350;
    event.preventDefault();
  };

  launcher.addEventListener("pointerup", finishDrag);
  launcher.addEventListener("pointercancel", finishDrag);
  return () => Date.now() < suppressClickUntil;
}

function bindSupportWidget() {
  const launcher = $("#supportLauncher");
  if (!launcher || launcher.dataset.bound === "1") return;
  launcher.dataset.bound = "1";
  restoreSupportLauncherPosition();
  const launcherClickSuppressed = bindSupportLauncherDrag(launcher);

  const quickBox = $("#supportQuickQuestions");
  renderSupportQuickQuestions();
  refreshSupportKnowledge();
  setInterval(() => refreshSupportKnowledge(), 60_000);

  launcher.addEventListener("click", (event) => {
    if (launcherClickSuppressed()) {
      event.preventDefault();
      return;
    }
    openSupportPanel();
    positionSupportPanel();
  });
  $("#supportCloseBtn")?.addEventListener("click", closeSupportPanel);
  $("#supportResetBtn")?.addEventListener("click", () => {
    loadSupportConversation({ reset: true });
    renderSupportMessages();
  });
  $("#supportTicketEntry")?.addEventListener("click", () => openSupportTicket());
  $("#supportTicketBack")?.addEventListener("click", closeSupportTicket);

  quickBox?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-support-question]");
    if (button) sendSupportQuestion(button.dataset.supportQuestion);
  });

  $("#supportChatForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("#supportInput");
    sendSupportQuestion(input?.value);
    if (input) {
      input.value = "";
      input.style.height = "";
    }
  });

  $("#supportInput")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#supportChatForm")?.requestSubmit();
    }
  });

  $("#supportInput")?.addEventListener("input", (event) => {
    event.currentTarget.style.height = "auto";
    event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 96)}px`;
  });

  $("#supportMessages")?.addEventListener("click", async (event) => {
    const ticketButton = event.target.closest("[data-support-ticket]");
    if (ticketButton) {
      openSupportTicket(ticketButton.dataset.supportTicket);
      return;
    }
    const button = event.target.closest("[data-support-rating]");
    if (!button) return;
    const message = supportMessages.find((item) => item.id === button.dataset.supportId);
    if (!message || message.rating) return;
    message.rating = button.dataset.supportRating;
    persistSupportConversation();
    renderSupportMessages();
    const payload = {
      rating: message.rating,
      faqId: message.faqId,
      question: message.sensitive ? "" : (message.question || ""),
      answer: message.sensitive ? "" : message.text,
    };
    try {
      try {
        await request("/api/customer/support/feedback", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      } catch (error) {
        if (error.status !== 404) throw error;
        await request("/api/customer/support-feedback", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      message.feedbackPending = false;
      persistSupportConversation();
    } catch (error) {
      message.feedbackPending = true;
      persistSupportConversation();
      console.warn("support feedback sync pending:", error.message);
    }
  });

  $("#supportTicketForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector(".support-ticket-submit");
    const payload = formData(form);
    payload.transcript = supportMessages
      .filter((message) => !message.sensitive && !String(message.faqId || "").startsWith("account_"))
      .slice(-12)
      .map(({ role, text }) => ({ role, text }));
    button.disabled = true;
    button.textContent = "提交中…";
    try {
      const result = await request("/api/customer/support/tickets", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      form.reset();
      closeSupportTicket();
      appendSupportMessage({
        role: "assistant",
        text: `已为你联系人工客服，服务编号：${result.ticket.ticketNo}。客服人员会根据问题描述进一步处理。`,
        faqId: "ticket-created",
      });
    } catch (error) {
      toast(error.message || "提交失败，请稍后重试");
    } finally {
      button.disabled = false;
      button.textContent = "发送给人工客服";
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#supportPanel")?.classList.contains("hidden")) closeSupportPanel();
  });
  window.addEventListener("resize", () => {
    restoreSupportLauncherPosition();
    if (!$("#supportPanel")?.classList.contains("hidden")) positionSupportPanel();
  });
}

init();
