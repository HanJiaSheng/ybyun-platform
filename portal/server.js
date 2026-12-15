import { createServer } from "node:http";
import { readFile, writeFile, mkdir, rename, stat, unlink, readdir } from "node:fs/promises";
import { existsSync, readFileSync, createReadStream, createWriteStream } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { randomUUID, createHash, createHmac, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { isValidTaxNo, sumOrderAmount, migrateInvoice, pickInvoiceOrders } from "./lib/invoice.mjs";
import { createPagePay, verifyNotify } from "./lib/alipay.mjs";
import { createNativePay, queryByOutTradeNo, decryptResource, verifyNotifySignature } from "./lib/wechat.mjs";
import { normalizeAgents, normalizeAgent, agentFromBody, buildAgentSystemMessage, publicAgent, AGENT_CATEGORIES } from "./lib/agents.mjs";
import { maybeRunAgentTools } from "./lib/agent-tools.mjs";
import {
  normalizeKnowledgeBases, normalizeKnowledgeBase, knowledgeBaseFromBody,
  chunkText, embedTexts, retrieveTopK, keywordRetrieve, buildRagContext, KB_CONSTANTS,
} from "./lib/knowledge.mjs";
import { chatTaskSystemPrompt, normalizeChatTaskMode } from "./lib/chat-tasks.mjs";
import { generateArtifact, normalizeArtifactInput } from "./lib/artifacts.mjs";
import { appendUserArtifact, normalizeUserArtifacts } from "./lib/artifact-store.mjs";
import { buildFinanceMonitor, dayKey, buildTokenLogDetail, buildTechDailyReport, buildProfitAnalysis, buildCashierDetail, buildInvoiceDetail, quotaToCNY, DEFAULT_USD_RATE } from "./lib/finance-monitor.mjs";
import { canPurchasePlan } from "./lib/plan-eligibility.mjs";
import {
  mergeDefaultPlans,
  normalizePlanInput,
  normalizePurchaseBilling,
  normalizeRechargeAmount,
  quarantineInvalidPlans,
} from "./lib/plan-config.mjs";
import { createWindowRateLimiter, hashPassword, requestClientId, verifyPassword } from "./lib/security.mjs";
import { buildPackageQuotaSummary } from "./lib/package-quota.mjs";
import { createNumericOrderId } from "./lib/order-id.mjs";
import {
  adminOrderDeletionDecision,
  recoverWalletPlanPurchases,
} from "./lib/order-accounting-recovery.mjs";
import {
  manualCashReceiptDecision,
  migrateLegacyPlanRechargeOrders,
  summarizeOrderAccounting,
} from "./lib/order-accounting.mjs";
import { buildCustomerApiKeyUsage } from "./lib/api-key-usage.mjs";
import {
  applyGatewayToolBilling,
  applyGatewayQuotaOperation,
  finalizeGatewayToolBillingProjection,
  listGatewayToolBilling,
} from "./lib/gateway-quota.mjs";
import {
  findApiKeyOwner,
  quoteBillableTool,
  settledToolUsage,
} from "./lib/tool-billing.mjs";
import {
  deferToolBillingRecovery,
  enqueueToolBillingRecovery,
  removeToolBillingRecovery,
  sanitizeToolBillingRecoveryStore,
  selectDueToolBillingRecoveries,
  toolFailureBillingAction,
} from "./lib/tool-recovery.mjs";
import { trimMediaTasks } from "./lib/media-recovery.mjs";
import {
  buildMediaRequestFingerprint,
  findMediaRequest,
  normalizeMediaRequestId,
  releaseMediaTask,
  tryClaimMediaTask,
} from "./lib/media-idempotency.mjs";
import {
  SUPPORT_KNOWLEDGE_CATEGORY_LABELS,
  SUPPORT_KNOWLEDGE_SEED_VERSION,
  SUPPORT_KNOWLEDGE_STATUS_LABELS,
  SUPPORT_KNOWLEDGE_VISIBILITY_LABELS,
  answerSupportAccountQuestion,
  buildSupportAccountSnapshot,
  migrateSupportKnowledgeBase,
  normalizeSupportFeedbackInput,
  normalizeSupportKnowledgeBase,
  normalizeSupportKnowledgeEntry,
  normalizeSupportTicketAdminInput,
  normalizeSupportTicketInput,
  normalizeSupportUnmatchedQuestion,
  publicSupportKnowledgeEntry,
  supportAccountQueryType,
} from "./lib/support.mjs";

const verifyCodes = new Map();
const activePlanPurchases = new Set();
const activeMediaSubmissions = new Set();
const activeArtifactJobs = new Set();
const PORT = Number(process.env.PORT || 3002);
const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), "data");
const STORE_FILE = join(DATA_DIR, "store.json");
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@local";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "change-me-now";
const APP_NAME = process.env.APP_NAME || "盈倍云";
const DEFAULT_RECHARGE_AMOUNTS = Object.freeze([10, 50, 100, 1000, 2000, 5000, 10000]);
const REGISTER_TRIAL_CREDITS = Number(process.env.REGISTER_TRIAL_CREDITS || 10000);
const QNAIGC_CHAT_BASE_URL = (process.env.QNAIGC_CHAT_BASE_URL || "").replace(/\/+$/, "");
const QNAIGC_CHAT_API_KEY = process.env.QNAIGC_CHAT_API_KEY || "";
const QNAIGC_TIMEOUT_MS = Math.max(1_000, Number(process.env.QNAIGC_TIMEOUT_MS || 15_000));
// Qiniu media uses the same Bearer credential as chat by default. A dedicated
// media base/key can be supplied later without changing the customer API.
const QNAIGC_MEDIA_BASE_URL = (process.env.QNAIGC_MEDIA_BASE_URL || QNAIGC_CHAT_BASE_URL || "https://api.qnaigc.com").replace(/\/+$/, "");
const QNAIGC_MEDIA_API_KEY = process.env.QNAIGC_MEDIA_API_KEY || QNAIGC_CHAT_API_KEY;
// Totas Seedance 媒体上游:视频生成走 /api/v3/contents/generations/tasks。
// 密钥只允许由服务器环境变量注入，不能下发给浏览器或写入持久化数据。
const TOTAS_MEDIA_BASE_URL = (process.env.TOTAS_MEDIA_BASE_URL || "https://api.totas.cn/api/v3").replace(/\/+$/, "");
const TOTAS_MEDIA_API_KEY = process.env.TOTAS_MEDIA_API_KEY || "";
// 仅用于轮询切换前已经提交的 Ark 任务，新的媒体目录不再提供 Ark Seedance。
const ARK_MEDIA_BASE_URL = (process.env.ARK_MEDIA_BASE_URL || "https://ark.cn-beijing.volces.com/api/v3").replace(/\/+$/, "");
const ARK_MEDIA_API_KEY = process.env.ARK_API_KEY || "";
// Official Seedance channel (Ark-compatible video API). Isolated from Totas and
// from legacy Ark polling — do not point ARK_API_KEY / ARK_MEDIA_BASE_URL here.
const MODELLAND_MEDIA_BASE_URL = (process.env.MODELLAND_MEDIA_BASE_URL || "https://www.modelland.cc/api/v3").replace(/\/+$/, "");
const MODELLAND_MEDIA_API_KEY = process.env.MODELLAND_MEDIA_API_KEY || "";
const MODELLAND_ASSET_ENDPOINT = (process.env.MODELLAND_ASSET_ENDPOINT || "https://www.modelland.cc").replace(/\/+$/, "");
const MAX_JSON_BODY_BYTES = Math.max(1024, Number(process.env.MAX_JSON_BODY_BYTES || 32 * 1024 * 1024));
const MAX_CALLBACK_BODY_BYTES = Math.max(1024, Number(process.env.MAX_CALLBACK_BODY_BYTES || 1024 * 1024));
const PUBLIC_DIR = resolve(process.cwd(), "public");
const SEARCH_RESULT_LIMIT = 3;
const SEARCH_CONTENT_LIMIT = 400;
const CHAT_HISTORY_LIMIT = 8;
const CHAT_MAX_TOKENS = 8192;
const QINIU_CHAT_DEFAULT_PARAMS = Object.freeze({
  stream: true,
  max_tokens: CHAT_MAX_TOKENS,
  temperature: 0.7,
  top_p: 1,
  presence_penalty: 0,
  frequency_penalty: 0,
  repetition_penalty: 1.1,
});
const QINIU_CHAT_PARAM_KEYS = Object.freeze([
  "stream",
  "max_tokens",
  "temperature",
  "top_p",
  "top_k",
  "presence_penalty",
  "frequency_penalty",
  "repetition_penalty",
  "thinking",
  "reasoning_effort",
  "response_format",
  "image_config",
  "tools",
  "tool_choice",
  "stop",
]);
const GATEWAY_DB = {
  host: process.env.MYSQL_HOST || "mysql",
  port: Number(process.env.MYSQL_PORT || 3306),
  database: process.env.MYSQL_DATABASE || "new-api",
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD || "",
};

const sessions = new Map();
let storeCache = null;
let storeLoadPromise = null;
let storeWriteQueue = Promise.resolve();
let toolBillingQueue = Promise.resolve();

// 每个用户的在途对话请求数:userId -> Set<requestId>。限制单用户最多 3 个并发对话,
// 与前端 MAX_CONCURRENT_CHATS 对齐,防止刷接口把上游额度打爆。
const userActiveChats = new Map();
const MAX_CONCURRENT_CHATS = 3;
const loginRateLimiter = createWindowRateLimiter({ limit: 10, windowMs: 15 * 60_000 });
const registrationRateLimiter = createWindowRateLimiter({ limit: 10, windowMs: 60 * 60_000 });
const emailRateLimiter = createWindowRateLimiter({ limit: 5, windowMs: 60 * 60_000 });
const supportFeedbackRateLimiter = createWindowRateLimiter({ limit: 60, windowMs: 60 * 60_000 });
const supportTicketRateLimiter = createWindowRateLimiter({ limit: 5, windowMs: 60 * 60_000 });
const mediaRateLimiter = createWindowRateLimiter({ limit: 12, windowMs: 60 * 60_000 });
const apiKeyUsageRateLimiter = createWindowRateLimiter({ limit: 60, windowMs: 5 * 60_000 });
const artifactRateLimiter = createWindowRateLimiter({ limit: 30, windowMs: 10 * 60_000 });
const MEDIA_MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const MEDIA_IMAGE_SIZES = Object.freeze(["1024x1024", "1536x1024", "1792x1024", "1024x1536", "1024x1792", "1344x768", "768x1344", "1248x832", "832x1248", "1184x864", "864x1184", "1152x896", "896x1152", "1536x672"]);
const MEDIA_VIDEO_SIZES = Object.freeze(["1920x1080", "1080x1920", "1280x720", "720x1280", "1080x1080", "720x720"]);
const MEDIA_VIDEO_SECONDS = Object.freeze(["5", "10"]);
// Totas 已确认的 doubao-seedance-2.0 调用参数：720P、16:9、5 秒、生成音频。
const TOTAS_SEEDANCE_VIDEO_SIZES = Object.freeze(["1280x720"]);
const TOTAS_SEEDANCE_VIDEO_SECONDS = Object.freeze(["5"]);
const MEDIA_VIDEO_SIZE_LABELS = Object.freeze({
  "1920x1080": "1920×1080 · 1080P 横屏",
  "1080x1920": "1080×1920 · 1080P 竖屏",
  "1280x720": "1280×720 · 720P 横屏",
  "720x1280": "720×1280 · 720P 竖屏",
  "1080x1080": "1080×1080 · 1080P 方形",
  "720x720": "720×720 · 720P 方形",
});
// 七牛云官方模型广场价格（2026-07-28 抓取）：
//   Kling-V2.1 文生图 ¥0.10/张；Kling-Video O1 标准 ¥0.60/秒，Pro ¥0.80/秒。
// New API 的 quota 口径为 500,000 quota/USD；财务模块默认汇率为 7.3 CNY/USD。
// 统一换算后，媒体扣费仍使用平台 Token，避免媒体调用绕过余额与财务日清。
const QINIU_MEDIA_PRICING_SOURCE = "qiniu-ai-model-square-2026-07-28";
const QINIU_MEDIA_QUOTA_PER_USD = 500000;
const QUOTA_PER_USD = 500000;
const QINIU_MEDIA_USD_CNY_RATE = envNumberOrDefault("QNAIGC_MEDIA_USD_CNY_RATE", 7.3);
const QINIU_KLING_IMAGE_PRICE_CNY = 0.1;
const QINIU_KLING_O1_STANDARD_PRICE_CNY = 0.6;
const QINIU_KLING_O1_PRO_PRICE_CNY = 0.8;
const TOOL_BILLING_INTERNAL_SECRET = process.env.TOOL_BILLING_INTERNAL_SECRET || "";
const QINIU_SEARCH_PRICE_CNY_PER_REQUEST = envNumberOrDefault("QNAIGC_SEARCH_PRICE_CNY_PER_REQUEST", 0.036);
const QINIU_TOOL_USD_CNY_RATE_FALLBACK = envNumberOrDefault("QNAIGC_TOOL_USD_CNY_RATE", 6.7892);
// 沿用既有 Seedance 用户侧按秒 Token 定价；实际供应商成本不在前端展示或推断。
const LEGACY_SEEDANCE_VIDEO_PRICE_CNY = 1.51;

function qiniuCnyToCredits(cny) {
  const price = Number(cny);
  const rate = Number(QINIU_MEDIA_USD_CNY_RATE);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(rate) || rate <= 0) return 0;
  return Math.ceil((price * QINIU_MEDIA_QUOTA_PER_USD) / rate);
}

const OFFICIAL_MEDIA_BILLING_DEFAULTS = Object.freeze({
  imageCredits: qiniuCnyToCredits(QINIU_KLING_IMAGE_PRICE_CNY),
  videoCreditsPerSecond: qiniuCnyToCredits(QINIU_KLING_O1_STANDARD_PRICE_CNY),
  videoProMultiplier: QINIU_KLING_O1_PRO_PRICE_CNY / QINIU_KLING_O1_STANDARD_PRICE_CNY,
});

function envNumberOrDefault(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// 显式设置为 0 仍可关闭媒体调用（例如维护期间）；未设置时使用七牛官方价格换算值。
const MEDIA_IMAGE_CREDITS_ENV = envNumberOrDefault("QNAIGC_MEDIA_IMAGE_CREDITS", OFFICIAL_MEDIA_BILLING_DEFAULTS.imageCredits);
const MEDIA_VIDEO_CREDITS_PER_SECOND_ENV = envNumberOrDefault("QNAIGC_MEDIA_VIDEO_CREDITS_PER_SECOND", OFFICIAL_MEDIA_BILLING_DEFAULTS.videoCreditsPerSecond);
const MEDIA_VIDEO_PRO_MULTIPLIER_ENV = envNumberOrDefault("QNAIGC_MEDIA_VIDEO_PRO_MULTIPLIER", OFFICIAL_MEDIA_BILLING_DEFAULTS.videoProMultiplier);
const TOTAS_SEEDANCE_VIDEO_CREDITS_PER_SECOND_ENV = envNumberOrDefault(
  "TOTAS_SEEDANCE_VIDEO_CREDITS_PER_SECOND",
  envNumberOrDefault("ARK_SEEDANCE_VIDEO_CREDITS_PER_SECOND", qiniuCnyToCredits(LEGACY_SEEDANCE_VIDEO_PRICE_CNY)),
);

function normalizeMediaBilling(value = {}) {
  const source = isPlainObject(value) ? value : {};
  const imageCredits = Number(source.imageCredits ?? MEDIA_IMAGE_CREDITS_ENV);
  const videoCreditsPerSecond = Number(source.videoCreditsPerSecond ?? MEDIA_VIDEO_CREDITS_PER_SECOND_ENV);
  const videoProMultiplier = Number(source.videoProMultiplier ?? MEDIA_VIDEO_PRO_MULTIPLIER_ENV);
  // 兼容已持久化的 arkVideoCreditsPerSecond，切换上游不会改变用户已有的 Seedance 定价。
  const seedanceVideoCreditsPerSecond = Number(source.seedanceVideoCreditsPerSecond ?? source.arkVideoCreditsPerSecond ?? TOTAS_SEEDANCE_VIDEO_CREDITS_PER_SECOND_ENV);
  return {
    currency: "Token",
    imageCredits: Number.isFinite(imageCredits) ? Math.max(0, Math.ceil(imageCredits)) : 0,
    videoCreditsPerSecond: Number.isFinite(videoCreditsPerSecond) ? Math.max(0, Math.ceil(videoCreditsPerSecond)) : 0,
    videoProMultiplier: Number.isFinite(videoProMultiplier) ? Math.max(1, videoProMultiplier) : 1,
    seedanceVideoCreditsPerSecond: Number.isFinite(seedanceVideoCreditsPerSecond) ? Math.max(0, Math.ceil(seedanceVideoCreditsPerSecond)) : 0,
  };
}

function mediaBillingConfig(store) {
  return normalizeMediaBilling(store?.meta?.mediaBilling);
}

function mediaQuote(store, model, { seconds = "5", mode = "std" } = {}) {
  const billing = mediaBillingConfig(store);
  if (model.kind === "image") {
    return {
      configured: billing.imageCredits > 0,
      units: 1,
      unit: "image",
      rate: billing.imageCredits,
      cost: billing.imageCredits,
      label: `${billing.imageCredits} Token/张`,
    };
  }
  const duration = Math.max(1, Number(seconds) || 5);
  // Legacy per-second Seedance quote (adv / historical catalog). Official and
  // current token-priced Seedance creates use arkQuote instead.
  if (model.provider === "totas" || model.provider === "official") {
    const rate = billing.seedanceVideoCreditsPerSecond;
    return {
      configured: rate > 0,
      units: duration,
      unit: "second",
      rate,
      cost: rate * duration,
      label: `${rate} Token/秒`,
    };
  }
  const qualityMultiplier = mode === "pro" ? billing.videoProMultiplier : 1;
  const rate = Math.ceil(billing.videoCreditsPerSecond * qualityMultiplier);
  return {
    configured: rate > 0,
    units: duration,
    unit: "second",
    rate,
    cost: rate * duration,
    label: `${rate} Token/秒`,
  };
}

const MEDIA_MODELS = Object.freeze({
  // 可灵(七牛)媒体模型已于 2026-10-27 下线；Totas Seedance 仅通过 /api/v3 API 提供。
});

// 媒体模型目录同时写入 data/store.json。这样即使后续更新门户代码、重建镜像或
// 修改 New API 的文本模型价格，已经发布的图片/视频模型也不会依赖临时的接口结果。
// 目前仅允许内置模型的可持久化展示配置，避免把任意 store.json 内容作为上游模型调用。
const MEDIA_CATALOG_VERSION = 1;

function isRetiredQiniuKlingMedia(item = {}) {
  const id = String(item.id || "");
  const provider = String(item.provider || "").toLowerCase();
  return id.startsWith("qiniu/kling") || provider === "qiniu";
}

function normalizeMediaCatalog(value) {
  const entries = Array.isArray(value)
    ? value
    : (isPlainObject(value) ? Object.values(value) : []);
  const saved = new Map(entries
    .filter((item) => isPlainObject(item) && typeof item.id === "string")
    .filter((item) => !isRetiredQiniuKlingMedia(item))
    .map((item) => [item.id, item]));

  return Object.values(MEDIA_MODELS)
    .filter((item) => !isRetiredQiniuKlingMedia(item))
    .map((builtIn) => {
      const current = saved.get(builtIn.id) || {};
      return {
        ...builtIn,
        // enabled 可由未来的后台开关维护；目录合并永远不会删除内置媒体模型。
        enabled: current.enabled !== false,
      };
    });
}

function mediaCatalogModels(store) {
  const builtIn = normalizeMediaCatalog(store?.meta?.mediaCatalog);
  const known = new Set(builtIn.map((item) => item.id));
  const extra = (typeof ARK_SEEDANCE_MODELS !== "undefined" && ARK_SEEDANCE_MODELS)
    ? seedanceCatalogEntries().filter((item) => !known.has(item.id))
    : [];
  return [...builtIn, ...extra];
}

function seedanceLabelOf(modelName, def = {}) {
  if (def.label) return def.label;
  if (modelName === "doubao-seedance-2.0") return "Seedance 2.0";
  if (modelName === "doubao-seedance-2.0-adv") return "Seedance 2.0 画质增强版";
  if (modelName === "doubao-seedance-2.5-adv") return "Seedance 2.5 画质增强版";
  return modelName;
}

function seedanceProviderOf(def = {}) {
  return def.provider === "official" ? "official" : "totas";
}

function seedanceChannelConfigured(def = {}) {
  return seedanceProviderOf(def) === "official"
    ? Boolean(getModellandMediaUpstream())
    : Boolean(getTotasMediaUpstream());
}

// Temporary: hide and locally reject official 4k until the official
// channel accepts it again. Keep uhd unit prices in ARK_SEEDANCE_MODELS.
const OFFICIAL_4K_TEMPORARILY_UNAVAILABLE = true;
function isUhdResolution(value) {
  const res = String(value || "").toLowerCase();
  return res === "4k" || res === "uhd" || res === "2160p";
}

function seedanceResolutionsOf(def = {}) {
  const list = Array.isArray(def.resolutions) && def.resolutions.length ? def.resolutions : ARK_RESOLUTIONS;
  return list.filter((value) => {
    if (!ARK_ALL_RESOLUTIONS.includes(value)) return false;
    if (OFFICIAL_4K_TEMPORARILY_UNAVAILABLE && seedanceProviderOf(def) === "official" && isUhdResolution(value)) return false;
    return true;
  });
}

function seedanceMinPriceCny(prices = {}, { includeUhd = true } = {}) {
  const keys = ["std", "hd", "videoInputStd", "videoInputHd"];
  if (includeUhd) keys.push("uhd", "videoInputUhd");
  const values = keys
    .map((key) => Number(prices[key]))
    .filter((value) => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : 0;
}

function listAvailableSeedanceModelNames() {
  return Object.entries(ARK_SEEDANCE_MODELS)
    .filter(([modelName, def]) => !isTemporarilyDisabledSeedanceModel(modelName) && seedanceChannelConfigured(def))
    .map(([modelName]) => modelName);
}

function seedanceCatalogEntries() {
  return Object.entries(ARK_SEEDANCE_MODELS)
    .filter(([modelName, def]) => !isTemporarilyDisabledSeedanceModel(modelName) && seedanceChannelConfigured(def))
    .map(([modelName, def]) => {
      const prices = def.priceCnyPerMTokens || {};
      const channelEnabled = seedanceChannelConfigured(def);
      const provider = seedanceProviderOf(def);
      const includeUhd = !(OFFICIAL_4K_TEMPORARILY_UNAVAILABLE && provider === "official");
      const minPrice = seedanceMinPriceCny(prices, { includeUhd });
      return {
        id: modelName,
        label: seedanceLabelOf(modelName, def),
        kind: "video",
        provider,
        upstreamModel: def.upstreamModel || modelName,
        brand: "Seedance",
        providerLabel: "Seedance",
        channelEnabled,
        unavailableMessage: "视频通道暂未配置，请联系管理员",
        billingConfigured: channelEnabled && minPrice > 0,
        supportsReferenceImage: true,
        description: "文生视频 / 图生视频，按实际 token 以人民币结算；失败全额退款。",
        capabilities: provider === "official"
          ? (String(modelName).includes("2-5")
            ? ["文生视频", "图生视频", "参考图/视频/音频", "可选生成声音", "Draft/编辑/延展", "duration=-1"]
            : ["文生视频", "图生视频", "参考图/视频/音频", "可选生成声音", "duration=-1", "4k" ].filter((c) => c !== "4k" || seedanceResolutionsOf(def).includes("4k")))
          : ["文生视频", "图生视频", "参考图/视频/音频", "可选生成声音"],
        resolutions: seedanceResolutionsOf(def),
        maxDuration: def.maxDuration || ARK_DURATION_MAX,
        priceCnyPerMTokens: { ...prices },
        pricingLabel: minPrice > 0 ? `¥${minPrice} 起 / 百万 token` : "管理员待配置媒体价格",
        pricingUnitLabel: "按实际 token 结算（人民币）",
        pricingReferenceLabel: "按实际用量以人民币结算，失败全额退款",
        enabled: true,
      };
    });
}

function seedanceConsoleModels() {
  const durationsAll = [];
  for (let s = ARK_DURATION_MIN; s <= ARK_DURATION_MAX; s += 1) durationsAll.push({ value: String(s), label: `${s} 秒` });
  return seedanceCatalogEntries().map((item) => {
    const official = item.provider === "official";
    const official25 = official && /seedance-2-5/.test(String(item.id || ""));
    const durations = durationsAll.filter((entry) => Number(entry.value) <= (item.maxDuration || ARK_DURATION_MAX));
    if (official) durations.push({ value: "-1", label: "由模型选择（-1）" });
    return {
      ...item,
      resolutions: (item.resolutions || []).map((value) => ({ value, label: value })),
      ratios: ARK_RATIOS.map((value) => ({ value, label: value })),
      durations,
      defaults: official ? { ...ARK_DEFAULTS, ratio: "adaptive" } : { ...ARK_DEFAULTS },
      mediaKind: "video",
      consoleEngine: "seedance-ark",
      supportsDurationAuto: official,
      supportsDraft: official25,
      supportsOmniReferenceTaskType: official25,
      supportsOutputFormat: official25,
      supportsCallbackUrl: official,
      supportsOfficialAssets: official,
      supportsSeed: true,
      supportsCameraFixed: !official,
      supportsTools: official,
      supportsDraftFinal: official25,
      optionalPrompt: official,
      supportsAudioDataUri: official,
      mediaLimits: official
        ? officialMultimodalLimits({ id: item.id, provider: item.provider, upstreamModel: item.id })
        : { maxImages: 11, maxVideos: 11, maxAudios: 11, clipMin: 2, clipMax: item.maxDuration || ARK_DURATION_MAX, totalMax: 11, audioOnly: false, optionalText: false },
      promptLanguages: official ? officialPromptLanguages({ id: item.id, provider: item.provider, upstreamModel: item.id }) : undefined,
    };
  });
}

function publicMediaModels(store) {
  const billing = mediaBillingConfig(store);
  return mediaCatalogModels(store).filter((item) => !isTemporarilyDisabledSeedanceModel(item.id) && !isTemporarilyDisabledSeedanceModel(item.upstreamModel)).map(({ upstreamModel, ...item }) => {
    const isSeedance = item.provider === "totas" || item.provider === "official" || String(item.id || "").includes("seedance");
    const quote = isSeedance && item.pricingLabel
      ? { configured: item.billingConfigured !== false, rate: seedanceMinPriceCny(item.priceCnyPerMTokens || {}, { includeUhd: !(OFFICIAL_4K_TEMPORARILY_UNAVAILABLE && item.provider === "official") }), label: item.pricingLabel }
      : mediaQuote(store || { meta: { mediaBilling: billing } }, item, { seconds: "5", mode: "std" });
    const channelEnabled = isSeedance
      ? (item.channelEnabled != null ? Boolean(item.channelEnabled) : seedanceChannelConfigured(item))
      : Boolean(getQiniuMediaUpstream());
    const qualityModes = item.kind === "video"
      ? (item.qualityModes || []).map((mode) => {
          const modeQuote = mediaQuote(store || { meta: { mediaBilling: billing } }, item, { seconds: "5", mode: mode.value });
          return { ...mode, rate: modeQuote.rate, priceLabel: modeQuote.label };
        })
      : [];
    return {
      ...item,
      mediaKind: item.kind,
      date: item.date,
      channelEnabled,
      unavailableMessage: item.unavailableMessage || "视频通道暂未配置，请联系管理员",
      sizes: (item.sizes || []).map((value) => ({ value, label: MEDIA_VIDEO_SIZE_LABELS[value] || value })),
      seconds: (item.seconds || []).map((value) => ({ value, label: `${value} 秒` })),
      qualityModes,
      pricingRate: quote.rate,
      pricingLabel: quote.configured ? quote.label : "管理员待配置媒体价格",
      pricingUnitLabel: item.kind === "image" ? "按张结算" : (isSeedance ? (item.pricingUnitLabel || "按实际 token 结算（人民币）") : "按秒结算（Pro 按质量倍率）"),
      pricingReferenceLabel: isSeedance
        ? (item.pricingReferenceLabel || "按实际用量以人民币结算，失败全额退款")
        : item.kind === "image"
        ? `参考价 ¥${QINIU_KLING_IMAGE_PRICE_CNY.toFixed(2)}/张`
        : `参考价 ¥${QINIU_KLING_O1_STANDARD_PRICE_CNY.toFixed(2)}/秒（Pro ¥${QINIU_KLING_O1_PRO_PRICE_CNY.toFixed(2)}/秒）`,
      pricingProLabel: item.kind === "video" && !isSeedance && quote.configured
        ? `Pro ${Math.ceil(billing.videoCreditsPerSecond * billing.videoProMultiplier).toLocaleString("zh-CN")} Token/秒`
        : "",
      billingConfigured: quote.configured,
    };
  });
}
const supportAccountRateLimiter = createWindowRateLimiter({ limit: 30, windowMs: 5 * 60_000 });

// session 持久化到文件,portal 重启不丢失登录态(24h 过期自动清理)
const SESSIONS_FILE = join(DATA_DIR, "sessions.json");
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
function loadSessions() {
  try {
    const raw = JSON.parse(readFileSync(SESSIONS_FILE, "utf8"));
    const cutoff = Date.now() - SESSION_TTL_MS;
    for (const [sid, s] of Object.entries(raw || {})) {
      const ts = s && s.createdAt ? Date.parse(s.createdAt) : 0;
      if (ts && ts > cutoff) sessions.set(sid, s);
    }
  } catch { /* 无文件或损坏,忽略 */ }
}
async function saveSessions() {
  try {
    const obj = {};
    for (const [sid, s] of sessions.entries()) obj[sid] = s;
    await writeFile(SESSIONS_FILE, JSON.stringify(obj, null, 2), "utf8");
  } catch { /* 写失败忽略 */ }
}
loadSessions();
let mysqlPool;

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function now() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function makeApiKey() {
  return `sk-mh-${randomBytes(24).toString("base64url")}`;
}

function makePassword() {
  return randomBytes(9).toString("base64url");
}

function unix() {
  return Math.floor(Date.now() / 1000);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonObject(value) {
  if (isPlainObject(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function optionalNumber(value, fallback, { integer = false, min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(Math.max(n, min), max);
  return integer ? Math.trunc(clamped) : clamped;
}

function normalizeQiniuChatParamObject(value = {}, { withDefaults = false } = {}) {
  const source = parseJsonObject(value);
  const merged = withDefaults ? { ...QINIU_CHAT_DEFAULT_PARAMS, ...source } : source;
  const normalized = {};
  for (const key of QINIU_CHAT_PARAM_KEYS) {
    if (merged[key] === undefined || merged[key] === null || merged[key] === "") continue;
    normalized[key] = merged[key];
  }
  if (merged.stream !== undefined) normalized.stream = merged.stream === true || merged.stream === "true";
  if (merged.max_tokens !== undefined || merged.maxTokens !== undefined || withDefaults) {
    normalized.max_tokens = optionalNumber(merged.max_tokens ?? merged.maxTokens, QINIU_CHAT_DEFAULT_PARAMS.max_tokens, { integer: true, min: 1 });
  }
  if (merged.temperature !== undefined || withDefaults) {
    normalized.temperature = optionalNumber(merged.temperature, QINIU_CHAT_DEFAULT_PARAMS.temperature, { min: 0, max: 2 });
  }
  if (merged.top_p !== undefined || withDefaults) {
    normalized.top_p = optionalNumber(merged.top_p, QINIU_CHAT_DEFAULT_PARAMS.top_p, { min: 0, max: 1 });
  }
  if (merged.top_k !== undefined) normalized.top_k = optionalNumber(merged.top_k, undefined, { integer: true, min: 1 });
  if (merged.presence_penalty !== undefined || withDefaults) {
    normalized.presence_penalty = optionalNumber(merged.presence_penalty, QINIU_CHAT_DEFAULT_PARAMS.presence_penalty, { min: -2, max: 2 });
  }
  if (merged.frequency_penalty !== undefined || withDefaults) {
    normalized.frequency_penalty = optionalNumber(merged.frequency_penalty, QINIU_CHAT_DEFAULT_PARAMS.frequency_penalty, { min: -2, max: 2 });
  }
  if (merged.repetition_penalty !== undefined || withDefaults) {
    normalized.repetition_penalty = optionalNumber(merged.repetition_penalty, QINIU_CHAT_DEFAULT_PARAMS.repetition_penalty, { min: 0 });
  }
  return normalized;
}

function normalizeQiniuChatDefaults(value = {}) {
  return normalizeQiniuChatParamObject(value, { withDefaults: true });
}

function pickQiniuChatOverrides(body = {}) {
  const overrides = {};
  for (const key of QINIU_CHAT_PARAM_KEYS) {
    if (body[key] !== undefined) overrides[key] = body[key];
  }
  if (body.maxTokens !== undefined) overrides.max_tokens = body.maxTokens;
  return normalizeQiniuChatParamObject(overrides);
}

function buildQiniuChatPayload(defaults, { model, messages, body = {} }) {
  return {
    ...normalizeQiniuChatDefaults(defaults),
    ...pickQiniuChatOverrides(body),
    model,
    messages,
  };
}

async function db() {
  if (!GATEWAY_DB.password) return null;
  if (!mysqlPool) {
    const mysql = await import("mysql2/promise");
    mysqlPool = mysql.createPool({
      ...GATEWAY_DB,
      waitForConnections: true,
      connectionLimit: 4,
      namedPlaceholders: true,
    });
  }
  return mysqlPool;
}

async function ensureGatewayUser(user, {
  initialQuota = Number(user?.balance || 0),
  withState = false,
} = {}) {
  const pool = await db();
  if (!pool) return null;

  if (user.gatewayUserId) {
    const [rows] = await pool.execute(
      "SELECT id, status, deleted_at FROM users WHERE id = ? LIMIT 1",
      [user.gatewayUserId],
    );
    if (!rows.length || Number(rows[0].status) !== 1 || rows[0].deleted_at !== null) {
      throw toolBillingError("New API user is disabled", 403);
    }
    await pool.execute("UPDATE users SET `group` = ? WHERE id = ?", ["default", user.gatewayUserId]);
    return withState
      ? { gatewayUserId: Number(user.gatewayUserId), created: false }
      : user.gatewayUserId;
  }

  const [existing] = await pool.execute("SELECT id, status, deleted_at FROM users WHERE username = ? OR email = ? LIMIT 1", [
    user.email,
    user.email,
  ]);
  if (existing.length > 0) {
    user.gatewayUserId = existing[0].id;
    if (Number(existing[0].status) !== 1 || existing[0].deleted_at !== null) {
      throw toolBillingError("New API user is disabled", 403);
    }
    await pool.execute("UPDATE users SET `group` = ? WHERE id = ?", ["default", user.gatewayUserId]);
    return withState
      ? { gatewayUserId: Number(user.gatewayUserId), created: false }
      : user.gatewayUserId;
  }

  const accessToken = randomBytes(16).toString("hex");
  const [result] = await pool.execute(
    "INSERT INTO users (username, password, display_name, role, status, email, access_token, quota, used_quota, request_count, `group`, created_at, last_login_at) VALUES (?, ?, ?, 1, 1, ?, ?, ?, 0, 0, ?, ?, 0)",
    [
      user.email,
      sha256(randomBytes(16).toString("hex")),
      user.name || user.email,
      user.email,
      accessToken,
      Math.max(0, Number(initialQuota || 0)),
      "default",
      unix(),
    ],
  );
  user.gatewayUserId = result.insertId;
  return withState
    ? { gatewayUserId: Number(user.gatewayUserId), created: true }
      : user.gatewayUserId;
}

async function resolveGatewayUserId(user, {
  allowInactive = false,
  initialQuota = Number(user?.balance || 0),
} = {}) {
  if (!allowInactive) {
    return ensureGatewayUser(user, { initialQuota });
  }
  const pool = await db();
  if (!pool) return null;
  const [rows] = user.gatewayUserId
    ? await pool.execute(
      "SELECT id FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1",
      [user.gatewayUserId],
    )
    : await pool.execute(
      "SELECT id FROM users WHERE (username = ? OR email = ?) AND deleted_at IS NULL LIMIT 1",
      [user.email, user.email],
    );
  if (!rows.length) return null;
  user.gatewayUserId = Number(rows[0].id);
  return user.gatewayUserId;
}

async function syncGatewayUserAccess(user, status) {
  const normalizedStatus = status === "active" ? "active" : "disabled";
  const pool = await db();
  if (!pool) throw toolBillingError("New API quota database is unavailable", 503);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = user.gatewayUserId
      ? await connection.execute(
        "SELECT id FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1 FOR UPDATE",
        [user.gatewayUserId],
      )
      : await connection.execute(
        "SELECT id FROM users WHERE (username = ? OR email = ?) AND deleted_at IS NULL LIMIT 1 FOR UPDATE",
        [user.email, user.email],
      );
    if (!rows.length) {
      await connection.commit();
      return false;
    }
    const gatewayUserId = Number(rows[0].id);
    user.gatewayUserId = gatewayUserId;
    const gatewayStatus = normalizedStatus === "active" ? 1 : 2;
    await connection.execute(
      "UPDATE users SET status = ? WHERE id = ? AND deleted_at IS NULL",
      [gatewayStatus, gatewayUserId],
    );
    await connection.execute(
      "UPDATE tokens SET status = 2 WHERE user_id = ? AND deleted_at IS NULL",
      [gatewayUserId],
    );
    if (normalizedStatus === "active") {
      const activeTokenIds = (user.apiKeys || [])
        .filter((key) => key.status === "active" && Number(key.gatewayTokenId || 0) > 0)
        .map((key) => Number(key.gatewayTokenId));
      if (activeTokenIds.length) {
        const placeholders = activeTokenIds.map(() => "?").join(",");
        await connection.execute(
          `UPDATE tokens SET status = 1 WHERE user_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
          [gatewayUserId, ...activeTokenIds],
        );
      }
    }
    await connection.commit();
    return true;
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original gateway access error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function reconcileDisabledGatewayUsers(store) {
  const disabledUsers = (store?.users || []).filter((user) => user.status === "disabled");
  if (!disabledUsers.length) return false;
  const pool = await db();
  if (!pool) throw toolBillingError("New API quota database is unavailable", 503);
  let changed = false;
  for (const user of disabledUsers) {
    const previousGatewayUserId = Number(user.gatewayUserId || 0);
    const synchronized = await syncGatewayUserAccess(user, "disabled");
    if (synchronized || Number(user.gatewayUserId || 0) !== previousGatewayUserId) {
      changed = true;
    }
  }
  if (changed) await saveStore(store);
  return changed;
}

async function syncGatewayQuota(user, delta = 0, {
  refund = false,
  kind,
  operationId,
  relatedOperationId = null,
  allowInactive = false,
} = {}) {
  const pool = await db();
  if (!pool) {
    throw toolBillingError("New API quota database is unavailable", 503);
  }
  const amount = Number(delta || 0);
  if (!Number.isSafeInteger(amount)) {
    throw toolBillingError("Quota delta must be a safe integer", 400);
  }
  if (amount === 0) return true;
  if (!String(operationId || "").trim()) {
    throw toolBillingError("Durable quota operation id is required", 500);
  }
  const gatewayUserId = Number(await resolveGatewayUserId(user, {
    allowInactive,
    initialQuota: Math.max(0, Number(user.balance || 0)),
  }) || 0);
  if (!gatewayUserId) {
    throw toolBillingError("New API user mapping is unavailable", 503);
  }
  const operationKind = String(kind || (
    refund ? "media_refund" : amount > 0 ? "package_credit" : "usage_debit"
  ));
  const result = await applyGatewayQuotaOperation(pool, {
    operationId: String(operationId),
    kind: operationKind,
    gatewayUserId,
    amount: Math.abs(amount),
    ...(relatedOperationId ? { relatedOperationId: String(relatedOperationId) } : {}),
    timestampMs: Date.now(),
  });

  if (result?.quota !== null && result?.quota !== undefined && Number.isFinite(Number(result.quota))) {
    user.balance = Math.max(0, Number(result.quota));
    user.usedCredits = buildPackageQuotaSummary({ ...user, balance: user.balance }).used;
  }
  return true;
}

async function refreshGatewayBalances(store, users = store.users) {
  const pool = await db();
  if (!pool) return false;
  const mappedUsers = users.filter((user) => Number(user.gatewayUserId || 0) > 0);
  if (!mappedUsers.length) return false;
  const ids = [...new Set(mappedUsers.map((user) => Number(user.gatewayUserId)))];
  const placeholders = ids.map(() => "?").join(",");
  const [rows] = await pool.execute(
    `SELECT id, quota, used_quota FROM users WHERE id IN (${placeholders})`,
    ids,
  );
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  let changed = false;
  for (const user of mappedUsers) {
    const gateway = byId.get(Number(user.gatewayUserId));
    if (!gateway) continue;
    const balance = Math.max(0, Number(gateway.quota || 0));
    const usedCredits = buildPackageQuotaSummary({ ...user, balance }).used;
    if (Number(user.balance || 0) !== balance || Number(user.usedCredits || 0) !== usedCredits) {
      user.balance = balance;
      user.usedCredits = usedCredits;
      changed = true;
    }
  }
  if (changed) await saveStore(store);
  return changed;
}

async function syncGatewayTokenLimits(key) {
  const pool = await db();
  if (!pool || !key?.gatewayTokenId) return;
  const limits = Array.isArray(key.modelLimits) ? key.modelLimits.filter(Boolean) : [];
  await pool.execute("UPDATE tokens SET model_limits_enabled = ?, model_limits = ? WHERE id = ?", [
    limits.length > 0 ? 1 : 0,
    limits.join(","),
    key.gatewayTokenId,
  ]);
}

async function listGatewayModels(store, { includeConfigured = false } = {}) {
  const configured = includeConfigured && Array.isArray(store.meta.upstreamModels) ? store.meta.upstreamModels : [];
  const pool = await db();
  if (!pool) return configured;
  try {
    const [rows] = await pool.execute(
      "SELECT DISTINCT a.model AS model_name FROM abilities a INNER JOIN channels c ON c.id = a.channel_id WHERE a.enabled = 1 AND c.status = 1 ORDER BY a.model",
    );
    const [channels] = await pool.execute("SELECT models FROM channels WHERE status = 1");
    const fromEnabledAbilities = rows.map((row) => row.model_name).filter(Boolean);
    const fromChannels = channels.flatMap((row) =>
      String(row.models || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    );
    return [...new Set([...fromEnabledAbilities, ...fromChannels, ...configured])].sort();
  } catch {
    return configured;
  }
}

// API Key「选择可用模型」：当前对外可售/可调用的媒体模型以 Totas Seedance 为准。
// 可灵(七牛)媒体已于 2026-10-27 下线；勿再把 upstreamModels 对话清单灌进 Key 限制勾选。
function normalizeSeedanceModelId(model) {
  const raw = String(model || "").trim();
  if (!raw) return "";
  // totas/doubao-seedance-* → 对外公开 id
  if (raw.startsWith("totas/")) return raw.slice("totas/".length);
  return raw;
}

// Temporary: hide/reject official undated 2.0 (since 2026-11-17) and
// Fast/Mini (2026-11-20). Keep integration/prices for historical tasks
// and settlement. Do not auto-rewrite requests to another model ID.
// Reversible from per-deploy backups under /opt/my-model-hub/backups/.
const TEMP_DISABLED_SEEDANCE_MODELS = new Set([
  "doubao-seedance-2.0",
  "doubao-seedance-2-0-fast-260128",
  "doubao-seedance-2-0-mini-260615",
]);
const SEEDANCE_TEMP_UNAVAILABLE_MESSAGE = "该模型暂时不可用，请选择其他可用的 Seedance 模型";
function isTemporarilyDisabledSeedanceModel(model) {
  return TEMP_DISABLED_SEEDANCE_MODELS.has(normalizeSeedanceModelId(model));
}

function listApiKeySelectableModels() {
  // 下拉只展示当前通道已配置且未临时下线的公开模型 id，不把 totas/ 别名再列一遍。
  const seedance = (typeof listAvailableSeedanceModelNames === "function")
    ? listAvailableSeedanceModelNames()
    : ["doubao-seedance-2.0-adv", "doubao-seedance-2.5-adv"];
  return [...new Set(seedance.map(normalizeSeedanceModelId).filter((name) => name && !isTemporarilyDisabledSeedanceModel(name)))]
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function apiKeyAllowsSeedanceModel(limits, modelName, modelDefId) {
  const allowed = (Array.isArray(limits) ? limits : []).map(String).filter(Boolean);
  if (!allowed.length) return true;
  const candidates = new Set([
    String(modelName || ""),
    String(modelDefId || ""),
    normalizeSeedanceModelId(modelName),
    normalizeSeedanceModelId(modelDefId),
  ].filter(Boolean));
  // 勾选公开 id 时，也放行对应 totas/ 别名（及反过来）
  for (const item of [...candidates]) {
    if (item && !item.startsWith("totas/")) candidates.add(`totas/${item}`);
  }
  const normalizedAllowed = new Set();
  for (const item of allowed) {
    normalizedAllowed.add(item);
    const pub = normalizeSeedanceModelId(item);
    if (pub) {
      normalizedAllowed.add(pub);
      normalizedAllowed.add(`totas/${pub}`);
    }
  }
  for (const c of candidates) {
    if (normalizedAllowed.has(c)) return true;
  }
  return false;
}

// 对话侧可用模型（控制台聊天/广场），与 API Key 勾选列表分离。
function isRetiredCustomerChatModel(model) {
  const name = String(model || "").trim().toLowerCase();
  if (!name) return false;
  // 智谱 GLM-5.x / 七牛代理线路已下线，客户侧不再展示、不可调用。
  if (name === "glm-5.2" || name === "glm-5.1" || name === "glm-5") return true;
  if (name.startsWith("z-ai/glm-5")) return true;
  if (name.startsWith("qiniu/glm-5")) return true;
  if (name.includes("glm-5.2") || name.includes("glm-5.1")) return true;
  return false;
}

function filterRetiredCustomerChatModels(models = []) {
  return (Array.isArray(models) ? models : []).filter((m) => !isRetiredCustomerChatModel(m));
}

function filterRetiredCustomerChatModelRows(rows = []) {
  return (Array.isArray(rows) ? rows : []).filter((row) => !isRetiredCustomerChatModel(row?.model_name || row?.model || row?.id));
}

async function listCustomerAvailableModels(store) {
  // 当前客户侧仅展示可用的 Seedance 视频模型；与模型广场 / API Key / 视频页对齐。
  // New API 中残留的历史对话渠道不得再进入工作台或「可用模型」统计。
  void store;
  return listApiKeySelectableModels();
}

function defaultModelRatio(models) {
  const base = {
    "deepseek-chat": 0.14,
    "deepseek-reasoner": 0.55,
    "qwen-turbo": 0.05,
    "qwen-plus": 0.15,
    "qwen-max": 0.5,
    "qwen-long": 0.15,
    "qwen-coder-plus": 0.15,
    "qwen-vl-max": 0.5,
    "gpt-4o-mini": 0.15,
    "gpt-4o": 2.5,
    "gpt-4.1-mini": 0.4,
    "gpt-4.1": 2,
    "claude-3-5-haiku": 0.5,
    "claude-3-5-sonnet": 1.5,
    "claude-3-7-sonnet": 1.5,
    "claude-sonnet-4": 1.5,
    "claude-opus-4": 7.5,
    "gemini-2.5-flash": 0.15,
    "gemini-2.5-pro": 1.25,
  };
  const ratio = {};
  for (const model of models) {
    if (model === "moonshotai/kimi-k3" || model === "kimi-k3") {
      ratio[model] = 1.4285714286;
      continue;
    }
    const hit = Object.entries(base).find(([prefix]) => model === prefix || model.startsWith(`${prefix}-`));
    ratio[model] = hit ? hit[1] : 0.2;
  }
  return ratio;
}

function defaultCompletionRatio(models) {
  const ratio = {};
  for (const model of models) {
    if (model === "moonshotai/kimi-k3" || model === "kimi-k3") ratio[model] = 5;
  }
  return ratio;
}

// 模型广场展示用的元数据(上下文/类型/能力/简介),来源:桌面《模型表》Excel + 厂商官网
const MODEL_META = {
  "deepseek/deepseek-v4-flash-202605": { ctx: "1024K", type: "对话", feat: ["工具调用", "长上下文"], desc: "DeepSeek-V4 系列预览版 MoE,284B 总参/13B 激活,支持 1M 超长上下文,适用日常问答、长文本与代码。" },
  "deepseek/deepseek-v4-pro-202606": { ctx: "1024K", type: "对话", feat: ["工具调用", "深度思考", "长上下文"], desc: "DeepSeek-V4 旗舰 MoE,1.6T 总参/49B 激活,原生 1M 上下文,编程与推理顶尖。" },
  "doubao-seed-1.6-flash": { ctx: "256K", type: "对话", feat: ["视觉输入", "工具调用", "深度思考"], desc: "豆包 Seed 1.6 Flash,轻量高速,支持图像理解与思考模式。" },
  "doubao-seed-1.6-thinking": { ctx: "256K", type: "对话", feat: ["视觉输入", "工具调用", "深度思考"], desc: "豆包 Seed 1.6 Thinking,强化深度推理与多模态理解。" },
  "GLM-5.2": { ctx: "1024K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "智谱 GLM-5.2 旗舰,稳定 1M 上下文,编程与长程任务能力显著提升。" },
  "minimax/minimax-m2.7": { ctx: "204K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "MiniMax M2.7 MoE,编程与 Agent 工具调用表现出色。" },
  "minimax/minimax-m3": { ctx: "1024K", type: "对话", feat: ["视觉输入", "工具调用", "深度思考", "AI编程"], desc: "MiniMax M3 新一代,多模态 + 长上下文,Agent 能力强。" },
  "moonshotai/kimi-k2.5": { ctx: "256K", type: "对话", feat: ["视觉输入", "工具调用"], desc: "Kimi K2.5,月之暗面多模态智能体,支持图像输入与工具调用。" },
  "moonshotai/kimi-k2.6": { ctx: "262K", type: "对话", feat: ["视觉输入", "工具调用", "深度思考", "AI编程", "长上下文"], desc: "Kimi K2.6 原生多模态智能体,4000+ 次工具调用,思考/即时双模式。" },
  "moonshotai/kimi-k2.7-code": { ctx: "256K", type: "对话", feat: ["视觉输入", "工具调用", "AI编程"], desc: "Kimi K2.7 Code,面向代码任务的 agentic 模型,长程软件工程能力增强。" },
  "moonshotai/kimi-k3": { ctx: "1024K", type: "对话", feat: ["工具调用", "深度思考", "图像理解", "结构化输出", "AI编程", "长上下文"], desc: "Kimi K3 是面向长程编程、知识工作和推理场景的旗舰模型，原生支持视觉理解与 1M 上下文。" },
  "qwen/qwen3.5-plus": { ctx: "1000K", type: "对话", feat: ["视觉输入", "工具调用", "视频理解", "结构化输出"], desc: "通义 Qwen3.5-Plus,1M 上下文,多模态理解 + 结构化输出。" },
  "qwen/qwen3.6-plus": { ctx: "1000K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "通义 Qwen3.6-Plus,思考/非思考双模式,代码与 Agent 增强。" },
  "qwen/qwen3.7-max": { ctx: "1000K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "通义 Qwen3.7-Max 旗舰,深度推理与复杂任务表现领先。" },
  "z-ai/glm-5": { ctx: "200K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "智谱 GLM-5,MoE 架构,中文理解与工具调用能力突出。" },
  "z-ai/glm-5.1": { ctx: "200K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "智谱 GLM-5.1,面向智能体工程,编程与长周期任务增强。" },
  "z-ai/glm-5.2": { ctx: "1024K", type: "对话", feat: ["工具调用", "深度思考", "AI编程"], desc: "智谱 GLM-5.2 旗舰,稳定 1M 上下文,编程与长程任务能力显著提升。" },
};

// 发布时间(来源:各厂商官网 / 硅基流动;moonshotai/kimi-k2.5 公开信息不详,为近似)
MODEL_META["qiniu/glm-5.2-202607"] = {
  ctx: "1024K",
  type: "对话",
  feat: ["工具调用", "深度思考", "AI编程"],
  desc: "GLM-5.2 是面向长任务时代的旗舰模型。支持真正可用的 1M 上下文，可承载项目级工程上下文，长程任务执行更稳定、工程规范遵循更可靠，一次任务即可完成从需求到多端部署的完整开发链路。",
};

const MODEL_DATE = {
  "deepseek/deepseek-v4-flash-202605": "2026-04-24",
  "deepseek/deepseek-v4-pro-202606": "2026-04-24",
  "doubao-seed-1.6-flash": "2025-06-11",
  "doubao-seed-1.6-thinking": "2025-06-11",
  "GLM-5.2": "2026-06-13",
  "minimax/minimax-m2.7": "2026-03-18",
  "minimax/minimax-m3": "2026-06-01",
  "moonshotai/kimi-k2.5": "2026-03",
  "moonshotai/kimi-k2.6": "2026-04-21",
  "moonshotai/kimi-k2.7-code": "2026-06-12",
  "moonshotai/kimi-k3": "2026-07-17",
  "qwen/qwen3.5-plus": "2026-02-15",
  "qwen/qwen3.6-plus": "2026-04-02",
  "qwen/qwen3.7-max": "2026-05-19",
  "z-ai/glm-5": "2026-02-11",
  "z-ai/glm-5.1": "2026-04-08",
  "z-ai/glm-5.2": "2026-06-13",
  "qiniu/glm-5.2-202607": "2026-06-13",
};
MODEL_META["kimi-k3"] = MODEL_META["moonshotai/kimi-k3"];
MODEL_DATE["kimi-k3"] = MODEL_DATE["moonshotai/kimi-k3"];

// 直接从 new-api 数据库读模型价格,绕开 new-api 的 /api/pricing
// (当 new-api 的 models 注册表为空时,/api/pricing 对所有人都返回空,模型广场就空了)
function withPublicMediaPricing(row = {}, item) {
  const isImage = item.kind === "image";
  // Legacy single-channel invariant: media_enabled: mediaEnabled && item.enabled !== false.
  // channelEnabled now preserves the same rule independently for Qiniu and Ark.
  return {
    ...row,
    model_name: item.id,
    enable_groups: Array.isArray(row.enable_groups) && row.enable_groups.length ? row.enable_groups : ["media"],
    model_ratio: Number(row.model_ratio ?? 0),
    completion_ratio: Number(row.completion_ratio ?? 0),
    context: row.context || "",
    type: isImage ? "图片生成" : "视频生成",
    features: isImage ? ["参考图", "异步任务"] : [...(item.capabilities || ["文生视频", "参考图"]), "异步任务"],
    desc: item.description,
    date: item.date || row.date || "",
    media_kind: item.kind,
    pricing_label: item.pricingLabel,
    pricing_unit_label: item.pricingUnitLabel,
    pricing_reference_label: item.pricingReferenceLabel,
    pricing_pro_label: item.pricingProLabel,
    billing_configured: item.billingConfigured,
    media_enabled: item.channelEnabled && item.enabled !== false,
  };
}

function appendPublicMediaPricing(models = [], store) {
  const mediaModels = publicMediaModels(store);
  const mediaById = new Map(mediaModels.map((item) => [item.id, item]));
  for (const source of Object.values(MEDIA_MODELS)) {
    const publicItem = mediaById.get(source.id);
    if (publicItem && source.upstreamModel) mediaById.set(source.upstreamModel, publicItem);
  }
  const rows = [];
  const known = new Set();

  for (const row of Array.isArray(models) ? models : []) {
    const modelId = String(row.model_name || row.model || "");
    if (isTemporarilyDisabledSeedanceModel(modelId)) continue;
    const media = mediaById.get(modelId);
    if (!media) {
      rows.push(row);
      continue;
    }
    if (known.has(media.id)) continue;
    rows.push(withPublicMediaPricing(row, media));
    known.add(media.id);
  }

  for (const item of mediaModels) {
    if (known.has(item.id)) continue;
    rows.push(withPublicMediaPricing({}, item));
  }
  return rows;
}

async function getPublicModelPricing() {
  const pool = await db();
  if (!pool) return null;
  const store = await loadStore();
  try {
    const [abis] = await pool.query(
      "SELECT model, GROUP_CONCAT(DISTINCT `group` SEPARATOR ',') AS grp FROM abilities WHERE enabled = 1 GROUP BY model",
    );
    const [opts] = await pool.query(
      "SELECT `key`, `value` FROM options WHERE `key` IN ('ModelRatio','CompletionRatio','USDExchangeRate','billing_setting.billing_mode','billing_setting.billing_expr','platform_pricing_tiers_v1')",
    );
    const opt = Object.fromEntries(opts.map((o) => [o.key, o.value]));
    let modelRatio = {};
    let completionRatio = {};
    let billingMode = {};
    let billingExpr = {};
    let tieredDisplay = {};
    try { modelRatio = JSON.parse(opt.ModelRatio || "{}"); } catch {}
    try { completionRatio = JSON.parse(opt.CompletionRatio || "{}"); } catch {}
    try { billingMode = JSON.parse(opt["billing_setting.billing_mode"] || "{}"); } catch {}
    try { billingExpr = JSON.parse(opt["billing_setting.billing_expr"] || "{}"); } catch {}
    try { tieredDisplay = JSON.parse(opt.platform_pricing_tiers_v1 || "{}"); } catch {}
    const [activeChannels] = await pool.query("SELECT models FROM channels WHERE status = 1");
    const modelRows = new Map(abis.map((row) => [String(row.model), row]));
    for (const channel of activeChannels) {
      for (const model of String(channel.models || "").split(",").map((item) => item.trim()).filter(Boolean)) {
        const fixedPriced = Object.prototype.hasOwnProperty.call(modelRatio, model)
          && Object.prototype.hasOwnProperty.call(completionRatio, model);
        const tieredPriced = billingMode[model] === "tiered_expr" && typeof billingExpr[model] === "string" && billingExpr[model].trim();
        const priced = fixedPriced || tieredPriced;
        if (!modelRows.has(model) && priced) modelRows.set(model, { model, grp: "default" });
      }
    }
    const availableRows = [...modelRows.values()];
    const usdExchangeRate = Number(opt.USDExchangeRate) || DEFAULT_USD_RATE;
    const pricingBaseCny = 2 * usdExchangeRate;
    if (!availableRows.length) {
      return { models: filterRetiredCustomerChatModelRows(appendPublicMediaPricing([], store)), pricingBaseCny, usdExchangeRate };
    }
    const defaults = defaultModelRatio(availableRows.map((a) => a.model));
    return {
      models: filterRetiredCustomerChatModelRows(appendPublicMediaPricing(availableRows
      .map((row) => {
        const name = String(row.model);
        const meta = MODEL_META[name] || {};
        const isTiered = billingMode[name] === "tiered_expr" && typeof billingExpr[name] === "string" && billingExpr[name].trim();
        const display = tieredDisplay[name];
        // Display tier data is accepted only when it refers to the exact billing
        // expression currently enforced by New API, preventing price drift.
        const pricingTiers = isTiered && display && display.expr === billingExpr[name] && Array.isArray(display.tiers)
          ? display.tiers
            .filter((tier) => tier && Number.isFinite(Number(tier.input_cny)) && Number.isFinite(Number(tier.output_cny)))
            .map((tier) => ({
              label: String(tier.label || "Tier"),
              input_cny: Number(tier.input_cny),
              output_cny: Number(tier.output_cny),
            }))
          : [];
        return {
          model_name: name,
          enable_groups: String(row.grp || "").split(",").filter(Boolean),
          model_ratio: Number(modelRatio[name] ?? defaults[name] ?? 0),
          completion_ratio: Number(completionRatio[name] ?? 1),
          context: meta.ctx || "",
          type: meta.type || "对话",
          features: Array.isArray(meta.feat) ? meta.feat : [],
          desc: meta.desc || "",
          date: MODEL_DATE[name] || "",
          pricing_mode: isTiered ? "tiered" : "fixed",
          pricing_tiers: pricingTiers,
        };
      })
      .sort((a, b) => String(a.model_name).localeCompare(String(b.model_name))), store)),
      pricingBaseCny,
      usdExchangeRate,
    };
  } catch (e) {
    console.error("[pricing] getPublicModelPricing failed:", e && e.message);
    return null;
  }
}

async function upsertOption(key, value) {
  const pool = await db();
  if (!pool) throw new Error("Gateway database is unavailable");
  await pool.execute("INSERT INTO options (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)", [
    key,
    value,
  ]);
}

async function getGatewayAuth(user) {
  const pool = await db();
  if (!pool) return null;
  const gatewayUserId = await ensureGatewayUser(user);
  const [rows] = await pool.execute("SELECT id, access_token, quota FROM users WHERE id = ? LIMIT 1", [gatewayUserId]);
  if (!rows.length) return null;
  return { userId: rows[0].id, accessToken: rows[0].access_token, quota: Number(rows[0].quota || 0) };
}

async function createGatewayToken(user, keyName, modelLimits = []) {
  const auth = await getGatewayAuth(user);
  if (!auth) {
    const fallbackKey = makeApiKey();
    return { rawKey: fallbackKey, gatewayTokenId: null };
  }

  const baseUrl = "http://new-api:3000";
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${auth.accessToken}`,
    "new-api-user": String(auth.userId),
  };
  const payload = {
    name: keyName,
    remain_quota: auth.quota,
    expired_time: -1,
    unlimited_quota: false,
    model_limits_enabled: modelLimits.length > 0,
    model_limits: modelLimits.join(","),
    allow_ips: "",
    group: "default",
  };

  const createResponse = await fetch(`${baseUrl}/api/token/`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const createBody = await createResponse.json().catch(() => ({}));
  if (!createResponse.ok || createBody.success === false) {
    throw new Error(createBody.message || "Failed to create gateway token");
  }

  const listResponse = await fetch(`${baseUrl}/api/token/?p=1&size=10`, { headers });
  const listBody = await listResponse.json().catch(() => ({}));
  if (!listResponse.ok || listBody.success === false) {
    throw new Error(listBody.message || "Failed to list gateway tokens");
  }
  const items = Array.isArray(listBody.data?.items) ? listBody.data.items : Array.isArray(listBody.data) ? listBody.data : [];
  const token = items.find((item) => item.name === keyName) || items[0];
  if (!token?.id) throw new Error("Gateway token id not found");

  const keyResponse = await fetch(`${baseUrl}/api/token/${token.id}/key`, {
    method: "POST",
    headers,
  });
  const keyBody = await keyResponse.json().catch(() => ({}));
  const rawKey = keyBody.data?.key;
  if (!keyResponse.ok || keyBody.success === false || !rawKey) {
    throw new Error(keyBody.message || "Failed to fetch gateway token key");
  }

  return { rawKey, gatewayTokenId: token.id };
}

async function getGatewayTokenKey(user, gatewayTokenId) {
  const auth = await getGatewayAuth(user);
  if (!auth || !gatewayTokenId) return null;
  const response = await fetch(`http://new-api:3000/api/token/${gatewayTokenId}/key`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      "new-api-user": String(auth.userId),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false || !body.data?.key) {
    throw new Error(body.message || "Failed to fetch gateway token key");
  }
  return body.data.key;
}

function getDirectChatUpstream() {
  if (!QNAIGC_CHAT_BASE_URL || !QNAIGC_CHAT_API_KEY) return null;
  return {
    url: `${QNAIGC_CHAT_BASE_URL}/v1/chat/completions`,
    searchUrl: `${QNAIGC_CHAT_BASE_URL}/v1/search/web`,
    apiKey: QNAIGC_CHAT_API_KEY,
  };
}

function getQiniuMediaUpstream() {
  if (!QNAIGC_MEDIA_BASE_URL || !QNAIGC_MEDIA_API_KEY) return null;
  const baseUrl = QNAIGC_MEDIA_BASE_URL.endsWith("/v1")
    ? QNAIGC_MEDIA_BASE_URL
    : `${QNAIGC_MEDIA_BASE_URL}/v1`;
  return { baseUrl, apiKey: QNAIGC_MEDIA_API_KEY };
}

// ===== Totas Seedance 媒体上游 =====
function getTotasMediaUpstream() {
  return TOTAS_MEDIA_API_KEY ? { baseUrl: TOTAS_MEDIA_BASE_URL, apiKey: TOTAS_MEDIA_API_KEY } : null;
}

async function totasMediaRequest(upstream, pathname, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${upstream.baseUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${upstream.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(QNAIGC_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    error.providerOutcome = "unknown";
    throw error;
  }
  let parsed = true;
  const payload = await response.json().catch(() => {
    parsed = false;
    return {};
  });
  if (!response.ok) {
    const message = payload.error?.message || payload.message || `Totas media request failed (${response.status})`;
    const error = new Error(String(message));
    error.status = response.status;
    error.providerOutcome = qiniuHttpFailureOutcome(response.status);
    throw classifyTotasCreateFailure(error);
  }
  if (!parsed) {
    const error = new Error("Totas media returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  return payload;
}

// Totas 文档已确认的 doubao-seedance-2.0 创建参数；不添加未确认的图生视频字段。
// 网页端仍沿用固定默认值；Ark 兼容 API 通过 arkParams 传入已白名单校验的 content/参数。
async function totasCreateVideoTask(upstream, { model, prompt, arkParams = null }) {
  const body = arkParams
    ? { model: model.upstreamModel, ...arkParams }
    : {
        model: model.upstreamModel,
        content: [{ type: "text", text: prompt }],
        resolution: "720p",
        ratio: "16:9",
        duration: 5,
        generate_audio: true,
      };
  return totasMediaRequest(upstream, "/contents/generations/tasks", { method: "POST", body });
}

function contentGenerationTaskStatusToPlatform(status) {
  const raw = String(status || "").toLowerCase();
  if (raw === "succeeded" || raw === "succeed" || raw === "completed") return "succeed";
  if (raw === "failed" || raw === "expired" || raw === "cancelled") return "failed";
  if (raw === "running" || raw === "queued" || raw === "pending" || raw === "in_progress") return raw === "queued" ? "queued" : "processing";
  return "processing";
}

async function pollTotasMediaTask(store, task) {
  const upstream = getTotasMediaUpstream();
  if (!upstream) throw new Error("视频通道尚未配置");
  const payload = await totasMediaRequest(upstream, `/contents/generations/tasks/${encodeURIComponent(task.providerId)}`);
  const status = contentGenerationTaskStatusToPlatform(payload.status);
  const videoUrl = payload.content?.video_url || "";
  const data = videoUrl ? [{ url: videoUrl }] : [];
  const finished = ["succeed", "failed"].includes(status);
  task.status = status;
  task.updatedAt = now();
  task.upstream = pickTotasTaskMeta(payload);
  if (data.length) task.result = data;
  if (payload.error?.message || status === "failed") {
    if (String(payload.status || "").toLowerCase() === "expired" || status === "expired") {
      task.error = "视频生成任务已过期；已退回冻结金额";
    } else {
      const raw = payload.error?.message || "媒体任务失败";
      task.error = arkFriendlyUpstreamMessage(raw, 400);
    }
  }
  if (finished) task.finishedAt = task.finishedAt || now();
  if (finished) await settleMediaBilling(store, task);
  await saveStore(store);
  return mediaTaskPublic(task, { status, data: task.result || data, url: data[0]?.url || task.result?.[0]?.url, error: task.error });
}

// ===== Official Seedance media channel (Ark-compatible /contents/generations/tasks) =====
function getModellandMediaUpstream() {
  return MODELLAND_MEDIA_API_KEY ? { baseUrl: MODELLAND_MEDIA_BASE_URL, apiKey: MODELLAND_MEDIA_API_KEY } : null;
}

function getSeedanceMediaUpstream(provider) {
  return provider === "official" ? getModellandMediaUpstream() : getTotasMediaUpstream();
}

function isOfficialMediaTask(task = {}) {
  return String(task.provider || "") === "official";
}

async function officialMediaRequest(upstream, pathname, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${upstream.baseUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${upstream.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(QNAIGC_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    error.providerOutcome = "unknown";
    throw error;
  }
  let parsed = true;
  const payload = await response.json().catch(() => {
    parsed = false;
    return {};
  });
  if (!response.ok) {
    const message = payload.error?.message || payload.message || `Official media request failed (${response.status})`;
    const error = new Error(String(message));
    error.status = response.status;
    error.providerOutcome = qiniuHttpFailureOutcome(response.status);
    throw classifyTotasCreateFailure(error);
  }
  if (!parsed) {
    if (response.ok && method === "DELETE") return {};
    const error = new Error("Official media returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  return payload;
}

async function officialCreateVideoTask(upstream, { model, prompt, arkParams = null }) {
  const body = arkParams
    ? officialArkCreateBody(model, arkParams)
    : {
        model: model.upstreamModel,
        content: [{ type: "text", text: prompt }],
        resolution: "720p",
        ratio: "adaptive",
        duration: 5,
        generate_audio: true,
      };
  return officialMediaRequest(upstream, "/contents/generations/tasks", { method: "POST", body });
}

async function pollOfficialMediaTask(store, task) {
  const upstream = getModellandMediaUpstream();
  if (!upstream) throw new Error("视频通道尚未配置");
  const payload = await officialMediaRequest(upstream, `/contents/generations/tasks/${encodeURIComponent(task.providerId)}`);
  const status = contentGenerationTaskStatusToPlatform(payload.status);
  const videoUrl = payload.content?.video_url || "";
  const data = videoUrl ? [{ url: videoUrl }] : [];
  const finished = ["succeed", "failed"].includes(status);
  task.status = status;
  task.updatedAt = now();
  task.upstream = pickTotasTaskMeta(payload);
  if (data.length) task.result = data;
  if (payload.error?.message || status === "failed") {
    if (String(payload.status || "").toLowerCase() === "expired" || status === "expired") {
      task.error = "视频生成任务已过期；已退回冻结金额";
    } else {
      const raw = payload.error?.message || "媒体任务失败";
      task.error = arkFriendlyUpstreamMessage(raw, 400);
    }
  }
  if (finished) task.finishedAt = task.finishedAt || now();
  if (finished) await settleMediaBilling(store, task);
  await saveStore(store);
  return mediaTaskPublic(task, { status, data: task.result || data, url: data[0]?.url || task.result?.[0]?.url, error: task.error });
}

async function pollSeedanceMediaTask(store, task) {
  if (isOfficialMediaTask(task)) return pollOfficialMediaTask(store, task);
  if (task.provider === "ark") return pollArkMediaTask(store, task);
  return pollTotasMediaTask(store, task);
}

async function createSeedanceVideoTask(upstream, provider, args) {
  return provider === "official"
    ? officialCreateVideoTask(upstream, args)
    : totasCreateVideoTask(upstream, args);
}

function isSeedanceCompatApiTask(task) {
  const provider = String(task?.provider || "");
  return provider === "totas" || provider === "official" || provider === "ark";
}

// ===== 旧版火山方舟任务兼容 =====
function getArkMediaUpstream() {
  return ARK_MEDIA_API_KEY ? { baseUrl: ARK_MEDIA_BASE_URL, apiKey: ARK_MEDIA_API_KEY } : null;
}

// 前端视频 size(如 1280x720)→ Ark 的 resolution + ratio
const ARK_VIDEO_SIZE_PARAMS = Object.freeze({
  "1920x1080": { resolution: "1080p", ratio: "16:9" },
  "1080x1920": { resolution: "1080p", ratio: "9:16" },
  "1280x720": { resolution: "720p", ratio: "16:9" },
  "720x1280": { resolution: "720p", ratio: "9:16" },
  "1080x1080": { resolution: "1080p", ratio: "1:1" },
  "720x720": { resolution: "720p", ratio: "1:1" },
});

async function arkMediaRequest(upstream, pathname, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${upstream.baseUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${upstream.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(QNAIGC_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    error.providerOutcome = "unknown";
    throw error;
  }
  let parsed = true;
  const payload = await response.json().catch(() => {
    parsed = false;
    return {};
  });
  if (!response.ok) {
    const message = payload.error?.message || payload.message || `Ark media request failed (${response.status})`;
    const error = new Error(String(message));
    error.status = response.status;
    error.providerOutcome = qiniuHttpFailureOutcome(response.status);
    throw error;
  }
  if (!parsed) {
    const error = new Error("Ark media returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  return payload;
}

// 创建 Seedance 视频任务:构造 Ark /contents/generations/tasks 格式
async function arkCreateVideoTask(upstream, { model, prompt, seconds, size, referenceImage }) {
  const sizeParams = ARK_VIDEO_SIZE_PARAMS[String(size)] || ARK_VIDEO_SIZE_PARAMS["1280x720"];
  const duration = Math.min(30, Math.max(1, Number(seconds) || 5));
  const content = [{ type: "text", text: prompt }];
  // 参考图:七牛侧是纯 base64,Ark 要求 image_url —— 转 data URL
  if (referenceImage) {
    const isUrl = /^https?:\/\//i.test(String(referenceImage));
    content.push({
      type: "image_url",
      image_url: { url: isUrl ? String(referenceImage) : `data:image/png;base64,${referenceImage}` },
    });
  }
  return arkMediaRequest(upstream, "/contents/generations/tasks", {
    method: "POST",
    body: {
      model: model.upstreamModel,
      content,
      duration,
      resolution: sizeParams.resolution,
      ratio: sizeParams.ratio,
      generate_audio: true,
      watermark: false,
      return_last_frame: false,
    },
  });
}

async function pollArkMediaTask(store, task) {
  const upstream = getArkMediaUpstream();
  if (!upstream) throw new Error("火山方舟媒体通道尚未配置");
  const payload = await arkMediaRequest(upstream, `/contents/generations/tasks/${encodeURIComponent(task.providerId)}`);
  const status = contentGenerationTaskStatusToPlatform(payload.status);
  const videoUrl = payload.content?.video_url || "";
  const data = videoUrl ? [{ url: videoUrl }] : [];
  const finished = ["succeed", "failed"].includes(status);
  task.status = status;
  task.updatedAt = now();
  if (data.length) task.result = data;
  if (payload.error?.message || status === "failed") {
    if (String(payload.status || "").toLowerCase() === "expired" || status === "expired") {
      task.error = "视频生成任务已过期；已退回冻结金额";
    } else {
      const raw = payload.error?.message || "媒体任务失败";
      task.error = arkFriendlyUpstreamMessage(raw, 400);
    }
  }
  if (finished) task.finishedAt = task.finishedAt || now();
  if (finished) await settleMediaBilling(store, task);
  await saveStore(store);
  return mediaTaskPublic(task, { status, data: task.result || data, url: data[0]?.url || task.result?.[0]?.url, error: task.error });
}

function firstEnabledMediaModel(store, kind) {
  return mediaCatalogModels(store).find((candidate) => (
    (!kind || candidate.kind === kind)
    && candidate.enabled !== false
    && !isRetiredQiniuKlingMedia(candidate)
  )) || null;
}

function mediaModel(store, model, kind) {
  const requested = String(model || "").trim();
  const item = mediaCatalogModels(store).find((candidate) => candidate.id === requested);
  if (item && (!kind || item.kind === kind) && !isRetiredQiniuKlingMedia(item)) return item;
  if (!requested || isRetiredQiniuKlingMedia({ id: requested, provider: item?.provider })) {
    return firstEnabledMediaModel(store, kind);
  }
  return null;
}

function stripDataUrl(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^data:(image\/(?:png|jpe?g|webp));base64,([a-z0-9+/=\s]+)$/i);
  return match ? match[2].replace(/\s+/g, "") : raw;
}

function validateMediaReference(value, { allowBase64 = true } = {}) {
  if (value === undefined || value === null || value === "") return null;
  const raw = String(value).trim();
  if (raw.length > Math.ceil(MEDIA_MAX_REFERENCE_BYTES * 1.4)) throw new Error("参考图不能超过 10MB");
  if (/^https?:\/\//i.test(raw)) return raw;
  if (!allowBase64) throw new Error("图片参考图必须是可公开访问的 URL");
  const base64 = stripDataUrl(raw);
  if (!/^[a-z0-9+/]+={0,2}$/i.test(base64) || base64.length < 32) throw new Error("参考图格式无效");
  if (Buffer.from(base64, "base64").length > MEDIA_MAX_REFERENCE_BYTES) throw new Error("参考图不能超过 10MB");
  return base64;
}

function safeBillingError(error, fallback = "Provider billing outcome requires review") {
  const status = Number(error?.status);
  const code = /^[A-Z0-9_.:-]{2,80}$/i.test(String(error?.code || ""))
    ? String(error.code)
    : "";
  const outcome = ["rejected", "unknown"].includes(String(error?.providerOutcome || ""))
    ? String(error.providerOutcome)
    : "unknown";
  return [
    fallback,
    Number.isInteger(status) ? `HTTP ${status}` : "",
    code,
    outcome,
  ].filter(Boolean).join(" · ").slice(0, 300);
}

const QINIU_EXPLICIT_REJECTION_CODES = new Set([
  "badrequest",
  "forbidden",
  "invalidauthentication",
  "invalidargument",
  "invalidparameter",
  "notfound",
  "ratelimitexceeded",
  "toomanyrequests",
  "unauthorized",
]);
const QINIU_EXPLICIT_REJECTION_HTTP_STATUSES = new Set([
  400, 401, 402, 403, 404, 405, 409, 413, 415, 422, 429,
]);

function qiniuHttpFailureOutcome(status) {
  return QINIU_EXPLICIT_REJECTION_HTTP_STATUSES.has(Number(status))
    ? "rejected"
    : "unknown";
}

function qiniuApplicationFailureOutcome(payload) {
  const numericCode = Number(payload?.code);
  if (QINIU_EXPLICIT_REJECTION_HTTP_STATUSES.has(numericCode)) {
    return "rejected";
  }
  const code = String(payload?.code || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return QINIU_EXPLICIT_REJECTION_CODES.has(code) ? "rejected" : "unknown";
}

function qiniuApplicationError(payload, fallback) {
  const providerOutcome = qiniuApplicationFailureOutcome(payload);
  const numericCode = Number(payload?.code);
  const error = new Error(fallback);
  error.status = providerOutcome === "rejected" && Number.isInteger(numericCode)
    ? numericCode
    : providerOutcome === "rejected" ? 400 : 502;
  error.code = /^[A-Z0-9_.:-]{2,80}$/i.test(String(payload?.code || ""))
    ? String(payload.code)
    : "";
  error.providerOutcome = providerOutcome;
  return error;
}

async function qiniuMediaRequest(upstream, pathname, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${upstream.baseUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${upstream.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(QNAIGC_TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    error.providerOutcome = "unknown";
    throw error;
  }
  let parsed = true;
  const payload = await response.json().catch(() => {
    parsed = false;
    return {};
  });
  if (!response.ok) {
    const error = new Error(`Qiniu media request failed (${response.status})`);
    error.status = response.status;
    error.providerOutcome = qiniuHttpFailureOutcome(response.status);
    throw error;
  }
  if (!parsed) {
    const error = new Error("Qiniu media returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  if (payload?.success === false) {
    throw qiniuApplicationError(payload, "Qiniu media rejected the request");
  }
  return payload;
}

function customerFacingMediaErrorMessage(raw, opts = {}) {
  let msg = String(raw || "").trim();
  msg = msg.replace(/\s*Request\s*id\s*:\s*\S+/gi, "").trim();
  // Map known copyright / content-policy English (and codes) to plain Chinese.
  // ARK_UPSTREAM_ERROR_MAP is defined later in this module; call-time only.
  if (msg && typeof ARK_UPSTREAM_ERROR_MAP !== "undefined") {
    for (const [re, mapped] of ARK_UPSTREAM_ERROR_MAP) {
      if (re.test(msg)) {
        msg = mapped;
        break;
      }
    }
  }
  msg = msg
    .replace(/不被上游模型接受/g, "不被模型接受")
    .replace(/未获得上游任务\s*ID/gi, "未获受理")
    .replace(/上游任务\s*ID/gi, "任务编号")
    .replace(/上游/g, "");
  msg = msg.replace(/\s{2,}/g, " ").trim();
  const frozenCny = Number(opts?.frozenCny);
  const hasFrozen = Number.isFinite(frozenCny) && frozenCny > 0;
  const refundBit = hasFrozen
    ? `已退回冻结余额 ¥${frozenCny.toFixed(4)}`
    : "已退回冻结金额";
  if (!msg) return `任务失败，${refundBit}`;
  if (!/退回冻结|已退款|全额退/.test(msg)) {
    msg = `${msg.replace(/[。；;\s]+$/u, "")}；${refundBit}`;
  } else if (hasFrozen && !/¥\s*[\d.]+/.test(msg)) {
    msg = `${msg.replace(/已退回冻结金额/g, refundBit).replace(/已退回冻结余额(?!\s*¥)/g, refundBit)}`;
  }
  return msg;
}

function mediaFailureUsageRows(store, userId) {
  const existing = new Set(
    (store.usage || [])
      .filter((item) => item && item.userId === userId && item.mediaTaskId)
      .map((item) => item.mediaTaskId),
  );
  const email = store.users.find((item) => item.id === userId)?.email || "";
  const rows = [];
  for (const task of store.mediaTasks || []) {
    if (!task || task.userId !== userId || existing.has(task.id)) continue;
    const status = String(task.status || "").toLowerCase();
    const billingStatus = String(task.billing?.status || "");
    const terminalFail = ["failed", "cancelled", "expired"].includes(status);
    const refunded = billingStatus === "refunded";
    if (!terminalFail && !refunded) continue;
    const errRaw = task.error && typeof task.error === "object"
      ? (task.error.message || task.error.code || "")
      : task.error;
    const source = task.usagePricing || task.provider === "totas" || task.provider === "official" || String(task.model || "").includes("seedance")
      ? (task.provider === "official" ? "seedance-media" : "totas-media")
      : "qiniu-media";
    const frozenCredits = Math.max(
      0,
      Number(
        task.billing?.reservedCost != null
          ? task.billing.reservedCost
          : (task.billing?.cost || 0),
      ),
    );
    const frozenCny = task.usagePricing || source === "totas-media"
      ? creditsToCny(frozenCredits)
      : null;
    rows.push({
      id: `usage_fail_${task.id}`,
      userId: task.userId,
      userEmail: email,
      model: task.arkModel || task.model,
      promptTokens: 0,
      completionTokens: 0,
      cost: 0,
      source,
      mediaKind: task.kind,
      mediaTaskId: task.id,
      units: 0,
      unit: task.billing?.unit || "token",
      rate: 0,
      createdAt: task.finishedAt || task.updatedAt || task.createdAt,
      status: "failed",
      billingStatus: billingStatus || (terminalFail ? "refunded" : ""),
      errorMessage: customerFacingMediaErrorMessage(errRaw, { frozenCny }),
    });
  }
  return rows;
}

function mediaTaskPublic(task, payload = {}) {
  const status = payload.status || task.status;
  let error = payload.error ?? task.error ?? null;
  if (error && task.usagePricing) {
    error = arkTaskErrorMessage({ error });
  }
  let billing = null;
  if (task.billing) {
    if (task.usagePricing) {
      const b = task.billing;
      const frozen = b.status === "reserved" || b.status === "reserve_pending" || b.status === "review_pending";
      billing = {
        status: b.status,
        currency: "CNY",
        cost_cny: frozen || b.status === "refunded" ? 0 : creditsToCny(b.finalCost ?? b.cost),
        frozen_cny: frozen && b.reservedCost !== undefined ? creditsToCny(b.reservedCost) : (frozen ? creditsToCny(b.cost) : 0),
      };
      if (b.actualCostCny !== undefined) billing.actual_cost_cny = Number(b.actualCostCny);
      if (b.priceCnyPerMTokens !== undefined) billing.price_cny_per_million_tokens = b.priceCnyPerMTokens;
      if (b.actualTokens !== undefined) billing.actual_tokens = Number(b.actualTokens);
    } else {
      billing = {
        status: task.billing.status,
        currency: task.billing.currency || "Token",
        units: Number(task.billing.units || 0),
        unit: task.billing.unit || "task",
        rate: Number(task.billing.rate || 0),
        cost: Number(task.billing.cost || 0),
      };
    }
  }
  return {
    taskId: task.id,
    requestId: task.clientRequestId || null,
    kind: task.kind,
    model: task.arkModel || task.model,
    status,
    data: payload.data ?? task.result ?? [],
    url: payload.url ?? task.result?.[0]?.url ?? null,
    error,
    billing,
    arkRequest: task.arkRequest || null,
  };
}

// ===== 本地参考媒体（图片 / 视频 / 音频）安全临时托管与任务历史辅助 =====
const MEDIA_UPLOADS_DIR = join(DATA_DIR, "media-uploads");
const MEDIA_UPLOAD_TTL_MS = 48 * 3600 * 1000;
const mediaUploadRateLimiter = createWindowRateLimiter({ limit: 80, windowMs: 10 * 60_000 });
const MEDIA_UPLOAD_MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
});
let lastMediaUploadPruneAt = 0;

async function pruneExpiredMediaUploads() {
  const nowMs = Date.now();
  if (nowMs - lastMediaUploadPruneAt < 15 * 60_000) return;
  lastMediaUploadPruneAt = nowMs;
  try {
    if (!existsSync(MEDIA_UPLOADS_DIR)) return;
    const names = await readdir(MEDIA_UPLOADS_DIR);
    for (const name of names) {
      const full = join(MEDIA_UPLOADS_DIR, name);
      try {
        const st = await stat(full);
        const ttl = name.startsWith(".tmp-") ? 30 * 60_000 : MEDIA_UPLOAD_TTL_MS;
        if (nowMs - st.mtimeMs > ttl) await unlink(full);
      } catch { /* ignore concurrent unlink */ }
    }
  } catch { /* ignore */ }
}

function detectUploadedMediaType(headBuf, kindHint = "", origName = "") {
  const b = Buffer.isBuffer(headBuf) ? headBuf : Buffer.alloc(0);
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return { kind: "image", ext: ".png", mime: "image/png", maxBytes: 25 * 1024 * 1024 };
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { kind: "image", ext: ".jpg", mime: "image/jpeg", maxBytes: 25 * 1024 * 1024 };
  }
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") {
    return { kind: "image", ext: ".webp", mime: "image/webp", maxBytes: 25 * 1024 * 1024 };
  }
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WAVE") {
    return { kind: "audio", ext: ".wav", mime: "audio/wav", maxBytes: 15 * 1024 * 1024 };
  }
  if ((b.length >= 3 && b.subarray(0, 3).toString("ascii") === "ID3")
    || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
    return { kind: "audio", ext: ".mp3", mime: "audio/mpeg", maxBytes: 15 * 1024 * 1024 };
  }
  if (b.length >= 12) {
    const box = b.subarray(4, 8).toString("ascii");
    if (["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(box)) {
      const brand = box === "ftyp" ? b.subarray(8, 12).toString("ascii") : "";
      const lowerName = String(origName || "").toLowerCase();
      const isMov = brand === "qt  " || lowerName.endsWith(".mov");
      return {
        kind: "video",
        ext: isMov ? ".mov" : ".mp4",
        mime: isMov ? "video/quicktime" : "video/mp4",
        maxBytes: 200 * 1024 * 1024,
      };
    }
  }
  return null;
}

function resolvePublicUploadBaseUrl(store) {
  const configured = String(store?.meta?.publicBaseUrl || process.env.PUBLIC_BASE_URL || "https://www.ybyun.com.cn").trim().replace(/\/+$/, "");
  if (/^https:\/\/[^\s/]+$/i.test(configured)) return configured;
  return "https://www.ybyun.com.cn";
}

async function handleCustomerMediaUpload(req, res, store, user) {
  const rl = mediaUploadRateLimiter.consume(`${user.id}:media-upload`);
  if (!rl.allowed) return bad(res, "上传过于频繁，请稍后再试", 429);
  void pruneExpiredMediaUploads();

  const urlObj = new URL(req.url || "/", "http://localhost");
  const expectedKind = String(urlObj.searchParams.get("kind") || "").trim().toLowerCase();
  const origName = String(urlObj.searchParams.get("name") || "").trim().slice(0, 160);
  const hardMaxBytes = expectedKind === "image"
    ? 25 * 1024 * 1024
    : expectedKind === "audio"
      ? 15 * 1024 * 1024
      : 200 * 1024 * 1024;

  const declared = Number(req.headers["content-length"] || 0);
  if (declared > hardMaxBytes) {
    return bad(res, `文件大小超出上限（最大 ${Math.round(hardMaxBytes / 1024 / 1024)}MB）`, 413);
  }

  await mkdir(MEDIA_UPLOADS_DIR, { recursive: true });
  const tempToken = randomBytes(20).toString("hex");
  const tempPath = join(MEDIA_UPLOADS_DIR, `.tmp-${tempToken}`);
  const out = createWriteStream(tempPath, { flags: "wx", mode: 0o600 });

  let totalBytes = 0;
  let headBuf = Buffer.alloc(0);
  try {
    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > hardMaxBytes) {
        out.destroy();
        const err = new Error(`文件大小超出上限（最大 ${Math.round(hardMaxBytes / 1024 / 1024)}MB）`);
        err.status = 413;
        throw err;
      }
      if (headBuf.length < 32) {
        headBuf = Buffer.concat([headBuf, chunk.subarray(0, 32 - headBuf.length)]);
      }
      if (!out.write(chunk)) {
        await new Promise((resolveDrain, rejectDrain) => {
          out.once("drain", resolveDrain);
          out.once("error", rejectDrain);
        });
      }
    }
    await new Promise((resolveFinish, rejectFinish) => {
      out.end(() => resolveFinish());
      out.once("error", rejectFinish);
    });

    if (totalBytes < 16) {
      const err = new Error("上传的文件为空或已损坏");
      err.status = 400;
      throw err;
    }
    const detected = detectUploadedMediaType(headBuf, expectedKind, origName);
    if (!detected) {
      const err = new Error("不支持的文件格式（图片仅支持 PNG/JPG/WebP，视频仅支持 MP4/MOV，音频仅支持 WAV/MP3）");
      err.status = 400;
      throw err;
    }
    if (expectedKind && ["image", "video", "audio"].includes(expectedKind) && detected.kind !== expectedKind) {
      const labels = { image: "图片（PNG/JPG/WebP）", video: "视频（MP4/MOV）", audio: "音频（WAV/MP3）" };
      const err = new Error(`请上传有效的${labels[expectedKind]}`);
      err.status = 400;
      throw err;
    }
    if (totalBytes > detected.maxBytes) {
      const err = new Error(`文件大小超出上限（最大 ${Math.round(detected.maxBytes / 1024 / 1024)}MB）`);
      err.status = 413;
      throw err;
    }

    const finalName = `${tempToken}${detected.ext}`;
    const finalPath = join(MEDIA_UPLOADS_DIR, finalName);
    await rename(tempPath, finalPath);
    const publicUrl = `${resolvePublicUploadBaseUrl(store)}/api/public/media-uploads/${finalName}`;
    return send(res, 200, {
      ok: true,
      url: publicUrl,
      kind: detected.kind,
      mime: detected.mime,
      size: totalBytes,
      fileName: origName || finalName,
      expiresInSeconds: Math.floor(MEDIA_UPLOAD_TTL_MS / 1000),
    }, { "cache-control": "no-store" });
  } catch (error) {
    try { out.destroy(); } catch {}
    try { if (existsSync(tempPath)) await unlink(tempPath); } catch {}
    return bad(res, error.message || "文件上传失败", Number(error.status) || 500);
  }
}

async function servePublicMediaUpload(req, res, rawName) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, HEAD, OPTIONS",
      "access-control-allow-headers": "range",
      "access-control-max-age": "86400",
      "cross-origin-resource-policy": "cross-origin",
    });
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return send(res, 405, "Method Not Allowed");
  }
  const name = String(rawName || "").trim();
  if (!/^[a-f0-9]{40}\.(png|jpg|webp|mp4|mov|wav|mp3)$/.test(name)) {
    return send(res, 404, "Not found");
  }
  const ext = extname(name).toLowerCase();
  const contentType = MEDIA_UPLOAD_MIME_BY_EXT[ext] || "application/octet-stream";
  const filePath = resolve(MEDIA_UPLOADS_DIR, name);
  if (!filePath.startsWith(`${resolve(MEDIA_UPLOADS_DIR)}${sep}`)) {
    return send(res, 404, "Not found");
  }
  let st;
  try {
    st = await stat(filePath);
    if (!st.isFile()) return send(res, 404, "Not found");
  } catch {
    return send(res, 404, "Not found");
  }
  const total = st.size;
  const baseHeaders = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=86400, immutable",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
  };
  const rangeHeader = String(req.headers.range || "").trim();
  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!m) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${total}` });
      return res.end();
    }
    let start = m[1] === "" ? 0 : Number(m[1]);
    let end = m[2] === "" ? total - 1 : Number(m[2]);
    if (m[1] === "" && m[2] !== "") {
      const suffix = Number(m[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= total) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${total}` });
      return res.end();
    }
    end = Math.min(end, total - 1);
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      "content-range": `bytes ${start}-${end}/${total}`,
      "content-length": String(chunkSize),
    });
    if (req.method === "HEAD") return res.end();
    const stream = createReadStream(filePath, { start, end });
    stream.on("error", () => { if (!res.writableEnded) res.end(); });
    return stream.pipe(res);
  }
  res.writeHead(200, {
    ...baseHeaders,
    "content-length": String(total),
  });
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(filePath);
  stream.on("error", () => { if (!res.writableEnded) res.end(); });
  return stream.pipe(res);
}

function sanitizeConsoleInputSnapshot(body = {}, isDraftFinal = false) {
  const mode = String(body.ui_mode || "").trim().slice(0, 32) || (isDraftFinal ? "draft_final" : "omni");
  const prompt = isDraftFinal ? "" : String(body.prompt || "").trim().slice(0, 5000);
  const draftTaskId = isDraftFinal ? String(body.draft_task_id || body.draftTaskId || "").trim().slice(0, 120) : "";
  const rawAssets = Array.isArray(body.ui_assets) ? body.ui_assets.slice(0, 52) : [];
  const assets = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue;
    const kind = ["image", "video", "audio"].includes(String(item.kind || "")) ? String(item.kind) : "";
    if (!kind) continue;
    const rawUrl = String(item.url || "").trim();
    const safeUrl = (/^(https:\/\/|asset:\/\/)/i.test(rawUrl) && rawUrl.length <= 2048) ? rawUrl : "";
    assets.push({
      kind,
      role: String(item.role || "").slice(0, 32),
      alias: String(item.alias || "").trim().slice(0, 40),
      fileName: String(item.fileName || "").trim().slice(0, 120),
      url: safeUrl,
    });
  }
  return { mode, prompt, draftTaskId, assets };
}

function customerVideoTaskItem(task) {
  const pub = mediaTaskPublic(task, { data: task.result, url: task.result?.[0]?.url, error: task.error });
  const normalizedStatus = isSeedanceCompatApiTask(task) ? arkStatus(task) : String(task.status || "").toLowerCase();
  const isOfficial = task.provider === "official";
  const isDraft = Boolean(task.arkRequest?.draft || task.upstream?.draft);
  const running = normalizedStatus === "running" || ["provider_calling", "provider_returned", "reserve_pending"].includes(String(task.status || ""));
  const canCancel = isOfficial && normalizedStatus === "queued";
  const canDelete = !running && !canCancel && !(
    !isOfficial && ["queued", "submitted", "processing"].includes(String(task.status || "").toLowerCase())
  );
  return {
    taskId: pub.taskId,
    requestId: pub.requestId,
    kind: pub.kind,
    model: pub.model,
    status: pub.status,
    normalizedStatus,
    data: pub.data,
    url: pub.url,
    lastFrameUrl: task.upstream?.last_frame_url || null,
    error: pub.error,
    billing: pub.billing,
    arkRequest: pub.arkRequest || null,
    consoleInput: task.consoleInput || null,
    createdAt: task.createdAt || null,
    updatedAt: task.updatedAt || null,
    finishedAt: task.finishedAt || null,
    isDraft,
    canUpgradeDraft: isOfficial && isDraft && normalizedStatus === "succeeded" && /seedance-2-5/.test(String(task.arkModel || task.model || "")),
    canCancel,
    canDelete,
  };
}

async function reserveMediaCharge(store, user, task, quote, {
  operationId = task?.id,
} = {}) {
  if (!quote?.configured || Number(quote.cost || 0) <= 0) {
    const error = new Error("媒体计费价格尚未配置，请联系管理员");
    error.status = 503;
    throw error;
  }
  const cost = Math.max(0, Math.ceil(Number(quote.cost || 0)));
  if (Number(user.balance || 0) < cost) {
    const error = new Error("余额不足，请先充值");
    error.status = 402;
    throw error;
  }
  task.billing ||= {
    status: "reserve_pending",
    currency: "Token",
    units: Number(quote.units || 0),
    unit: quote.unit || "task",
    rate: Number(quote.rate || 0),
    cost,
    debitOperationId: `media:${operationId}:reserve`,
    createdAt: now(),
  };
  const debitOperationId = task.billing.debitOperationId || `media:${operationId}:reserve`;
  try {
    await syncGatewayQuota(user, -cost, {
      kind: "media_debit",
      operationId: task.billing.debitOperationId || `media:${task.id}:reserve`,
    });
  } catch (error) {
    throw error;
  }
  task.billing.status = "reserved";
  task.billing.debitOperationId = debitOperationId;
  task.billing.reservedAt ||= now();
  task.billing.updatedAt = now();
}

async function refundMediaCharge(store, task) {
  if (!task?.billing || !["reserve_pending", "reserved", "review_pending", "refund_pending"].includes(task.billing.status)) return true;
  const user = store.users.find((item) => item.id === task.userId);
  if (!user) return false;
  const cost = Math.max(0, Number(task.billing.cost || 0));
  const debitOperationId = task.billing.debitOperationId || `media:${task.id}:reserve`;
  const refundOperationId = task.billing.refundOperationId || `media:${task.id}:refund`;
  task.billing.status = "refund_pending";
  task.billing.refundOperationId = refundOperationId;
  task.billing.updatedAt = now();
  try {
    await saveStore(store);
  } catch (error) {
    task.billing.refundError = safeBillingError(error, "Media refund intent persistence failed");
    return false;
  }
  try {
    await syncGatewayQuota(user, cost, {
      refund: true,
      kind: "media_refund",
      operationId: task.billing.refundOperationId || `media:${task.id}:refund`,
      relatedOperationId: task.billing.debitOperationId || `media:${task.id}:reserve`,
      allowInactive: true,
    });
  } catch (error) {
    if (error?.code === "RELATED_QUOTA_OPERATION_NOT_FOUND") {
      task.billing.status = "refunded";
      task.billing.refundOperationId = refundOperationId;
      task.billing.refundedAt = now();
      task.billing.refundReason = "No applied media debit was found";
      return true;
    }
    task.billing.refundError = safeBillingError(error, "Media refund retry failed");
    task.billing.updatedAt = now();
    return false;
  }
  task.billing.status = "refunded";
  task.billing.refundOperationId = refundOperationId;
  task.billing.refundedAt = now();
  return true;
}

function markMediaBillingReview(task, error) {
  if (!task?.billing || ["settled", "refunded"].includes(task.billing.status)) return;
  task.billing.status = "review_pending";
  task.billing.reviewReason = safeBillingError(error, "Qiniu media outcome is unknown");
  task.billing.providerOutcome = error?.providerOutcome || "unknown";
  task.billing.updatedAt = now();
  task.status = "review_pending";
  task.error = task.billing.reviewReason;
  task.updatedAt = now();
}

async function settleMediaBilling(store, task) {
  if (!task?.billing || !["reserved", "review_pending"].includes(task.billing.status)) return;
  const status = String(task.status || "").toLowerCase();
  if (["succeed", "succeeded", "completed"].includes(status)) {
    if (task.usagePricing && !(await settleUsagePricedMedia(store, task))) return;
    task.billing.status = "settled";
    task.billing.settledAt = task.finishedAt || now();
    if (!store.usage.some((item) => item.mediaTaskId === task.id)) {
      store.usage.unshift({
        id: id("usage"),
        userId: task.userId,
        userEmail: store.users.find((item) => item.id === task.userId)?.email || "",
        model: task.model,
        promptTokens: 0,
        completionTokens: Number(task.billing.actualTokens || 0),
        cost: Number(task.billing.cost || 0),
        source: task.usagePricing ? (task.provider === "official" ? "seedance-media" : "totas-media") : "qiniu-media",
        mediaKind: task.kind,
        mediaTaskId: task.id,
        units: Number(task.billing.units || 0),
        unit: task.billing.unit || "task",
        rate: Number(task.billing.rate || 0),
        createdAt: task.finishedAt || now(),
      });
    }
    audit(store, "usage", `${task.model} 媒体任务结算 ${task.billing.cost} Token`);
  } else if (["failed", "cancelled"].includes(status)) {
    await refundMediaCharge(store, task);
  }
}

async function processMediaBillingRecovery(store) {
  let changed = false;
  for (const task of store.mediaTasks || []) {
    if (!task?.billing || !tryClaimMediaTask(activeMediaSubmissions, task.id)) continue;
    try {
      const billingStatus = String(task.billing.status || "");
      const taskStatus = String(task.status || "").toLowerCase();
      if (billingStatus === "refund_pending") {
        await refundMediaCharge(store, task);
        changed = true;
        continue;
      }
      if (["reserve_pending", "reserved"].includes(taskStatus)) {
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error ||= "Media submission stopped before the provider request";
        task.updatedAt = now();
        changed = true;
        continue;
      }
      if (["provider_calling", "submitting"].includes(taskStatus)) {
        const error = new Error("Media provider outcome requires reconciliation");
        error.providerOutcome = "unknown";
        markMediaBillingReview(task, error);
        changed = true;
        continue;
      }
      // 无上游任务 ID 却仍冻结：创建未受理，自动退款（修复历史孤儿冻结）
      if (
        !task.providerId
        && ["review_pending", "reserved", "reserve_pending", "refund_pending"].includes(billingStatus)
      ) {
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error ||= "创建未获得上游任务 ID，已自动退回冻结金额";
        task.finishedAt ||= now();
        task.updatedAt = now();
        changed = true;
      }
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }
  if (changed) {
    store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
    await saveStore(store);
  }
  return changed;
}

function serializeToolBilling(operation) {
  const current = toolBillingQueue.catch(() => {}).then(operation);
  toolBillingQueue = current.catch(() => {});
  return current;
}

function toolBillingError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeToolBillingId(value) {
  const billingId = String(value || "").trim();
  if (!/^[a-zA-Z0-9_.:-]{8,180}$/.test(billingId)) {
    throw toolBillingError("Invalid tool billing id", 400);
  }
  return billingId;
}

async function currentGatewayUsdCnyRate() {
  try {
    const pool = await db();
    if (pool) {
      const [rows] = await pool.execute(
        "SELECT `value` FROM options WHERE `key` = 'USDExchangeRate' LIMIT 1",
      );
      const value = Number(rows?.[0]?.value);
      if (Number.isFinite(value) && value > 0) return value;
    }
  } catch (error) {
    console.error(`[tool-billing] USDExchangeRate fallback: ${error.message}`);
  }
  return QINIU_TOOL_USD_CNY_RATE_FALLBACK;
}

async function qiniuToolQuote(tool, units = 1) {
  const quote = quoteBillableTool({
    tool,
    units,
    usdCnyRate: await currentGatewayUsdCnyRate(),
    quotaPerUsd: QUOTA_PER_USD,
    pricesCny: { web_search: QINIU_SEARCH_PRICE_CNY_PER_REQUEST },
  });
  if (!quote) throw toolBillingError(`Tool is not billable or has no price: ${tool}`, 400);
  return quote;
}

function publicToolCharge(charge) {
  return {
    billingId: charge.billingId,
    tool: charge.tool,
    provider: charge.provider,
    status: charge.status,
    units: Number(charge.units || 0),
    unit: charge.unit || "request",
    rate: Number(charge.rate || 0),
    cost: Number(charge.cost || 0),
    cnyCost: Number(charge.cnyCost || 0),
    usdCnyRate: Number(charge.usdCnyRate || 0),
    createdAt: charge.createdAt,
    settledAt: charge.settledAt || null,
    refundedAt: charge.refundedAt || null,
  };
}

function findToolCharge(store, billingId) {
  store.toolCharges = Array.isArray(store.toolCharges) ? store.toolCharges : [];
  return store.toolCharges.find((item) => item.billingId === billingId) || null;
}

function trimToolChargeMirror(store) {
  const charges = Array.isArray(store.toolCharges) ? store.toolCharges : [];
  charges.sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
  if (charges.length <= 10000) {
    store.toolCharges = charges;
    return;
  }
  const terminal = new Set(["settled", "refunded"]);
  const unresolved = charges.filter((charge) => !terminal.has(charge.status));
  const history = charges
    .filter((charge) => terminal.has(charge.status))
    .slice(0, Math.max(0, 10000 - unresolved.length));
  // Never discard a charge that still requires projection or manual review.
  store.toolCharges = [...unresolved, ...history];
}

function upsertToolChargeMirror(store, charge) {
  store.toolCharges = Array.isArray(store.toolCharges) ? store.toolCharges : [];
  let mirror = findToolCharge(store, charge.billingId);
  if (!mirror) {
    mirror = { id: id("toolcharge") };
    store.toolCharges.unshift(mirror);
  }
  Object.assign(mirror, charge);
  trimToolChargeMirror(store);
  return mirror;
}

function projectToolChargeUsage(store, charge) {
  const mirror = upsertToolChargeMirror(store, charge);
  if (!["settle_pending", "settled"].includes(mirror.status)) {
    return { mirror, changed: false };
  }

  let usage = store.usage.find((item) => item.toolBillingId === mirror.billingId);
  let changed = false;
  if (!usage) {
    const usageId = mirror.usageId || id("usage");
    usage = settledToolUsage(mirror, {
      usageId,
      createdAt: mirror.settledAt || mirror.updatedAt || now(),
    });
    if (usage) {
      store.usage.unshift(usage);
      mirror.usageId = usage.id;
      changed = true;
      audit(store, "usage", `${mirror.userEmail || mirror.userId} 七牛云${mirror.tool}结算 ${mirror.cost} 额度`);
    }
  } else if (mirror.usageId !== usage.id) {
    mirror.usageId = usage.id;
    changed = true;
  }

  const user = store.users.find((item) => item.id === mirror.userId);
  const key = user?.apiKeys?.find((item) => String(item.id) === String(mirror.keyId));
  if (key && mirror.settledAt && key.lastUsedAt !== mirror.settledAt) {
    key.lastUsedAt = mirror.settledAt;
    changed = true;
  }
  return { mirror, changed };
}

async function applyDurableToolBilling(store, user, key, {
  action,
  billingId,
  tool,
  units = 1,
  conversationModel = "",
}) {
  const normalizedBillingId = normalizeToolBillingId(billingId);
  const normalizedTool = String(tool || "").trim();
  if (!normalizedTool) throw toolBillingError("Tool is required", 400);
  if (action === "reserve" && (user.status !== "active" || key.status !== "active")) {
    throw toolBillingError("API key is not active", 403);
  }
  const gatewayUserId = Number(user.gatewayUserId || 0) || await ensureGatewayUser(user);
  const gatewayTokenId = Number(key.gatewayTokenId || 0);
  if (!gatewayUserId || !gatewayTokenId) {
    throw toolBillingError("API key is not linked to New API", 403);
  }
  const pool = await db();
  if (!pool) throw toolBillingError("New API quota database is unavailable", 503);
  const quote = action === "reserve"
    ? { ...(await qiniuToolQuote(normalizedTool, units)), conversationModel: String(conversationModel || "").trim() }
    : undefined;
  const result = await applyGatewayToolBilling(pool, {
    action,
    billingId: normalizedBillingId,
    gatewayUserId,
    gatewayTokenId,
    userId: user.id,
    keyId: key.id,
    userEmail: user.email,
    tool: normalizedTool,
    quote,
    pricingSource: "qiniu-request-log-search-2026-07-31",
    timestampMs: Date.now(),
  });
  if (result.quota !== null && result.quota !== undefined && Number.isFinite(Number(result.quota))) {
    user.balance = Math.max(0, Number(result.quota));
    user.usedCredits = buildPackageQuotaSummary({ ...user, balance: user.balance }).used;
  }
  result.charge = upsertToolChargeMirror(store, result.charge);
  return result;
}

async function applyDurableToolBillingById(store, {
  action,
  billingId,
  tool,
}) {
  const normalizedBillingId = normalizeToolBillingId(billingId);
  const normalizedTool = String(tool || "").trim();
  if (!["settle", "refund", "review"].includes(action)) {
    throw toolBillingError("Unsupported terminal tool billing action", 400);
  }
  if (!normalizedTool) throw toolBillingError("Tool is required", 400);
  const pool = await db();
  if (!pool) throw toolBillingError("New API quota database is unavailable", 503);
  const result = await applyGatewayToolBilling(pool, {
    action,
    billingId: normalizedBillingId,
    tool: normalizedTool,
    timestampMs: Date.now(),
  });
  const user = store.users.find((item) =>
    String(item.id) === String(result.charge.userId)
    || Number(item.gatewayUserId || 0) === Number(result.charge.gatewayUserId || 0));
  if (
    user
    && result.quota !== null
    && result.quota !== undefined
    && Number.isFinite(Number(result.quota))
  ) {
    user.balance = Math.max(0, Number(result.quota));
    user.usedCredits = buildPackageQuotaSummary({ ...user, balance: user.balance }).used;
  }
  result.charge = upsertToolChargeMirror(store, result.charge);
  if (action === "settle") {
    result.charge = await persistToolChargeProjection(store, result.charge);
  } else {
    try {
      await saveStore(store);
    } catch (error) {
      console.error(`[tool-billing] ${action} mirror deferred ${normalizedBillingId}: ${error.message}`);
    }
  }
  return result;
}

async function persistToolChargeProjection(store, charge) {
  const projected = projectToolChargeUsage(store, charge);
  try {
    await saveStore(store);
  } catch (error) {
    console.error(`[tool-billing] local projection deferred ${charge.billingId}: ${error.message}`);
    return projected.mirror;
  }
  if (charge.status !== "settle_pending") return projected.mirror;

  try {
    const pool = await db();
    if (!pool) return projected.mirror;
    const finalized = await finalizeGatewayToolBillingProjection(pool, {
      billingId: charge.billingId,
      timestampMs: Date.now(),
    });
    const mirror = upsertToolChargeMirror(store, finalized.charge);
    try {
      await saveStore(store);
    } catch (error) {
      console.error(`[tool-billing] finalized mirror deferred ${charge.billingId}: ${error.message}`);
    }
    return mirror;
  } catch (error) {
    console.error(`[tool-billing] projection finalization deferred ${charge.billingId}: ${error.message}`);
    return projected.mirror;
  }
}

async function reconcileGatewayToolBillingMirror(store) {
  const pool = await db();
  if (!pool) return { charges: 0, finalized: 0 };
  const charges = await listGatewayToolBilling(pool, { limit: 10000 });
  let changed = false;
  const pending = [];
  for (const charge of charges) {
    const existing = findToolCharge(store, charge.billingId);
    if (!existing || JSON.stringify(publicToolCharge(existing)) !== JSON.stringify(publicToolCharge(charge))) {
      changed = true;
    }
    const projected = projectToolChargeUsage(store, charge);
    changed ||= projected.changed;
    if (charge.status === "settle_pending") pending.push(charge.billingId);
  }
  if (changed || pending.length) await saveStore(store);

  let finalized = 0;
  for (const billingId of pending) {
    try {
      const result = await finalizeGatewayToolBillingProjection(pool, {
        billingId,
        timestampMs: Date.now(),
      });
      upsertToolChargeMirror(store, result.charge);
      finalized += 1;
    } catch (error) {
      console.error(`[tool-billing] reconciliation deferred ${billingId}: ${error.message}`);
    }
  }
  if (finalized) await saveStore(store);
  return { charges: charges.length, finalized };
}

async function processPortalToolBillingOutbox(store, { limit = 100 } = {}) {
  store.toolBillingOutbox = Array.isArray(store.toolBillingOutbox) ? store.toolBillingOutbox : [];
  store.toolBillingDeadLetters = Array.isArray(store.toolBillingDeadLetters)
    ? store.toolBillingDeadLetters
    : [];
  sanitizeToolBillingRecoveryStore(store);
  const entries = selectDueToolBillingRecoveries(store, {
    now: now(),
    limit: Math.max(1, Number(limit) || 100),
  });
  let completed = 0;
  let deferred = 0;
  let changed = false;
  for (const recovery of entries) {
    try {
      await applyDurableToolBillingById(store, recovery);
      removeToolBillingRecovery(store, recovery);
      completed += 1;
      changed = true;
    } catch (error) {
      deferToolBillingRecovery(store, recovery, error, { now: now() });
      deferred += 1;
      changed = true;
    }
  }
  if (changed) await saveStore(store);
  return { completed, deferred, remaining: store.toolBillingOutbox.length };
}

async function reserveToolCharge(store, user, key, {
  billingId,
  tool,
  units = 1,
  conversationModel = "",
}) {
  const result = await applyDurableToolBilling(store, user, key, {
    action: "reserve",
    billingId,
    tool,
    units,
    conversationModel,
  });
  try {
    await saveStore(store);
  } catch (error) {
    // MySQL is authoritative. A failed JSON mirror must not turn a committed
    // reservation into an ambiguous provider request.
    console.error(`[tool-billing] reservation mirror deferred ${billingId}: ${error.message}`);
  }
  return result.charge;
}

async function settleToolCharge(store, user, key, { billingId, tool }) {
  const result = await applyDurableToolBillingById(store, {
    action: "settle",
    billingId,
    tool,
  });
  return result.charge;
}

async function refundToolCharge(store, user, key, { billingId, tool }) {
  const result = await applyDurableToolBillingById(store, {
    action: "refund",
    billingId,
    tool,
  });
  return result.charge;
}

async function reviewToolCharge(store, user, key, { billingId, tool }) {
  const result = await applyDurableToolBillingById(store, {
    action: "review",
    billingId,
    tool,
  });
  return result.charge;
}

async function applyToolBillingAction(store, user, key, input = {}) {
  const action = String(input.action || "").trim();
  const params = {
    billingId: input.billingId,
    tool: String(input.tool || "").trim(),
    units: input.units,
    conversationModel: input.conversationModel,
  };
  if (action === "reserve") return reserveToolCharge(store, user, key, params);
  if (action === "settle") return settleToolCharge(store, user, key, params);
  if (action === "refund") return refundToolCharge(store, user, key, params);
  if (action === "review") return reviewToolCharge(store, user, key, params);
  throw toolBillingError("Unsupported tool billing action", 400);
}

async function applyToolBillingActionWithRecovery(store, user, key, input) {
  try {
    const charge = await applyToolBillingAction(store, user, key, input);
    const recoveryId = `${String(input.action || "")}:${String(input.billingId || "")}`;
    if (removeToolBillingRecovery(store, recoveryId)) await saveStore(store);
    return charge;
  } catch (error) {
    const action = String(input.action || "").trim();
    const status = Number(error?.status) || 500;
    if (action === "reserve" || (status >= 400 && status < 500)) throw error;
    const recovery = enqueueToolBillingRecovery(store, input);
    deferToolBillingRecovery(store, recovery, error, { now: now() });
    await saveStore(store);
    const mirror = findToolCharge(store, recovery.billingId);
    return {
      ...(mirror || {}),
      billingId: recovery.billingId,
      tool: recovery.tool,
      units: recovery.units,
      status: action === "refund" ? "refund_pending" : `${action}_pending`,
    };
  }
}

function billPortalTool(store, user, key, input) {
  return serializeToolBilling(() => applyToolBillingActionWithRecovery(store, user, key, input));
}

async function runBillableWebSearch(store, user, key, upstream, query, billingId, conversationModel) {
  const input = { billingId, tool: "web_search", units: 1, conversationModel };
  await billPortalTool(store, user, key, { ...input, action: "reserve" });
  let result;
  try {
    result = await searchWeb(upstream, query);
  } catch (error) {
    const action = toolFailureBillingAction(error);
    try {
      await billPortalTool(store, user, key, { ...input, action });
    } catch (terminalError) {
      console.error(`[tool-billing] search ${action} pending ${billingId}: ${terminalError.message}`);
    }
    throw error;
  }
  await billPortalTool(store, user, key, { ...input, action: "settle" });
  return result;
}
async function pollQiniuMediaTask(store, task) {
  const upstream = getQiniuMediaUpstream();
  if (!upstream) throw new Error("Qiniu media upstream is not configured");
  const payload = task.kind === "image"
    ? await qiniuMediaRequest(upstream, `/images/tasks/${encodeURIComponent(task.providerId)}`)
    : await qiniuMediaRequest(upstream, `/videos/${encodeURIComponent(task.providerId)}`);
  const status = String(payload.status || "processing").toLowerCase();
  const data = task.kind === "image"
    ? (Array.isArray(payload.data) ? payload.data : []).map((item) => ({ url: item.url || item.b64_json || "" })).filter((item) => item.url)
    : (payload.task_result?.videos || payload.data?.videos || []).map((item) => ({ url: item.url || "" })).filter((item) => item.url);
  const finished = ["succeed", "succeeded", "completed", "failed", "cancelled"].includes(status);
  task.status = status;
  task.updatedAt = now();
  if (data.length) task.result = data;
  if (payload.error || status === "failed") {
    task.error = safeBillingError(
      { status: payload.status_code, code: payload.error?.code || payload.code, providerOutcome: "rejected" },
      "Media task failed",
    );
  }
  if (finished) task.finishedAt = task.finishedAt || now();
  if (finished) await settleMediaBilling(store, task);
  await saveStore(store);
  return mediaTaskPublic(task, { status, data: task.result || data, url: data[0]?.url || task.result?.[0]?.url, error: task.error });
}

function portalNowCN() {
  const d = new Date();
  const utc = d.getTime() + d.getTimezoneOffset() * 60000;
  const cn = new Date(utc + 8 * 3600000);
  const week = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][cn.getDay()];
  const pad = (n) => String(n).padStart(2, "0");
  return `${cn.getFullYear()}年${cn.getMonth() + 1}月${cn.getDate()}日 ${week} ${pad(cn.getHours())}:${pad(cn.getMinutes())}`;
}

function latestUserText(messages) {
  const lastUser = [...messages].reverse().find((message) => message?.role === "user");
  if (!lastUser) return "";
  if (typeof lastUser.content === "string") return lastUser.content;
  if (Array.isArray(lastUser.content)) {
    return lastUser.content
      .map((item) => (typeof item === "string" ? item : item?.text || ""))
      .join("\n")
      .trim();
  }
  return String(lastUser.content || "").trim();
}

// 判断用户提问是否需要联网搜索:简单问候/闲聊/创作/翻译/编程等无需实时信息,
// 只有涉及新闻/天气/股价/赛事/最新动态等时效性问题才触发搜索。
function shouldWebSearch(text) {
  const q = String(text || "").trim();
  if (!q || q.length < 2) return false;
  // 纯问候/闲聊:"你好""在吗""谢谢""你是谁"等,直接跳过
  const greetings = [
    "你好", "您好", "嗨", "哈喽", "hi", "hello", "hey", "在吗", "在不在",
    "谢谢", "感谢", "thanks", "thank you", "bye", "再见", "晚安", "早安",
    "你是谁", "你是", "你叫什么", "你叫啥", "介绍一下你自己", "自我介绍",
    "能做什么", "你能", "帮我什么", "有什么功能",
  ];
  const lower = q.toLowerCase();
  if (greetings.some((g) => lower === g || lower === g + "吗" || lower === g + "啊" || lower === g + "呢")) return false;
  if (greetings.some((g) => lower.startsWith(g) && q.length <= g.length + 3)) return false;
  // 时效性关键词:命中才联网
  const timeKeywords = [
    "今天", "今日", "昨天", "昨日", "明天", "明日", "本周", "本周", "上周", "下周",
    "本月", "上月", "今年", "去年", "最近", "最新", "最新消息", "实时", "当前",
    "现在", "刚刚", "此刻", "目前", "近期", "2024", "2025", "2026",
    "新闻", "热搜", "热点", "天气", "气温", "温度", "预报",
    "股价", "股票", "基金", "汇率", "币价", "比特币", "加密货币",
    "赛事", "比分", "比赛结果", "积分榜", "排行榜",
    "发布了", "上线了", "更新了", "出了什么", "发生了什么",
    "价格", "多少钱", "报价",
    "政策", "法规", "新规",
    "发布", "上线", "更新", "版本",
  ];
  return timeKeywords.some((kw) => q.includes(kw));
}

function trimText(value, limit = SEARCH_CONTENT_LIMIT) {
  const text = String(value || "").trim();
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

function trimChatMessages(messages) {
  const cleanMessages = messages.filter((message) => message?.role && message?.content);
  if (cleanMessages.length <= CHAT_HISTORY_LIMIT) return cleanMessages;
  return cleanMessages.slice(-CHAT_HISTORY_LIMIT);
}

function normalizeSearchResults(body) {
  const data = body?.data || body;
  const items = Array.isArray(data?.results)
    ? data.results
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data)
        ? data
        : [];
  return items
    .map((item) => ({
      title: String(item.title || item.name || "").trim(),
      url: String(item.url || item.link || "").trim(),
      content: trimText(item.content || item.snippet || item.summary || ""),
      source: String(item.source || "").trim(),
      date: String(item.date || item.published_at || "").trim(),
    }))
    .filter((item) => item.title || item.url || item.content)
    .slice(0, SEARCH_RESULT_LIMIT);
}

function buildWebSearchContext(results) {
  if (!results.length) return "";
  return [
    "以下是你刚刚联网搜索获取的实时结果,其中包含截至刚才的最新信息(注意内容里的\"X分钟前/X小时前\"或日期,越接近当前时间越优先采用)。这是你获取实时信息的唯一来源,请直接依据其中最新、最相关的内容回答。禁止回答\"无法联网\"\"未获取到\"\"建议自行查询\"之类——结果里有的信息就直接用;确实没有再说明。最终只输出结论,不要展示推理过程,不要列参考来源/链接。",
    ...results.map((item, index) =>
      [
        `[${index + 1}] ${item.title || "Untitled"}`,
        item.url ? `URL: ${item.url}` : "",
        item.source ? `Source: ${item.source}` : "",
        item.date ? `Date: ${item.date}` : "",
        item.content ? `Content: ${item.content}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n\n");
}

function stripAssistantMarkdown(content) {
  return String(content || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*{2,}/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanAssistantAnswer(data) {
  const message = data?.choices?.[0]?.message;
  if (!message || typeof message.content !== "string") return data;
  message.content = stripAssistantMarkdown(message.content
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*(最终答案|答案)[:：]\s*/i, "")
    .trim());
  return data;
}

async function searchWeb(upstream, query) {
  if (!query) return [];
  if (!upstream?.searchUrl || !upstream?.apiKey) {
    throw new Error("Web search upstream is not configured");
  }
  const response = await fetch(upstream.searchUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${upstream.apiKey}`,
    },
    body: JSON.stringify({
      query,
      max_results: SEARCH_RESULT_LIMIT,
      search_type: "web",
      time_filter: "year",
    }),
    signal: AbortSignal.timeout(QNAIGC_TIMEOUT_MS),
  });
  let parsed = true;
  const body = await response.json().catch(() => {
    parsed = false;
    return {};
  });
  if (!response.ok) {
    const error = new Error(`Web search failed (${response.status})`);
    error.status = response.status;
    error.providerOutcome = qiniuHttpFailureOutcome(response.status);
    throw error;
  }
  if (!parsed) {
    const error = new Error("Web search returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  if (body?.success === false) {
    throw qiniuApplicationError(body, "Web search provider rejected the request");
  }
  const data = body?.data || body;
  if (
    !Array.isArray(data)
    && !Array.isArray(data?.results)
    && !Array.isArray(data?.items)
  ) {
    const error = new Error("Web search returned an invalid response");
    error.status = 502;
    error.providerOutcome = "unknown";
    throw error;
  }
  return normalizeSearchResults(body);
}

async function ensureChatApiKey(store, user, requestedKeyId) {
  user.apiKeys ||= [];
  let key = user.apiKeys.find((item) => item.id === requestedKeyId && item.status === "active");
  key ||= user.apiKeys.find((item) => item.status === "active" && item.gatewayTokenId);
  key ||= user.apiKeys.find((item) => item.status === "active");

  if (!key) {
    const { rawKey, gatewayTokenId } = await createGatewayToken(user, "模型对话默认 Key", []);
    key = {
      id: id("key"),
      name: "模型对话默认 Key",
      prefix: rawKey.slice(0, 12),
      keyHash: sha256(rawKey),
      gatewayTokenId,
      modelLimits: [],
      status: "active",
      createdAt: now(),
      lastUsedAt: null,
    };
    user.apiKeys.unshift(key);
    audit(store, "key", `${user.email} 自动创建模型对话默认 API Key`);
    return key;
  }

  if (!key.gatewayTokenId) {
    const { rawKey, gatewayTokenId } = await createGatewayToken(user, key.name || "模型对话默认 Key", key.modelLimits || []);
    key.prefix = rawKey.slice(0, 12);
    key.keyHash = sha256(rawKey);
    key.gatewayTokenId = gatewayTokenId;
    audit(store, "key", `${user.email} 修复 API Key 网关 Token`);
  }
  return key;
}

async function revokeGatewayToken(gatewayTokenId) {
  const pool = await db();
  if (!pool || !gatewayTokenId) return;
  await pool.execute("UPDATE tokens SET status = 2 WHERE id = ?", [gatewayTokenId]);
}

async function deleteGatewayToken(user, gatewayTokenId) {
  if (!gatewayTokenId) return;
  const auth = await getGatewayAuth(user);
  if (!auth) return;
  const response = await fetch(`http://new-api:3000/api/token/${gatewayTokenId}`, {
    method: "DELETE",
    headers: {
      authorization: `Bearer ${auth.accessToken}`,
      "new-api-user": String(auth.userId),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) {
    throw new Error(body.message || "Failed to delete gateway token");
  }
}

// 平台额度(Token 账本)换算成人民币,仅用于对外展示:1 元 = 500000/7.3 Token
function creditsToCny(credits) {
  return Math.round((Number(credits || 0) * 7.3 / 500000) * 10000) / 10000;
}

function publicUser(user) {
  const { passwordHash, apiKeys = [], ...safe } = user;
  return {
    ...safe,
    walletBalance: Number(user.walletBalance || 0),
    packageCredits: Number(user.packageCredits || 0),
    usedCredits: Number(user.usedCredits || 0),
    packageRemaining: Number(user.balance || 0),
    balanceCny: creditsToCny(user.balance),
    packageCreditsCny: creditsToCny(user.packageCredits),
    usedCreditsCny: creditsToCny(user.usedCredits),
    apiKeys: apiKeys.map(({ keyHash, ...key }) => key),
  };
}

function seedStore() {
  const createdAt = now();
  const demoKey = makeApiKey();
  return {
    meta: {
      appName: APP_NAME,
      createdAt,
      currency: "CNY",
      newApiBaseUrl: "http://new-api:3000",
      publicBaseUrl: "https://api.yourdomain.com/v1",
      rechargeNotice: "请联系客服完成转账，管理员确认后金额自动计入账户余额。",
      rechargeAmounts: [...DEFAULT_RECHARGE_AMOUNTS],
      rechargeDefaultAmount: 100,
      upstreamModels: ["deepseek-v3","deepseek-r1","glm-4.5","glm-4.5-air","qwen3-235b-a22b","qwen3-max","qwen-turbo","kimi-k2","doubao-seed-1.6","MiniMax-M1"],
      qiniuChatDefaults: normalizeQiniuChatDefaults(),
      mediaBilling: normalizeMediaBilling(),
      mediaBillingSource: QINIU_MEDIA_PRICING_SOURCE,
      mediaBillingUpdatedAt: createdAt,
    },
    plans: [
      {
        id: id("plan"),
        name: "体验单",
        code: "trial",
        price: 9.9,
        credits: 10000000,
        group: "Trial",
        status: "active",
        description: "低门槛体验模型能力，每个账号仅限购买一次",
        createdAt,
      },
      {
        id: id("plan"),
        name: "Lite 基础版",
        code: "lite",
        price: 99,
        credits: 30000000,
        group: "Lite",
        status: "active",
        description: "适合个人学习、日常使用与轻量应用接入",
        createdAt,
      },
      {
        id: id("plan"),
        name: "Pro 专业版",
        code: "pro",
        price: 199,
        credits: 70000000,
        group: "Pro",
        status: "active",
        description: "适合开发者、小团队与中高频模型调用",
        createdAt,
      },
      {
        id: id("plan"),
        name: "MAX 旗舰版",
        code: "max",
        price: 299,
        credits: 100000000,
        group: "Max",
        status: "active",
        description: "适合高频业务、智能体与企业应用",
        createdAt,
      },
    ],
    users: [
      {
        id: id("user"),
        email: "demo@example.com",
        name: "Demo User",
        role: "user",
        status: "active",
        balance: 100000,
        walletBalance: 0,
        packageCredits: 100000,
        usedCredits: 0,
        totalRecharge: 0,
        totalPurchase: 0,
        invoiceTitles: [],
        passwordHash: hashPassword("Demo@123456"),
        apiKeys: [
          {
            id: id("key"),
            name: "Default Key",
            prefix: demoKey.slice(0, 12),
            keyHash: sha256(demoKey),
            status: "active",
            createdAt,
            lastUsedAt: null,
          },
        ],
        createdAt,
      },
    ],
    orders: [],
    invoices: [],
    usage: [],
    userArtifacts: [],
    supportTickets: [],
    supportFeedback: [],
    mediaTasks: [],
    toolCharges: [],
    toolBillingOutbox: [],
    toolBillingDeadLetters: [],
    supportUnmatchedQuestions: [],
    supportKnowledgeHistory: [],
    supportKnowledgeBase: normalizeSupportKnowledgeBase(),
    supportPublishedKnowledge: [],
    supportKnowledgeSeedVersion: SUPPORT_KNOWLEDGE_SEED_VERSION,
    supportKnowledgeVersion: Date.now(),
    auditLogs: [
      {
        id: id("log"),
        type: "system",
        message: "商业化平台初始化完成",
        createdAt,
      },
    ],
  };
}

function normalizeStore(store) {
  store.meta ||= {};
  store.meta.appName ||= APP_NAME;
  if (store.meta.appName === "My Model Hub") store.meta.appName = APP_NAME;
  if (store.meta.appName === "星枢 AI Hub") store.meta.appName = APP_NAME;
  store.meta.currency ||= "CNY";
  store.meta.newApiBaseUrl ||= "http://new-api:3000";
  store.meta.publicBaseUrl ||= "https://api.yourdomain.com/v1";
  store.meta.rechargeNotice ||= "请联系客服完成转账，管理员确认后金额自动计入账户余额。";
  try {
    store.meta.rechargeAmounts = normalizeRechargePresetAmounts(store.meta.rechargeAmounts);
  } catch {
    store.meta.rechargeAmounts = [...DEFAULT_RECHARGE_AMOUNTS];
  }
  const configuredRechargeDefault = Number(store.meta.rechargeDefaultAmount);
  store.meta.rechargeDefaultAmount = store.meta.rechargeAmounts.includes(configuredRechargeDefault)
    ? configuredRechargeDefault
    : (store.meta.rechargeAmounts.includes(100) ? 100 : store.meta.rechargeAmounts[0]);
  store.meta.upstreamModels ||= ["deepseek-v3","deepseek-r1","glm-4.5","glm-4.5-air","qwen3-235b-a22b","qwen3-max","qwen-turbo","kimi-k2","doubao-seed-1.6","MiniMax-M1"];
  store.meta.qiniuChatDefaults = normalizeQiniuChatDefaults(store.meta.qiniuChatDefaults);
  // 将模型目录保存到持久化数据卷，并在每次启动时与内置清单合并。
  // 旧版本的 store.json 没有该字段也会自动迁移，且不会因后续文件同步而丢卡片。
  store.meta.mediaCatalog = normalizeMediaCatalog(store.meta.mediaCatalog);
  store.meta.mediaCatalogVersion = MEDIA_CATALOG_VERSION;
  const existingMediaBilling = isPlainObject(store.meta.mediaBilling) ? store.meta.mediaBilling : null;
  const mediaBillingWasUnconfigured = existingMediaBilling
    && !store.meta.mediaBillingSource
    && Number(existingMediaBilling.imageCredits || 0) <= 0
    && Number(existingMediaBilling.videoCreditsPerSecond || 0) <= 0;
  if (mediaBillingWasUnconfigured) {
    store.meta.mediaBilling = normalizeMediaBilling(OFFICIAL_MEDIA_BILLING_DEFAULTS);
    store.meta.mediaBillingSource = QINIU_MEDIA_PRICING_SOURCE;
    store.meta.mediaBillingUpdatedAt = now();
  } else {
    store.meta.mediaBilling = normalizeMediaBilling(store.meta.mediaBilling);
  }
  store.meta.payment ||= {};
  store.meta.payment.epay ||= {
    enabled: false,
    apiUrl: "",
    pid: "",
    key: "",
    type: "alipay",
    notifyUrl: "",
    returnUrl: "",
  };
  // 支付宝官方直连(电脑网站支付 alipay.trade.page.pay,RSA2 公钥模式)
  store.meta.payment.alipay ||= {
    enabled: false,
    appId: "",
    appPrivateKey: "",     // 应用私钥(后台粘贴,脱敏回显)
    alipayPublicKey: "",   // 支付宝公钥
    endpoint: "https://openapi.alipay.com",  // 沙箱:https://openapi-sandbox.dl.alipaydev.com
    signType: "RSA2",
    keyType: "PKCS8",
    notifyUrl: "",         // 异步回调,如 https://www.ybyun.com.cn/api/payment/alipay/notify
    returnUrl: "",         // 同步跳转
  };
  // 微信支付 V3 Native 扫码支付(零依赖原生实现)
  store.meta.payment.wechat ||= {
    enabled: false,
    appId: "",             // 微信应用 appId(公众号/小程序/移动应用)
    mchId: "",             // 商户号 mch_id
    apiV3Key: "",          // APIv3 密钥(32位,商户平台设置)
    serialNo: "",          // 商户 API 证书序列号
    privateKey: "",        // 商户 API 私钥(apiclient_key.pem 内容)
    platformCert: "",      // 微信支付平台证书(验签回调用;HTTP 裸 IP 下无回调,可空)
    notifyUrl: "",         // 异步回调,需 HTTPS: https://www.ybyun.com.cn/api/payment/wechat/notify
  };
  store.meta.smtp ||= {
    enabled: false,
    host: "smtp.qq.com",
    port: 465,
    user: "",
    pass: "",
    from: "",
  };
  store.plans ||= [];
  store.mediaTasks = Array.isArray(store.mediaTasks) ? store.mediaTasks : [];
  for (const task of store.mediaTasks) {
    if (!task?.billing || typeof task.billing !== "object") continue;
    if (task.billing.reviewReason) {
      task.billing.reviewReason = safeBillingError(
        { providerOutcome: task.billing.providerOutcome || "unknown" },
        "Qiniu media outcome requires review",
      );
    }
    if (task.billing.refundError) {
      task.billing.refundError = safeBillingError({}, "Media refund retry failed");
    }
    if (task.error && ["review_pending", "refund_pending"].includes(task.billing.status)) {
      task.error = task.billing.reviewReason || task.billing.refundError || "Media billing requires review";
    }
  }
  const defaultPlans = [
    { name: "体验单", code: "trial", price: 9.9, credits: 10000000, group: "Trial", description: "低门槛体验模型能力，每个账号仅限购买一次" },
    { name: "Lite 基础版", code: "lite", price: 99, credits: 30000000, group: "Lite", description: "适合个人学习、日常使用与轻量应用接入" },
    { name: "Pro 专业版", code: "pro", price: 199, credits: 70000000, group: "Pro", description: "适合开发者、小团队与中高频模型调用" },
    { name: "MAX 旗舰版", code: "max", price: 299, credits: 100000000, group: "Max", description: "适合高频业务、智能体与企业应用" },
  ];
  store.plans = mergeDefaultPlans(store.plans, defaultPlans, {
    createId: () => id("plan"),
    createdAt: now(),
  });
  store.plans = quarantineInvalidPlans(store.plans);
  const defaultPlanOrder = new Map(defaultPlans.map((plan, index) => [String(plan.code).toLowerCase(), index]));
  store.plans.sort((left, right) => {
    const leftOrder = defaultPlanOrder.get(String(left.code || "").trim().toLowerCase()) ?? defaultPlans.length;
    const rightOrder = defaultPlanOrder.get(String(right.code || "").trim().toLowerCase()) ?? defaultPlans.length;
    return leftOrder - rightOrder;
  });
  // 不硬编码过滤套餐 code，允许管理员自定义任意套餐档位（默认 lite/pro/max 已由上方 defaultPlans 确保存在）
  store.users ||= [];
  store.orders ||= [];
  migrateLegacyPlanRechargeOrders(store.orders, now());
  store.invoices ||= [];
  store.usage ||= [];
  store.toolCharges = Array.isArray(store.toolCharges) ? store.toolCharges : [];
  store.toolBillingOutbox = Array.isArray(store.toolBillingOutbox)
    ? store.toolBillingOutbox.filter((entry) =>
      ["settle", "refund", "review"].includes(String(entry?.action || ""))
      && String(entry?.billingId || "")
      && String(entry?.tool || ""))
    : [];
  store.toolBillingDeadLetters = Array.isArray(store.toolBillingDeadLetters)
    ? store.toolBillingDeadLetters
    : [];
  sanitizeToolBillingRecoveryStore(store);
  // 用户生成的 Word / Excel / PPT 产物独立持久化，供对话工作区随时重新下载。
  store.userArtifacts = normalizeUserArtifacts(store.userArtifacts);
  store.supportTickets ||= [];
  store.supportFeedback ||= [];
  store.supportUnmatchedQuestions = Array.isArray(store.supportUnmatchedQuestions)
    ? store.supportUnmatchedQuestions.map(normalizeSupportUnmatchedQuestion).filter((item) => item.id && item.question)
    : [];
  store.supportKnowledgeHistory = Array.isArray(store.supportKnowledgeHistory)
    ? store.supportKnowledgeHistory.slice(-1000)
    : [];
  const hadSupportKnowledge = Array.isArray(store.supportKnowledgeBase);
  const previousKnowledgeCount = Array.isArray(store.supportKnowledgeBase)
    ? store.supportKnowledgeBase.length
    : 0;
  const previousSupportKnowledgeSeedVersion = Number(store.supportKnowledgeSeedVersion) || 1;
  store.supportKnowledgeBase = migrateSupportKnowledgeBase(
    store.supportKnowledgeBase,
    previousSupportKnowledgeSeedVersion,
  );
  store.supportPublishedKnowledge = Array.isArray(store.supportPublishedKnowledge) && store.supportPublishedKnowledge.length
    ? migrateSupportKnowledgeBase(store.supportPublishedKnowledge, previousSupportKnowledgeSeedVersion)
      .filter((entry) => entry.status === "published")
    : store.supportKnowledgeBase.filter((entry) => entry.status === "published").map((entry) => ({ ...entry, keywords: [...(entry.keywords || [])] }));
  store.supportKnowledgeSeedVersion = SUPPORT_KNOWLEDGE_SEED_VERSION;
  store.supportKnowledgeVersion = Number(store.supportKnowledgeVersion)
    || (hadSupportKnowledge ? Date.now() : 1);
  if (hadSupportKnowledge && (store.supportKnowledgeBase.length > previousKnowledgeCount
    || previousSupportKnowledgeSeedVersion < SUPPORT_KNOWLEDGE_SEED_VERSION)) {
    store.supportKnowledgeVersion = Date.now();
  }
  store.auditLogs ||= [];
  store.agents = normalizeAgents(store.agents);
  store.knowledgeBases = normalizeKnowledgeBases(store.knowledgeBases);

  const usedByUser = new Map();
  for (const item of store.usage) {
    usedByUser.set(item.userId, (usedByUser.get(item.userId) || 0) + Number(item.cost || 0));
  }

  for (const invoice of store.invoices) {
    invoice.status ||= "pending";
    invoice.type ||= "vat_normal";
    invoice.kind ||= "enterprise";
    invoice.title ||= "";
    invoice.taxNo ||= "";
    invoice.email ||= "";
    invoice.phone ||= "";
    invoice.address ||= "";
    invoice.bankName ||= "";
    invoice.bankAccount ||= "";
    invoice.note ||= "";
    invoice.adminNote ||= "";
    invoice.invoiceNo ||= "";
    invoice.invoiceUrl ||= "";
    invoice.approvedAt ||= null;
    invoice.approvedBy ||= "";
    // 单/多订单模型迁移:老 invoice.orderId → invoice.orderIds[](驳回后重申请新建记录,旧 rejected 保留)
    const mig = migrateInvoice(invoice);
    invoice.orderIds = mig.orderIds;
    invoice.orderId = mig.orderId;
    if (!Array.isArray(invoice.orderNames)) {
      invoice.orderNames = invoice.orderName ? [invoice.orderName] : [];
    }
    invoice.orderName = invoice.orderNames[0] || invoice.orderName || "";
    invoice.consolidated = invoice.orderIds.length > 1;
  }

  for (const user of store.users) {
    user.role ||= "user";
    user.status ||= "active";
    user.balance = Number(user.balance || 0);
    user.walletBalance = Number(user.walletBalance || 0);
    user.usedCredits = Number(user.usedCredits ?? usedByUser.get(user.id) ?? 0);
    user.packageCredits = Number(user.packageCredits ?? user.balance + user.usedCredits);
    user.totalRecharge = Number(user.totalRecharge || 0);
    user.totalPurchase = Number(user.totalPurchase || 0);
    user.passwordHash ||= hashPassword(makePassword());
    user.apiKeys ||= [];
    user.invoiceTitles ||= [];
    if (user.tokenPrefix && user.apiKeys.length === 0) {
      user.apiKeys.push({
        id: id("key"),
        name: "Migrated Key",
        prefix: user.tokenPrefix,
        keyHash: "",
        status: "active",
        createdAt: user.createdAt || now(),
        lastUsedAt: null,
      });
    }
    delete user.tokenPrefix;
  }

  return store;
}

function normalizeRechargePresetAmounts(value) {
  const source = Array.isArray(value) ? value : String(value || "").split(/[，,\s]+/);
  const amounts = [];
  for (const item of source) {
    if (item === "" || item === null || item === undefined) continue;
    let amount;
    try {
      amount = normalizeRechargeAmount(item);
    } catch {
      throw new Error("充值金额必须为大于 0、最多保留两位小数的数字");
    }
    if (!amounts.includes(amount)) amounts.push(amount);
  }
  if (!amounts.length) return [...DEFAULT_RECHARGE_AMOUNTS];
  if (amounts.length > 8) throw new Error("最多配置 8 个充值金额");
  return amounts;
}

async function ensureStore() {
  await mkdir(DATA_DIR, { recursive: true });
  if (!existsSync(STORE_FILE)) {
    await saveStore(seedStore());
  }
}

async function loadStore() {
  if (storeCache) return storeCache;
  if (!storeLoadPromise) {
    storeLoadPromise = (async () => {
      await ensureStore();
      storeCache = normalizeStore(JSON.parse(await readFile(STORE_FILE, "utf8")));
      try {
        await reconcileDisabledGatewayUsers(storeCache);
      } catch (error) {
        console.error(`[gateway-access] startup disabled-user reconciliation deferred: ${error.message}`);
      }
      try {
        await reconcileGatewayToolBillingMirror(storeCache);
      } catch (error) {
        console.error(`[tool-billing] startup reconciliation deferred: ${error.message}`);
      }
      try {
        await processPortalToolBillingOutbox(storeCache);
      } catch (error) {
        console.error(`[tool-billing] startup outbox processing deferred: ${error.message}`);
      }
      try {
        await processMediaBillingRecovery(storeCache);
      } catch (error) {
        console.error(`[media-billing] startup recovery deferred: ${error.message}`);
      }
      const walletRecovery = await recoverWalletPlanPurchases(storeCache, {
        activeUserIds: activePlanPurchases,
        syncQuota: syncGatewayQuota,
        packageUsedCredits: (user) => buildPackageQuotaSummary(user).used,
        audit,
        saveStore,
        onError: (error, order) => {
          console.error(`[wallet-billing] startup recovery deferred for ${order.id}: ${error.message}`);
        },
      });
      if (walletRecovery.recovered) {
        console.log(`[wallet-billing] startup recovered ${walletRecovery.recovered} order(s)`);
      }
      await saveStore(storeCache);
      return storeCache;
    })().finally(() => {
      storeLoadPromise = null;
    });
  }
  return storeLoadPromise;
}

async function saveStore(store) {
  const snapshot = JSON.stringify(store, null, 2);
  storeWriteQueue = storeWriteQueue.catch(() => {}).then(async () => {
    const tempFile = `${STORE_FILE}.tmp`;
    await writeFile(tempFile, snapshot, "utf8");
    await rename(tempFile, STORE_FILE);
  });
  return storeWriteQueue;
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    ...headers,
  });
  res.end(payload);
}

function ok(res, body) {
  send(res, 200, body);
}

function bad(res, message, status = 400) {
  send(res, status, { error: message });
}

function sendDownload(res, buffer, mimeType, filename, extraHeaders = {}) {
  const encodedName = encodeURIComponent(filename).replaceAll("'", "%27");
  res.writeHead(200, {
    "content-type": mimeType,
    "content-length": buffer.length,
    "content-disposition": `attachment; filename="yingbei-ai-file"; filename*=UTF-8''${encodedName}`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(buffer);
}

async function readBody(req) {
  const declaredLength = Number(req.headers["content-length"] || 0);
  if (declaredLength > MAX_JSON_BODY_BYTES) {
    const error = new Error("Request body too large");
    error.status = 413;
    throw error;
  }
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("Invalid JSON body");
    error.status = 400;
    throw error;
  }
}

// 读原始请求体字符串(不解析 JSON),用于微信回调验签(需要对原始 body 签名)。
async function readRawBody(req) {
  const declaredLength = Number(req.headers["content-length"] || 0);
  if (declaredLength > MAX_CALLBACK_BODY_BYTES) {
    const error = new Error("Request body too large");
    error.status = 413;
    throw error;
  }
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_CALLBACK_BODY_BYTES) {
      const error = new Error("Request body too large");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseCookies(req) {
  const cookie = req.headers.cookie || "";
  return Object.fromEntries(
    cookie
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

function sessionCookieName(req) {
  return req.headers["x-portal-scope"] === "admin" ? "mh_admin_sid" : "mh_sid";
}

function getSession(req) {
  const sid = parseCookies(req)[sessionCookieName(req)];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;
  const createdAt = Date.parse(session.createdAt || "");
  if (!Number.isFinite(createdAt) || Date.now() - createdAt >= SESSION_TTL_MS) {
    sessions.delete(sid);
    saveSessions();
    return null;
  }
  return session;
}

function requireAdmin(req, res) {
  const session = getSession(req);
  if (!session || session.role !== "admin") {
    bad(res, "Unauthorized", 401);
    return null;
  }
  return session;
}

function requireCustomer(req, res) {
  const session = getSession(req);
  if (!session || session.role !== "customer") {
    bad(res, "Unauthorized", 401);
    return null;
  }
  return session;
}

function setSession(req, res, session) {
  const sid = id("sid");
  const cookieName = sessionCookieName(req);
  sessions.set(sid, { ...session, createdAt: now() });
  saveSessions();
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const secure = Boolean(req.socket?.encrypted) || forwardedProto === "https";
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "set-cookie": `${cookieName}=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secure ? "; Secure" : ""}`,
  });
  return sid;
}

function enforceRateLimit(req, res, limiter, discriminator = "") {
  const key = `${requestClientId(req)}:${String(discriminator || "").toLowerCase().slice(0, 160)}`;
  const result = limiter.consume(key);
  if (result.allowed) return true;
  send(res, 429, { error: "请求过于频繁，请稍后再试" }, { "retry-after": String(result.retryAfterSeconds) });
  return false;
}

function applySecurityHeaders(req, res) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("cross-origin-opener-policy", "same-origin");
  res.setHeader("cross-origin-resource-policy", "same-origin");
  if (req.url?.startsWith("/api/")) res.setHeader("cache-control", "no-store");
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (req.socket?.encrypted || forwardedProto === "https") {
    res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
  }
}

function audit(store, type, message) {
  store.auditLogs.unshift({ id: id("log"), type, message, createdAt: now() });
  store.auditLogs = store.auditLogs.slice(0, 300);
}

// ===== 易支付(EPay / 彩虹易支付协议)工具 =====
// 签名:参与字段(排除 sign/sign_type/空值)按 key 升序拼 a=1&b=2,末尾直接接商户密钥,MD5 转大写
function epaySignString(params, key) {
  const signSource = Object.keys(params)
    .filter((k) => params[k] !== "" && params[k] != null && k !== "sign" && k !== "sign_type")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  // 注意:ezfpy 等部分易支付平台要求【小写】MD5；标准彩虹易支付为大写。此处用小写。
  return createHash("md5").update(signSource + (key || ""), "utf8").digest("hex");
}

// 生成跳转收银台 URL(页面跳转模式)
function epayBuildPayUrl(epay, { outTradeNo, name, money }) {
  const params = {
    pid: epay.pid,
    type: epay.type || "alipay",
    out_trade_no: outTradeNo,
    notify_url: epay.notifyUrl || "",
    return_url: epay.returnUrl || "",
    name,
    money: String(money),
  };
  params.sign = epaySignString(params, epay.key);
  params.sign_type = "MD5";
  const base = String(epay.apiUrl || "").split("?")[0];
  return `${base}?${new URLSearchParams(params).toString()}`;
}

// 常量时间字符串比较,防时序攻击
function safeEqual(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

// 解析易支付回调参数(GET query 或 POST form-urlencoded)
async function readEpayParams(req, url) {
  if (req.method !== "POST") return Object.fromEntries(url.searchParams.entries());
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  const params = {};
  for (const pair of raw.split("&")) {
    if (!pair) continue;
    const idx = pair.indexOf("=");
    const k = decodeURIComponent(pair.slice(0, idx).replace(/\+/g, " "));
    const v = idx >= 0 ? decodeURIComponent(pair.slice(idx + 1).replace(/\+/g, " ")) : "";
    params[k] = v;
  }
  return params;
}

// settings 返回前端时商户密钥/SMTP 授权码脱敏,不泄露明文
function maskPayment(payment) {
  if (!payment) return payment;
  const masked = { ...payment };
  if (payment.epay) {
    masked.epay = { ...payment.epay, keySet: Boolean(payment.epay.key), key: "" };
  }
  if (payment.alipay) {
    masked.alipay = {
      ...payment.alipay,
      appPrivateKeySet: Boolean(payment.alipay.appPrivateKey),
      appPrivateKey: "",
    };
  }
  if (payment.wechat) {
    masked.wechat = {
      ...payment.wechat,
      apiV3KeySet: Boolean(payment.wechat.apiV3Key),
      apiV3Key: "",
      privateKeySet: Boolean(payment.wechat.privateKey),
      privateKey: "",
      platformCertSet: Boolean(payment.wechat.platformCert),
      platformCert: "",
    };
  }
  return masked;
}

function maskSmtp(smtp) {
  if (!smtp) return smtp;
  return { ...smtp, passSet: Boolean(smtp.pass), pass: "" };
}

async function sendMail(store, to, subject, html) {
  const s = store.meta.smtp || {};
  if (!s.enabled || !s.host || !s.user || !s.pass) throw new Error("邮件服务未配置");
  const port = Number(s.port) || 465;
  const transport = nodemailer.createTransport({
    host: s.host,
    port,
    secure: port === 465,
    auth: { user: s.user, pass: s.pass },
  });
  await transport.sendMail({ from: s.from || s.user, to, subject, html });
}

// SMTP 未配或发送失败时静默跳过,不阻塞业务。成功返回 true。
async function trySendMail(store, to, subject, html) {
  try {
    await sendMail(store, to, subject, html);
    return true;
  } catch {
    return false;
  }
}

function maskedSettings(meta) {
  const epay = meta?.payment?.epay || {};
  const alipay = meta?.payment?.alipay || {};
  const wechat = meta?.payment?.wechat || {};
  const smtp = meta?.smtp || {};
  return {
    ...meta,
    payment: maskPayment(meta.payment),
    smtp: maskSmtp(meta.smtp),
    epayEnabled: Boolean(epay.enabled),
    epayApiUrl: epay.apiUrl || "",
    epayPid: epay.pid || "",
    epayType: epay.type || "alipay",
    epayNotifyUrl: epay.notifyUrl || "",
    epayReturnUrl: epay.returnUrl || "",
    epayKey: "",
    // 支付宝官方直连(扁平字段,前端表单直接绑定)
    alipayEnabled: Boolean(alipay.enabled),
    alipayAppId: alipay.appId || "",
    alipayEndpoint: alipay.endpoint || "https://openapi.alipay.com",
    alipaySignType: alipay.signType || "RSA2",
    alipayKeyType: alipay.keyType || "PKCS8",
    alipayNotifyUrl: alipay.notifyUrl || "",
    alipayReturnUrl: alipay.returnUrl || "",
    alipayAppPrivateKey: "",
    alipayAppPrivateKeySet: Boolean(alipay.appPrivateKey),
    alipayPublicKey: alipay.alipayPublicKey || "",
    // 微信支付 V3(私钥/apiV3Key/platformCert 脱敏:空值回显,仅显示"已设置"标记)
    wechatEnabled: Boolean(wechat.enabled),
    wechatAppId: wechat.appId || "",
    wechatMchId: wechat.mchId || "",
    wechatSerialNo: wechat.serialNo || "",
    wechatNotifyUrl: wechat.notifyUrl || "",
    wechatApiV3Key: "",
    wechatApiV3KeySet: Boolean(wechat.apiV3Key),
    wechatPrivateKey: "",
    wechatPrivateKeySet: Boolean(wechat.privateKey),
    wechatPlatformCertSet: Boolean(wechat.platformCert),
    smtpEnabled: Boolean(smtp.enabled),
    smtpHost: smtp.host || "smtp.qq.com",
    smtpPort: smtp.port || 465,
    smtpUser: smtp.user || "",
    smtpFrom: smtp.from || "",
    smtpPass: "",
    chatDefaultsJson: JSON.stringify(normalizeQiniuChatDefaults(meta.qiniuChatDefaults), null, 2),
    mediaBilling: normalizeMediaBilling(meta.mediaBilling),
    mediaImageCredits: normalizeMediaBilling(meta.mediaBilling).imageCredits,
    mediaVideoCreditsPerSecond: normalizeMediaBilling(meta.mediaBilling).videoCreditsPerSecond,
    mediaVideoProMultiplier: normalizeMediaBilling(meta.mediaBilling).videoProMultiplier,
  };
}

// 订单入账:改状态/加余额/同步网关额度/审计/存盘。幂等:仅 pending 才入账。
async function fulfillOrder(store, order) {
  if (!order || order.status !== "pending") return false;
  const user = store.users.find((item) => item.id === order.userId);
  if (!user) return false;
  const previousOrder = {
    status: order.status,
    paidAt: order.paidAt || null,
  };
  const previousUser = {
    balance: Number(user.balance || 0),
    walletBalance: Number(user.walletBalance || 0),
    packageCredits: Number(user.packageCredits || 0),
    usedCredits: Number(user.usedCredits || 0),
    totalRecharge: Number(user.totalRecharge || 0),
    totalPurchase: Number(user.totalPurchase || 0),
  };
  const paidAt = now();
  let auditMessage;
  if (order.type === "wallet_recharge" || order.type === "manual_wallet_recharge") {
    // 单一余额充值：充值金额按 1:1 直接记入可用余额（credits 按现有 arkCnyToCredits 汇率换算，仅内部使用）。
    const amount = normalizeRechargeAmount(order.amount);
    const credits = arkCnyToCredits(amount);
    await syncGatewayQuota(user, credits, {
      kind: "package_credit",
      operationId: `order:${order.id}:credit`,
    });
    order.credits = credits;
    user.packageCredits = previousUser.packageCredits + credits;
    user.totalRecharge = Number(user.totalRecharge || 0) + amount;
    user.usedCredits = buildPackageQuotaSummary(user).used;
    auditMessage = `订单 ${order.id} 充值入账 ¥${amount}(${user.email})`;
  } else {
    const { amount, credits } = normalizePurchaseBilling({ amount: order.amount, credits: order.credits });
    await syncGatewayQuota(user, credits, {
      kind: "package_credit",
      operationId: `order:${order.id}:credit`,
    });
    user.packageCredits = previousUser.packageCredits + credits;
    user.totalPurchase = previousUser.totalPurchase + amount;
    user.usedCredits = buildPackageQuotaSummary(user).used;
    auditMessage = `订单 ${order.id} 入账 ¥${amount}(${user.email})`;
  }
  order.status = "paid";
  order.paidAt = paidAt;
  try {
    audit(store, "billing", auditMessage);
    await saveStore(store);
  } catch (error) {
    Object.assign(order, previousOrder);
    Object.assign(user, previousUser);
    throw error;
  }
  return true;
}

// 易支付异步通知(公开,无 session):验签 → 金额校验 → 幂等入账 → 返回纯文本 success
async function epayNotify(req, res) {
  let params;
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    params = await readEpayParams(req, url);
  } catch {
    return send(res, 200, "fail");
  }
  const store = await loadStore();
  const epay = store.meta.payment?.epay || {};
  if (!epay.key) return send(res, 200, "fail");
  // 验签大小写不敏感比对,防平台回调 sign 大小写波动(ezfpy 回调为小写)
  if (!safeEqual(String(params.sign || "").toLowerCase(), epaySignString(params, epay.key).toLowerCase())) return send(res, 200, "fail");
  if (params.trade_status !== undefined && params.trade_status !== "TRADE_SUCCESS") {
    return send(res, 200, "success");
  }
  const order = store.orders.find(
    (item) => item.outTradeNo === params.out_trade_no || item.id === params.out_trade_no,
  );
  if (!order) return send(res, 200, "fail");
  if (Number(params.money) !== Number(order.amount)) return send(res, 200, "fail");
  order.tradeNo = params.trade_no || order.tradeNo;
  await fulfillOrder(store, order);
  return send(res, 200, "success");
}

// 易支付同步跳转(公开):重定向回站点,带订单号
function epayReturn(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const order = url.searchParams.get("out_trade_no") || "";
  const loc = order ? `/?pay=ok&order=${encodeURIComponent(order)}` : "/?pay=ok";
  res.writeHead(302, { location: loc });
  res.end();
}

// ===== 支付宝官方直连回调 =====
// 异步通知(notify):支付宝服务器 POST form-urlencoded 到 notify_url。
// 安全流程:验签 → 校验金额 → 幂等入账(fulfillOrder)→ 回 "success"。
// 任何环节失败一律回 "fail"(支付宝会按策略重试,这里宁可严格拒掉也不能错入账)。
async function alipayNotify(req, res) {
  let params;
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    params = await readEpayParams(req, url); // 复用:支持 GET query / POST form-urlencoded
  } catch {
    return send(res, 200, "fail");
  }
  const store = await loadStore();
  const alipay = store.meta.payment?.alipay || {};
  if (!alipay.appId || !alipay.appPrivateKey || !alipay.alipayPublicKey) {
    return send(res, 200, "fail");
  }
  // 验签(RSA2)。checkNotifySignV2 不对 value 做 decode,适配大多数场景。
  if (!verifyNotify(alipay, params)) {
    console.log(`[alipay-notify] 验签失败 out_trade_no=${params.out_trade_no || "?"} trade_status=${params.trade_status || "?"} sign=${params.sign ? "present(" + String(params.sign).length + ")" : "MISSING"} fields=${Object.keys(params).length}`);
    audit(store, "payment", `支付宝回调验签失败 out_trade_no=${params.out_trade_no || "?"}`);
    await saveStore(store);
    return send(res, 200, "fail");
  }
  // 只处理支付成功的通知
  if (params.trade_status && params.trade_status !== "TRADE_SUCCESS") {
    return send(res, 200, "success");
  }
  // 找订单(用支付宝回传的 out_trade_no,即平台内部 order.id)
  const order = store.orders.find(
    (item) => item.outTradeNo === params.out_trade_no || item.id === params.out_trade_no,
  );
  if (!order) {
    console.log(`[alipay-notify] 订单不存在 out_trade_no=${params.out_trade_no}`);
    return send(res, 200, "fail");
  }
  // 金额严格比对(元,两位小数;防篡改)
  const notifyAmount = Number(params.total_amount || params.money || 0);
  if (Math.abs(notifyAmount - Number(order.amount)) > 0.001) {
    console.log(`[alipay-notify] 金额不符 order=${order.id} expect=${order.amount} got=${notifyAmount}`);
    audit(store, "payment", `支付宝回调金额不符 order=${order.id} expect=${order.amount} got=${notifyAmount}`);
    await saveStore(store);
    return send(res, 200, "fail");
  }
  // 记录支付宝流水号
  order.tradeNo = params.trade_no || order.tradeNo;
  // 幂等入账(复用 epay 同一个入口:仅 pending 才入账,重复回调不重复加钱)
  const fulfilled = await fulfillOrder(store, order);
  if (fulfilled) {
    audit(store, "payment", `支付宝自动入账 order=${order.id} ¥${order.amount} trade=${order.tradeNo}`);
  }
  await saveStore(store);
  // 支付宝要求:收到合法通知必须返回纯文本 "success",否则会重试(最多 8 次)
  return send(res, 200, "success");
}

// 同步跳转(return):用户付款后浏览器 GET 跳回 return_url,带 out_trade_no 等 query。
// 仅做展示用,真正入账靠 notify。这里重定向到首页带支付成功标记。
function alipayReturn(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const order = url.searchParams.get("out_trade_no") || "";
  const loc = order ? `/?pay=ok&order=${encodeURIComponent(order)}` : "/?pay=ok";
  res.writeHead(302, { location: loc });
  res.end();
}

// ===== 微信支付 V3 异步回调 =====
// 微信服务器 POST JSON 到 notify_url(需 HTTPS)。
// 安全流程:验签 → AES-256-GCM 解密 → 校验金额 → 幂等入账 → 回 {"code":"SUCCESS"}。
// 注意:当前 HTTP 裸 IP 下微信无法回调,入账靠前端主动查单(/api/customer/orders/:id/pay-status)兜底;
// HTTPS 到位后此回调自动生效。
async function wechatNotify(req, res) {
  const rawBody = await readRawBody(req);
  const store = await loadStore();
  const wechat = store.meta.payment?.wechat || {};
  // 验签(用微信平台证书;未配置平台证书则跳过验签,只靠解密成功 + 金额校验保证安全)
  const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (wechat.platformCert && !verifyNotifySignature(wechat, headers, rawBody)) {
    console.log(`[wechat-notify] 验签失败`);
    return send(res, 401, { code: "FAIL", message: "验签失败" });
  }
  let notice;
  try { notice = JSON.parse(rawBody); } catch { return send(res, 400, { code: "FAIL", message: "bad json" }); }
  // 解密 resource
  const r = notice.resource || {};
  let data;
  try {
    data = decryptResource(r.ciphertext, r.nonce, r.associated_data, wechat.apiV3Key);
  } catch (e) {
    console.log(`[wechat-notify] 解密失败: ${e.message}`);
    return send(res, 400, { code: "FAIL", message: "解密失败" });
  }
  if (data.trade_state !== "SUCCESS") {
    return send(res, 200, { code: "SUCCESS", message: "SUCCESS" });
  }
  const order = store.orders.find((item) => item.outTradeNo === data.out_trade_no || item.id === data.out_trade_no);
  if (!order) {
    console.log(`[wechat-notify] 订单不存在 out_trade_no=${data.out_trade_no}`);
    return send(res, 200, { code: "SUCCESS", message: "SUCCESS" });
  }
  // 金额校验(微信金额单位是分)
  const notifyFen = Number(data.amount?.total || 0);
  const expectFen = Math.round(Number(order.amount) * 100);
  if (notifyFen !== expectFen) {
    console.log(`[wechat-notify] 金额不符 order=${order.id} expect=${expectFen} got=${notifyFen}`);
    audit(store, "payment", `微信回调金额不符 order=${order.id} expect=${expectFen} got=${notifyFen}`);
    await saveStore(store);
    return send(res, 200, { code: "SUCCESS", message: "SUCCESS" });
  }
  order.tradeNo = data.transaction_id || order.tradeNo;
  const fulfilled = await fulfillOrder(store, order);
  if (fulfilled) {
    audit(store, "payment", `微信自动入账 order=${order.id} ¥${order.amount} trade=${order.tradeNo}`);
  }
  await saveStore(store);
  return send(res, 200, { code: "SUCCESS", message: "SUCCESS" });
}

function summarize(store) {
  const visibleOrders = store.orders.filter((order) => !order.adminHiddenAt);
  const visibleUsers = store.users.filter((user) => !user.deletedAt && user.status !== "deleted");
  const activeUsers = visibleUsers.filter((u) => u.status === "active").length;
  const balance = visibleUsers.reduce((sum, u) => sum + Number(u.balance || 0), 0);
  const walletBalance = visibleUsers.reduce((sum, u) => sum + Number(u.walletBalance || 0), 0);
  const accounting = summarizeOrderAccounting(store.orders);
  const usageCost = store.usage.reduce((sum, item) => sum + Number(item.cost || 0), 0);
  const pendingOrders = visibleOrders.filter((order) => order.status === "pending").length;
  const pendingInvoices = store.invoices.filter((invoice) => invoice.status === "pending").length;
  return {
    appName: store.meta.appName,
    activeUsers,
    userCount: visibleUsers.length,
    planCount: store.plans.length,
    orderCount: visibleOrders.length,
    pendingOrders,
    pendingInvoices,
    usageCount: store.usage.length,
    totalUserBalance: balance,
    totalWalletBalance: walletBalance,
    totalRevenue: accounting.recognizedRevenue,
    totalCashReceived: accounting.externalCashReceived,
    totalWalletConsumption: accounting.walletConsumption,
    totalManualAdjustments: accounting.manualAdjustments,
    totalUsageCost: usageCost,
    publicBaseUrl: store.meta.publicBaseUrl,
  };
}

function fallbackFinanceUsageRows(store, days) {
  const cutoff = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;
  const grouped = new Map();
  for (const item of store.usage || []) {
    const createdAt = new Date(item.createdAt || 0);
    if (!Number.isFinite(createdAt.getTime()) || createdAt.getTime() < cutoff) continue;
    const day = dayKey(createdAt);
    if (!day) continue;
    const row = grouped.get(day) || {
      day,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      cacheTokens: 0,
      quota: 0,
      unmappedCalls: 0,
    };
    row.calls += 1;
    row.promptTokens += Number(item.promptTokens || 0);
    row.completionTokens += Number(item.completionTokens || 0);
    row.quota += Number(item.cost || 0);
    grouped.set(day, row);
  }
  return [...grouped.values()];
}

function mergePortalDirectUsageRows(rows, store, days) {
  const merged = new Map((rows || []).map((row) => [String(row.day || "").slice(0, 10), { ...row }]));
  const cutoff = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000;
  for (const item of store.usage || []) {
    if (!["qiniu-media", "qiniu-tool"].includes(item.source)) continue;
    const timestamp = new Date(item.createdAt || 0).getTime();
    if (!Number.isFinite(timestamp) || timestamp < cutoff) continue;
    const day = dayKey(item.createdAt);
    if (!day) continue;
    const row = merged.get(day) || {
      day,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      cacheTokens: 0,
      quota: 0,
      unmappedCalls: 0,
    };
    row.calls = Number(row.calls || 0) + 1;
    row.quota = Number(row.quota || 0) + Number(item.cost || 0);
    merged.set(day, row);
  }
  return [...merged.values()].sort((left, right) => String(left.day).localeCompare(String(right.day)));
}

async function loadFinanceUsageRows(store, days) {
  const pool = await db();
  if (!pool) return fallbackFinanceUsageRows(store, days);

  const mappedGatewayIds = (store.users || [])
    .map((user) => Number(user.gatewayUserId || 0))
    .filter((userId) => Number.isInteger(userId) && userId > 0);
  const mappedExpression = mappedGatewayIds.length
    ? `CASE WHEN user_id IN (${mappedGatewayIds.map(() => "?").join(",")}) THEN 0 ELSE 1 END`
    : "1";
  const sinceEpoch = Math.floor((Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000) / 1000);

  try {
    const [rows] = await pool.execute(
      `SELECT
         DATE_FORMAT(FROM_UNIXTIME(created_at), '%Y-%m-%d') AS day,
         COUNT(*) AS calls,
         COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
         COALESCE(SUM(completion_tokens), 0) AS completionTokens,
         COALESCE(SUM(LEAST(
           prompt_tokens,
           GREATEST(0, CAST(COALESCE(
             CASE WHEN JSON_VALID(other) THEN JSON_UNQUOTE(JSON_EXTRACT(other, '$.cache_tokens')) ELSE '0' END,
             '0'
           ) AS UNSIGNED))
         )), 0) AS cacheTokens,
         COALESCE(SUM(quota), 0) AS quota,
         COALESCE(SUM(${mappedExpression}), 0) AS unmappedCalls
       FROM logs
       WHERE type = 2 AND created_at >= ?
       GROUP BY day
       ORDER BY day`,
      [...mappedGatewayIds, sinceEpoch],
    );
    return mergePortalDirectUsageRows(rows, store, days);
  } catch (error) {
    console.error(`[finance-monitor] 读取 New API 日志失败，使用门户用量回退: ${error.message}`);
    return fallbackFinanceUsageRows(store, days);
  }
}

function supportKnowledgeSnapshot(store, entry, action, actor = ADMIN_EMAIL) {
  store.supportKnowledgeHistory ||= [];
  store.supportKnowledgeHistory.push({
    id: id("support_kbv"),
    knowledgeId: entry.id,
    action,
    actor,
    createdAt: now(),
    entry: { ...entry, keywords: [...(entry.keywords || [])] },
  });
  if (store.supportKnowledgeHistory.length > 1000) store.supportKnowledgeHistory = store.supportKnowledgeHistory.slice(-1000);
}

function redactSupportUnmatchedQuestion(value) {
  return String(value || "")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[邮箱]")
    .replace(/(?:sk|key)-[A-Za-z0-9_-]{8,}/gi, "[密钥]")
    .trim()
    .slice(0, 1000);
}

async function adminApi(req, res, pathname, store) {
  if (!requireAdmin(req, res)) return;

  if (pathname === "/api/admin/billing-reviews" && req.method === "GET") {
    try {
      await reconcileGatewayToolBillingMirror(store);
    } catch (error) {
      console.error(`[billing-review] gateway reconciliation deferred: ${error.message}`);
    }
    sanitizeToolBillingRecoveryStore(store);
    const staleReservedBefore = Date.now() - 5 * 60_000;
    const tools = (store.toolCharges || [])
      .filter((charge) => (
        ["review_pending", "settle_pending", "refund_pending"].includes(String(charge.status || ""))
        || (
          charge.status === "reserved"
          && Date.parse(charge.createdAt || 0) <= staleReservedBefore
        )
      ))
      .map((charge) => ({
        ...publicToolCharge(charge),
        userId: charge.userId,
        userEmail: charge.userEmail,
        updatedAt: charge.updatedAt || charge.createdAt,
        reviewReason: charge.reviewReason || (
          charge.status === "reserved" ? "Provider outcome was not recorded" : null
        ),
      }));
    const media = (store.mediaTasks || [])
      .filter((task) => (
        ["reserve_pending", "reserved", "review_pending", "refund_pending"].includes(
          String(task.billing?.status || ""),
        )
        || ["provider_calling", "submitting"].includes(String(task.status || ""))
      ))
      .map((task) => ({
        taskId: task.id,
        mediaTaskId: task.id,
        kind: task.kind,
        mediaKind: task.kind,
        model: task.model,
        status: task.billing?.status || task.status,
        userId: task.userId,
        userEmail: store.users.find((item) => item.id === task.userId)?.email || "",
        billing: task.billing,
        cost: Number(task.billing?.cost || 0),
        reviewReason: task.billing?.reviewReason || task.error || null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt || task.createdAt,
      }));
    return ok(res, {
      tools,
      media,
      deadLetters: store.toolBillingDeadLetters || [],
      counts: {
        tools: tools.length,
        media: media.length,
        deadLetters: (store.toolBillingDeadLetters || []).length,
      },
    });
  }

  if (pathname === "/api/admin/billing-reviews/tool" && req.method === "POST") {
    const body = await readBody(req);
    const action = String(body.action || "").trim();
    if (!["settle", "refund"].includes(action)) return bad(res, "Action must be settle or refund");
    const billingId = normalizeToolBillingId(body.billingId || body.id);
    const mirror = findToolCharge(store, billingId);
    const recovery = (store.toolBillingOutbox || []).find((item) => item.billingId === billingId)
      || (store.toolBillingDeadLetters || []).find((item) => item.billingId === billingId);
    const tool = String(body.tool || mirror?.tool || recovery?.tool || "").trim();
    if (!tool) return bad(res, "Tool billing record was not found", 404);
    const result = await applyDurableToolBillingById(store, {
      action,
      billingId,
      tool,
    });
    store.toolBillingOutbox = (store.toolBillingOutbox || [])
      .filter((item) => item.billingId !== billingId);
    store.toolBillingDeadLetters = (store.toolBillingDeadLetters || [])
      .filter((item) => item.billingId !== billingId);
    audit(store, "billing", `管理员人工${action === "settle" ? "结算" : "退款"}工具账单 ${billingId}`);
    await saveStore(store);
    return ok(res, { charge: publicToolCharge(result.charge) });
  }

  if (pathname === "/api/admin/billing-reviews/media" && req.method === "POST") {
    const body = await readBody(req);
    const action = String(body.action || "").trim();
    if (!["settle", "refund"].includes(action)) return bad(res, "Action must be settle or refund");
    const taskId = String(body.mediaTaskId || body.taskId || body.id || "").trim();
    const task = (store.mediaTasks || []).find((item) => item.id === taskId);
    if (!task) return bad(res, "Media billing record was not found", 404);
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) {
      return bad(res, "Media task is currently being reconciled", 409);
    }
    try {
      const billingStatus = String(task.billing?.status || "");
      if (
        action === "settle"
        && !["reserved", "review_pending"].includes(billingStatus)
      ) {
        return bad(res, `Media charge cannot be settled from ${billingStatus || "missing"}`, 409);
      }
      if (
        action === "refund"
        && !["reserve_pending", "reserved", "review_pending", "refund_pending", "refunded"].includes(
          billingStatus,
        )
      ) {
        return bad(res, `Media charge cannot be refunded from ${billingStatus || "missing"}`, 409);
      }
      if (action === "settle") {
        task.status = "succeeded";
        task.finishedAt ||= now();
        task.error = null;
        await settleMediaBilling(store, task);
      } else {
        const refunded = await refundMediaCharge(store, task);
        if (!refunded) {
          task.updatedAt = now();
          store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
          await saveStore(store);
          return bad(res, "Media refund is queued for retry", 503);
        }
        task.status = "failed";
        task.finishedAt ||= now();
      }
      task.updatedAt = now();
      audit(store, "billing", `管理员人工${action === "settle" ? "结算" : "退款"}媒体账单 ${task.id}`);
      store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
      await saveStore(store);
      return ok(res, { task: mediaTaskPublic(task, {
        status: task.status,
        data: task.result || [],
        url: task.result?.[0]?.url || null,
        error: task.error || null,
      }) });
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname === "/api/admin/support" && req.method === "GET") {
    const knowledgeBase = [...store.supportKnowledgeBase]
      .sort((left, right) => Number(right.priority || 0) - Number(left.priority || 0)
        || String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
    const feedback = [...store.supportFeedback]
      .slice(-200)
      .reverse()
      .map((item) => ({
        ...item,
        ...(String(item.faqId || "").startsWith("account_")
          ? { question: "", answer: "", sensitive: true }
          : {}),
        userEmail: store.users.find((user) => user.id === item.userId)?.email || "",
      }));
    const requests = [...store.supportTickets]
      .slice(-200)
      .reverse();
    const upCount = store.supportFeedback.filter((item) => item.rating === "up").length;
    const downCount = store.supportFeedback.filter((item) => item.rating === "down").length;
    return ok(res, {
      version: store.supportKnowledgeVersion,
      categoryLabels: SUPPORT_KNOWLEDGE_CATEGORY_LABELS,
      visibilityLabels: SUPPORT_KNOWLEDGE_VISIBILITY_LABELS,
      statusLabels: SUPPORT_KNOWLEDGE_STATUS_LABELS,
      knowledgeBase,
      feedback,
      requests,
      unmatchedQuestions: [...store.supportUnmatchedQuestions].sort((a, b) => Number(b.count || 0) - Number(a.count || 0) || String(b.lastAskedAt || "").localeCompare(String(a.lastAskedAt || ""))).slice(0, 100),
      history: [...store.supportKnowledgeHistory].reverse().slice(0, 100),
      summary: {
        articleCount: knowledgeBase.length,
        activeCount: store.supportPublishedKnowledge.filter((item) => item.visibility === "customer").length,
        draftCount: knowledgeBase.filter((item) => item.status === "draft").length,
        reviewCount: knowledgeBase.filter((item) => item.status === "review").length,
        internalCount: knowledgeBase.filter((item) => item.visibility === "internal").length,
        feedbackCount: upCount + downCount,
        positiveRate: upCount + downCount ? Math.round((upCount / (upCount + downCount)) * 100) : 0,
        openRequestCount: requests.filter((item) => !["resolved", "closed"].includes(item.status)).length,
        unmatchedCount: store.supportUnmatchedQuestions.filter((item) => item.status === "open").length,
        unmatchedTotal: store.supportUnmatchedQuestions.reduce((sum, item) => sum + Number(item.count || 0), 0),
      },
    });
  }

  if (pathname === "/api/admin/support/knowledge" && req.method === "POST") {
    const input = normalizeSupportKnowledgeEntry(await readBody(req), { requireContent: true });
    const timestamp = now();
    const entry = {
      ...input,
      id: id("support_kb"),
      status: input.status === "published" ? "review" : input.status,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    store.supportKnowledgeBase.push(entry);
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `新增客服知识 [${SUPPORT_KNOWLEDGE_VISIBILITY_LABELS[entry.visibility]}] ${entry.question}`);
    await saveStore(store);
    return ok(res, { entry, version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/knowledge/") && pathname.endsWith("/versions") && req.method === "GET") {
    const entryId = decodeURIComponent(pathname.split("/").slice(-2, -1)[0] || "");
    return ok(res, { versions: store.supportKnowledgeHistory.filter((item) => item.knowledgeId === entryId).reverse().slice(0, 50) });
  }

  if (pathname.startsWith("/api/admin/support/knowledge/") && pathname.endsWith("/workflow") && req.method === "POST") {
    const entryId = decodeURIComponent(pathname.split("/").slice(-2, -1)[0] || "");
    const index = store.supportKnowledgeBase.findIndex((entry) => entry.id === entryId);
    if (index === -1) return bad(res, "知识条目不存在", 404);
    const body = await readBody(req);
    const action = String(body.action || "");
    const entry = store.supportKnowledgeBase[index];
    const nextStatus = { submit: "review", approve: "published", publish: "published", reject: "draft", disable: "disabled", enable: "draft" }[action];
    if (!nextStatus) return bad(res, "无效的知识发布操作");
    supportKnowledgeSnapshot(store, entry, action);
    entry.status = nextStatus;
    entry.updatedAt = now();
    if (nextStatus === "published") {
      const published = { ...entry, keywords: [...(entry.keywords || [])] };
      const publishedIndex = store.supportPublishedKnowledge.findIndex((item) => item.id === entry.id);
      if (publishedIndex === -1) store.supportPublishedKnowledge.push(published);
      else store.supportPublishedKnowledge[publishedIndex] = published;
    } else if (nextStatus === "disabled") {
      store.supportPublishedKnowledge = store.supportPublishedKnowledge.filter((item) => item.id !== entry.id);
    }
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `知识${action === "approve" || action === "publish" ? "发布" : action === "disable" ? "停用" : "更新状态"} ${entry.question}`);
    await saveStore(store);
    return ok(res, { entry, version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/unmatched/") && pathname.endsWith("/convert") && req.method === "POST") {
    const unmatchedId = decodeURIComponent(pathname.split("/").slice(-2, -1)[0] || "");
    const item = store.supportUnmatchedQuestions.find((row) => row.id === unmatchedId);
    if (!item) return bad(res, "未匹配问题不存在", 404);
    const body = await readBody(req);
    const timestamp = now();
    const entry = {
      ...normalizeSupportKnowledgeEntry({
        category: body.category,
        question: body.question || item.question,
        keywords: body.keywords || item.question,
        answer: body.answer || "请补充标准答案后再提交审核。",
        visibility: body.visibility || "customer",
        status: "draft",
        priority: 50,
      }, { requireContent: true }),
      id: id("support_kb"),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    store.supportKnowledgeBase.push(entry);
    item.status = "converted";
    item.knowledgeId = entry.id;
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `将未匹配问题转为知识草稿 ${entry.question}`);
    await saveStore(store);
    return ok(res, { entry, version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/unmatched/") && req.method === "DELETE") {
    const unmatchedId = decodeURIComponent(pathname.split("/").pop() || "");
    const index = store.supportUnmatchedQuestions.findIndex((row) => row.id === unmatchedId);
    if (index === -1) return bad(res, "未匹配问题不存在", 404);
    store.supportUnmatchedQuestions.splice(index, 1);
    audit(store, "support", `忽略无效的客服未匹配问题 ${unmatchedId}`);
    await saveStore(store);
    return ok(res, { ok: true });
  }

  if (pathname.startsWith("/api/admin/support/knowledge/") && pathname.endsWith("/rollback") && req.method === "POST") {
    const entryId = decodeURIComponent(pathname.split("/").slice(-2, -1)[0] || "");
    const index = store.supportKnowledgeBase.findIndex((entry) => entry.id === entryId);
    if (index === -1) return bad(res, "知识条目不存在", 404);
    const body = await readBody(req);
    const version = store.supportKnowledgeHistory.find((item) => item.id === body.versionId && item.knowledgeId === entryId);
    if (!version?.entry) return bad(res, "知识版本不存在", 404);
    supportKnowledgeSnapshot(store, store.supportKnowledgeBase[index], "rollback");
    store.supportKnowledgeBase[index] = { ...version.entry, id: entryId, status: "review", updatedAt: now() };
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `回滚客服知识 ${store.supportKnowledgeBase[index].question}`);
    await saveStore(store);
    return ok(res, { entry: store.supportKnowledgeBase[index], version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/knowledge/") && req.method === "PUT") {
    const entryId = decodeURIComponent(pathname.split("/").pop() || "");
    const index = store.supportKnowledgeBase.findIndex((entry) => entry.id === entryId);
    if (index === -1) return bad(res, "知识条目不存在", 404);
    const body = await readBody(req);
    const input = normalizeSupportKnowledgeEntry({
      ...body,
      visibility: body.visibility ?? store.supportKnowledgeBase[index].visibility,
    }, { requireContent: true });
    supportKnowledgeSnapshot(store, store.supportKnowledgeBase[index], "edit");
    const wasPublished = store.supportPublishedKnowledge.some((entry) => entry.id === entryId);
    store.supportKnowledgeBase[index] = {
      ...store.supportKnowledgeBase[index],
      ...input,
      status: wasPublished || input.status === "published" ? "review" : input.status,
      id: entryId,
      createdAt: store.supportKnowledgeBase[index].createdAt || now(),
      updatedAt: now(),
    };
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `更新客服知识 [${SUPPORT_KNOWLEDGE_VISIBILITY_LABELS[store.supportKnowledgeBase[index].visibility]}] ${store.supportKnowledgeBase[index].question}`);
    await saveStore(store);
    return ok(res, { entry: store.supportKnowledgeBase[index], version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/knowledge/") && req.method === "DELETE") {
    const entryId = decodeURIComponent(pathname.split("/").pop() || "");
    const index = store.supportKnowledgeBase.findIndex((entry) => entry.id === entryId);
    if (index === -1) return bad(res, "知识条目不存在", 404);
    supportKnowledgeSnapshot(store, store.supportKnowledgeBase[index], "delete");
    const [entry] = store.supportKnowledgeBase.splice(index, 1);
    store.supportPublishedKnowledge = store.supportPublishedKnowledge.filter((item) => item.id !== entryId);
    store.supportKnowledgeVersion = Date.now();
    audit(store, "support", `删除客服知识 ${entry.question}`);
    await saveStore(store);
    return ok(res, { ok: true, version: store.supportKnowledgeVersion });
  }

  if (pathname.startsWith("/api/admin/support/requests/") && req.method === "PATCH") {
    const requestId = decodeURIComponent(pathname.split("/").pop() || "");
    const ticket = store.supportTickets.find((item) => item.id === requestId);
    if (!ticket) return bad(res, "人工客服请求不存在", 404);
    const body = await readBody(req);
    const update = normalizeSupportTicketAdminInput({ ...ticket, ...body });
    ticket.status = update.status;
    ticket.priority = update.priority;
    ticket.assignee = update.assignee;
    ticket.adminNote = update.adminNote;
    ticket.resolution = update.resolution;
    ticket.updatedAt = now();
    if (["resolved", "closed"].includes(update.status)) ticket.resolvedAt ||= now();
    audit(store, "support", `更新人工客服请求 ${ticket.ticketNo} 为 ${update.status}`);
    await saveStore(store);
    return ok(res, { ticket });
  }

  if (pathname === "/api/admin/finance-monitor" && req.method === "GET") {
    const requestUrl = new URL(req.url, "http://localhost");
    const requestedDays = Number(requestUrl.searchParams.get("days") || 30);
    const days = Math.min(90, Math.max(7, Number.isFinite(requestedDays) ? Math.trunc(requestedDays) : 30));
    const usageRows = await loadFinanceUsageRows(store, days);
    return ok(res, buildFinanceMonitor({
      orders: store.orders,
      invoices: store.invoices,
      usageRows,
      days,
    }));
  }

  // ===== 财务监控明细查询(对应 Excel 表的自动采集部分) =====
  // 读取汇率(从 new-api options 表,默认 7.3)
  async function getUsdRate() {
    try {
      const pool = await db();
      const [rows] = await pool.execute("SELECT `value` FROM options WHERE `key` = 'USDExchangeRate' LIMIT 1");
      return Number(rows[0]?.value) || DEFAULT_USD_RATE;
    } catch { return DEFAULT_USD_RATE; }
  }
  // 读取渠道列表(用于标注自建/转售)
  async function getChannels() {
    try {
      const pool = await db();
      const [rows] = await pool.execute("SELECT id, name, base_url FROM channels");
      return rows;
    } catch { return []; }
  }

  // Token 调用日志明细
  if (pathname === "/api/admin/finance-monitor/token-logs" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    const pool = await db();
    const result = await buildTokenLogDetail(pool, {
      startDate: u.searchParams.get("startDate") || "",
      endDate: u.searchParams.get("endDate") || "",
      model: u.searchParams.get("model") || "",
      limit: Number(u.searchParams.get("limit") || 200),
      channels: await getChannels(),
      usdRate: await getUsdRate(),
      supplementalUsage: store.usage,
    });
    return ok(res, result);
  }

  // 技术监控日报(按天聚合)
  if (pathname === "/api/admin/finance-monitor/tech-daily" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    const pool = await db();
    const result = await buildTechDailyReport(pool, {
      days: Number(u.searchParams.get("days") || 30),
      usdRate: await getUsdRate(),
      supplementalUsage: store.usage,
    });
    return ok(res, result);
  }

  // 毛利成本核算(按用户聚合)
  if (pathname === "/api/admin/finance-monitor/profit" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    const pool = await db();
    const result = await buildProfitAnalysis(pool, store, {
      startDate: u.searchParams.get("startDate") || "",
      endDate: u.searchParams.get("endDate") || "",
      usdRate: await getUsdRate(),
    });
    return ok(res, result);
  }

  // 收银明细
  if (pathname === "/api/admin/finance-monitor/cashier" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    return ok(res, buildCashierDetail(store, {
      startDate: u.searchParams.get("startDate") || "",
      endDate: u.searchParams.get("endDate") || "",
    }));
  }

  // 开票明细
  if (pathname === "/api/admin/finance-monitor/invoices" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    return ok(res, buildInvoiceDetail(store, {
      startDate: u.searchParams.get("startDate") || "",
      endDate: u.searchParams.get("endDate") || "",
    }));
  }

  // Excel 导出
  if (pathname === "/api/admin/finance-monitor/export" && req.method === "GET") {
    const u = new URL(req.url, "http://localhost");
    const type = u.searchParams.get("type") || "token-logs";
    const startDate = u.searchParams.get("startDate") || "";
    const endDate = u.searchParams.get("endDate") || "";
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("数据");
    const usdRate = await getUsdRate();
    const channels = await getChannels();
    const pool = await db();
    let filename = "导出";
    if (type === "token-logs") {
      filename = "Token调用日志";
      const { rows } = await buildTokenLogDetail(pool, {
        startDate,
        endDate,
        limit: 1000,
        channels,
        usdRate,
        supplementalUsage: store.usage,
      });
      ws.columns = [
        { header: "时间", key: "time", width: 20 },
        { header: "用户", key: "username", width: 18 },
        { header: "模型", key: "model", width: 24 },
        { header: "输入 Token", key: "promptTokens", width: 12 },
        { header: "输出 Token（含思考）", key: "completionTokens", width: 20 },
        { header: "总 Token（含思考）", key: "totalTokens", width: 18 },
        { header: "耗时(ms)", key: "useTime", width: 10 },
        { header: "渠道类型", key: "channelType", width: 10 },
        { header: "成本(元)", key: "costCNY", width: 12 },
        { header: "IP", key: "ip", width: 15 },
      ];
      rows.forEach((r) => ws.addRow(r));
    } else if (type === "tech-daily") {
      filename = "技术监控日报";
      const { days: dayRows } = await buildTechDailyReport(pool, {
        days: 90,
        usdRate,
        supplementalUsage: store.usage,
      });
      ws.columns = [
        { header: "日期", key: "day", width: 12 },
        { header: "调用次数", key: "calls", width: 10 },
        { header: "成功次数", key: "successCalls", width: 10 },
        { header: "失败次数", key: "failCalls", width: 10 },
        { header: "成功率(%)", key: "successRate", width: 10 },
        { header: "平均耗时(ms)", key: "avgMs", width: 13 },
        { header: "P99耗时(ms)", key: "p99Ms", width: 12 },
        { header: "总Token", key: "totalTokens", width: 12 },
        { header: "成本(元)", key: "costCNY", width: 12 },
      ];
      dayRows.forEach((r) => ws.addRow(r));
    } else if (type === "profit") {
      filename = "毛利成本核算";
      const { rows: pRows } = await buildProfitAnalysis(pool, store, { startDate, endDate, usdRate });
      ws.columns = [
        { header: "用户", key: "email", width: 24 },
        { header: "订单数", key: "orderCount", width: 8 },
        { header: "实收(元)", key: "received", width: 12 },
        { header: "上游成本(元)", key: "costCNY", width: 14 },
        { header: "毛利(元)", key: "profit", width: 12 },
        { header: "毛利率(%)", key: "profitRate", width: 10 },
        { header: "调用次数", key: "calls", width: 10 },
      ];
      pRows.forEach((r) => ws.addRow(r));
    } else if (type === "cashier") {
      filename = "收银明细";
      const { rows: cRows } = buildCashierDetail(store, { startDate, endDate });
      ws.columns = [
        { header: "订单号", key: "orderId", width: 20 },
        { header: "用户", key: "userEmail", width: 22 },
        { header: "套餐", key: "planName", width: 14 },
        { header: "应收(元)", key: "amount", width: 10 },
        { header: "状态", key: "status", width: 10 },
        { header: "支付方式", key: "channel", width: 12 },
        { header: "流水号", key: "tradeNo", width: 22 },
        { header: "到账时间", key: "paidAt", width: 20 },
      ];
      cRows.forEach((r) => ws.addRow(r));
    } else if (type === "invoices") {
      filename = "开票明细";
      const { rows: iRows } = buildInvoiceDetail(store, { startDate, endDate });
      ws.columns = [
        { header: "申请单号", key: "id", width: 20 },
        { header: "用户", key: "userEmail", width: 22 },
        { header: "金额(元)", key: "amount", width: 10 },
        { header: "状态", key: "status", width: 10 },
        { header: "发票抬头", key: "title", width: 28 },
        { header: "税号", key: "taxNo", width: 20 },
        { header: "申请时间", key: "createdAt", width: 20 },
      ];
      iRows.forEach((r) => ws.addRow(r));
    }
    // 表头加粗
    ws.getRow(1).font = { bold: true };
    const buf = await wb.xlsx.writeBuffer();
    const dateStr = new Date().toISOString().slice(0, 10);
    const fullFilename = `${filename}_${dateStr}.xlsx`;
    // HTTP header 不允许非 ASCII,中文文件名用 RFC 5987 编码(filename*=)
    const asciiFallback = fullFilename.replace(/[^\x20-\x7E]/g, "_");
    const encodedFilename = encodeURIComponent(fullFilename);
    res.writeHead(200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`,
    });
    return res.end(Buffer.from(buf));
  }

  // 管理员移除订单:未进入资金流程的余额订单物理删除;其他订单归档隐藏,保留财务与回调依据。
  if (pathname.startsWith("/api/admin/orders/") && req.method === "DELETE") {
    const orderId = decodeURIComponent(pathname.split("/").pop() || "");
    const order = store.orders.find((o) => o.id === orderId);
    if (!order) return bad(res, "订单不存在", 404);
    const deletion = adminOrderDeletionDecision(order, {
      purchaseActive: activePlanPurchases.has(order.userId),
    });
    if (!deletion.allowed) return bad(res, deletion.reason, deletion.status);
    if (deletion.mode === "hard") {
      store.orders = store.orders.filter((o) => o.id !== orderId);
    } else {
      order.adminHiddenAt = now();
    }
    audit(store, "billing", `管理员${deletion.mode === "hard" ? "删除" : "归档"}订单 ${orderId}(${order.userEmail},${order.status},¥${order.amount})`);
    await saveStore(store);
    return ok(res, { ok: true, mode: deletion.mode });
  }

  if (pathname === "/api/summary" && req.method === "GET") {
    await refreshGatewayBalances(store);
    return ok(res, summarize(store));
  }

  if (pathname === "/api/bootstrap" && req.method === "GET") {
    await refreshGatewayBalances(store);
    const availableModels = await listCustomerAvailableModels(store);
    return ok(res, {
      summary: summarize(store),
      users: store.users.filter((user) => !user.deletedAt && user.status !== "deleted").map(publicUser),
      plans: store.plans,
      orders: store.orders.filter((order) => !order.adminHiddenAt),
      invoices: store.invoices,
      usage: store.usage,
      auditLogs: store.auditLogs,
      settings: maskedSettings(store.meta),
      availableModels,
    });
  }

  if (pathname === "/api/users" && req.method === "POST") {
    const body = await readBody(req);
    if (!body.email) return bad(res, "Email is required");
    if (store.users.some((user) => user.email.toLowerCase() === String(body.email).toLowerCase())) {
      return bad(res, "Email already exists");
    }
    const password = String(body.password || makePassword());
    const user = {
      id: id("user"),
      email: String(body.email).trim(),
      name: String(body.name || body.email).trim(),
      role: "user",
      status: "active",
      balance: Number(body.balance || 0),
      walletBalance: Number(body.walletBalance || 0),
      packageCredits: Number(body.balance || 0),
      usedCredits: 0,
      totalRecharge: 0,
      totalPurchase: 0,
      passwordHash: hashPassword(password),
      apiKeys: [],
      createdAt: now(),
    };
    await ensureGatewayUser(user);
    store.users.unshift(user);
    audit(store, "user", `创建用户 ${user.email}`);
    await saveStore(store);
    return ok(res, { user: publicUser(user), password });
  }

  if (pathname.startsWith("/api/users/") && req.method === "PATCH") {
    const userId = pathname.split("/").at(-1);
    const user = store.users.find((item) => item.id === userId);
    if (!user) return bad(res, "User not found", 404);
    const body = await readBody(req);
    const nextStatus = body.status === undefined ? user.status : String(body.status);
    if (!["active", "disabled"].includes(nextStatus)) {
      return bad(res, "User status must be active or disabled");
    }
    if (body.status !== undefined) {
      await syncGatewayUserAccess(user, nextStatus);
    }
    if (body.name !== undefined) user.name = String(body.name);
    user.status = nextStatus;
    if (body.password) user.passwordHash = hashPassword(String(body.password));
    audit(store, "user", `更新用户 ${user.email}`);
    await saveStore(store);
    return ok(res, publicUser(user));
  }

  if (pathname.startsWith("/api/users/") && req.method === "DELETE") {
    const userId = decodeURIComponent(pathname.split("/").at(-1) || "");
    const user = store.users.find((item) => item.id === userId && !item.deletedAt && item.status !== "deleted");
    if (!user) return bad(res, "User not found", 404);
    const body = await readBody(req);
    if (!body.password || !safeEqual(String(body.password), ADMIN_PASSWORD)) {
      return bad(res, "管理员登录密码错误", 401);
    }

    await syncGatewayUserAccess(user, "disabled");
    const deletedAt = now();
    user.status = "deleted";
    user.deletedAt = deletedAt;
    for (const key of user.apiKeys || []) {
      if (key.status === "active") key.status = "disabled";
      key.disabledAt ||= deletedAt;
    }
    for (const [sid, session] of sessions.entries()) {
      if (session.userId === user.id) sessions.delete(sid);
    }
    await saveSessions();
    audit(store, "user", `管理员删除账户 ${user.email}`);
    await saveStore(store);
    return ok(res, { id: user.id, email: user.email, deletedAt });
  }

  if (pathname === "/api/admin/recharge-settings" && req.method === "PATCH") {
    const body = await readBody(req);
    let rechargeAmounts;
    let rechargeDefaultAmount;
    try {
      rechargeAmounts = normalizeRechargePresetAmounts(body.amounts);
      rechargeDefaultAmount = normalizeRechargeAmount(body.defaultAmount);
    } catch (error) {
      return bad(res, error.message);
    }
    if (!rechargeAmounts.includes(rechargeDefaultAmount)) {
      return bad(res, "默认充值金额必须包含在快捷金额中");
    }
    const rechargeNotice = String(body.rechargeNotice || "").trim();
    if (!rechargeNotice) return bad(res, "充值说明不能为空");
    if (rechargeNotice.length > 300) return bad(res, "充值说明最多 300 个字符");
    store.meta.rechargeAmounts = rechargeAmounts;
    store.meta.rechargeDefaultAmount = rechargeDefaultAmount;
    store.meta.rechargeNotice = rechargeNotice;
    audit(store, "settings", `更新充值设置（${rechargeAmounts.join("/")} 元）`);
    await saveStore(store);
    return ok(res, {
      rechargeAmounts,
      rechargeDefaultAmount,
      rechargeNotice,
    });
  }

  if (pathname === "/api/plans" && req.method === "POST") {
    const body = await readBody(req);
    let input;
    try {
      input = normalizePlanInput(body);
    } catch (error) {
      return bad(res, error.message);
    }
    if (store.plans.some((item) => item.code === input.code)) return bad(res, "Plan code already exists");
    const plan = {
      id: id("plan"),
      ...input,
      createdAt: now(),
    };
    store.plans.unshift(plan);
    audit(store, "plan", `创建套餐 ${plan.name}`);
    await saveStore(store);
    return ok(res, plan);
  }

  if (pathname.startsWith("/api/plans/") && req.method === "PUT") {
    const planId = decodeURIComponent(pathname.split("/").pop() || "");
    const plan = store.plans.find((item) => item.id === planId);
    if (!plan) return bad(res, "Plan not found", 404);
    const body = await readBody(req);
    let input;
    try {
      input = normalizePlanInput(body);
    } catch (error) {
      return bad(res, error.message);
    }
    if (store.plans.some((item) => item.id !== plan.id && item.code === input.code)) return bad(res, "Plan code already exists");
    Object.assign(plan, input);
    plan.updatedAt = now();
    audit(store, "plan", `更新套餐 ${plan.name}`);
    await saveStore(store);
    return ok(res, plan);
  }

  if (pathname.startsWith("/api/plans/") && req.method === "DELETE") {
    const planId = decodeURIComponent(pathname.split("/").pop() || "");
    const index = store.plans.findIndex((item) => item.id === planId);
    if (index === -1) return bad(res, "Plan not found", 404);
    const [plan] = store.plans.splice(index, 1);
    audit(store, "plan", `删除套餐 ${plan.name}`);
    await saveStore(store);
    return ok(res, plan);
  }

  // ===== 智能体管理(管理员 CRUD) =====
  if (pathname === "/api/agents" && req.method === "GET") {
    return ok(res, { agents: store.agents, categories: AGENT_CATEGORIES });
  }
  if (pathname === "/api/agents" && req.method === "POST") {
    const body = await readBody(req);
    if (!body.name || !body.name.trim()) return bad(res, "智能体名称不能为空");
    const agent = normalizeAgent({ ...agentFromBody(body), status: body.status || "draft", usageCount: 0, createdAt: Date.now() });
    store.agents.unshift(agent);
    audit(store, "agent", `创建智能体 ${agent.name}(${agent.status})`);
    await saveStore(store);
    return ok(res, agent);
  }
  if (pathname.startsWith("/api/agents/") && req.method === "PUT") {
    const agentId = pathname.split("/").pop();
    const idx = store.agents.findIndex((a) => a.id === agentId);
    if (idx === -1) return bad(res, "智能体不存在", 404);
    const body = await readBody(req);
    store.agents[idx] = normalizeAgent({ ...store.agents[idx], ...agentFromBody(body, true), id: agentId, usageCount: store.agents[idx].usageCount, createdAt: store.agents[idx].createdAt });
    audit(store, "agent", `更新智能体 ${store.agents[idx].name}`);
    await saveStore(store);
    return ok(res, store.agents[idx]);
  }
  if (pathname.startsWith("/api/agents/") && req.method === "DELETE") {
    const agentId = pathname.split("/").pop();
    const idx = store.agents.findIndex((a) => a.id === agentId);
    if (idx === -1) return bad(res, "智能体不存在", 404);
    const [agent] = store.agents.splice(idx, 1);
    audit(store, "agent", `删除智能体 ${agent.name}`);
    await saveStore(store);
    return ok(res, agent);
  }

  // ===== 知识库管理(管理员 CRUD + 文档摄入 + 检索) =====
  // 列表 / 创建 / 更新 / 删除 知识库
  if (pathname === "/api/knowledge-bases" && req.method === "GET") {
    const embeddingReady = Boolean(process.env.SILICONFLOW_API_KEY);
    return ok(res, { knowledgeBases: store.knowledgeBases, embeddingReady, embeddingModel: KB_CONSTANTS.EMBEDDING_MODEL });
  }
  if (pathname === "/api/knowledge-bases" && req.method === "POST") {
    const body = await readBody(req);
    if (!body.name || !body.name.trim()) return bad(res, "知识库名称不能为空");
    const kb = normalizeKnowledgeBase({ ...knowledgeBaseFromBody(body), documentCount: 0, chunkCount: 0 });
    store.knowledgeBases.unshift(kb);
    audit(store, "kb", `创建知识库 ${kb.name}`);
    await saveStore(store);
    return ok(res, kb);
  }
  if (pathname.startsWith("/api/knowledge-bases/") && req.method === "PUT") {
    const kbId = pathname.split("/")[3];
    const idx = store.knowledgeBases.findIndex((k) => k.id === kbId);
    if (idx === -1) return bad(res, "知识库不存在", 404);
    const body = await readBody(req);
    store.knowledgeBases[idx] = normalizeKnowledgeBase({ ...store.knowledgeBases[idx], ...knowledgeBaseFromBody(body, true), id: kbId });
    audit(store, "kb", `更新知识库 ${store.knowledgeBases[idx].name}`);
    await saveStore(store);
    return ok(res, store.knowledgeBases[idx]);
  }
  if (pathname.startsWith("/api/knowledge-bases/") && req.method === "DELETE") {
    const kbId = pathname.split("/")[3];
    const idx = store.knowledgeBases.findIndex((k) => k.id === kbId);
    if (idx === -1) return bad(res, "知识库不存在", 404);
    const [kb] = store.knowledgeBases.splice(idx, 1);
    // 同步删除 MySQL 里的向量 + 文档记录
    try {
      const pool = await db();
      await pool.execute("DELETE FROM agent_kb_vectors WHERE kb_id = :id", { id: kbId });
      await pool.execute("DELETE FROM agent_kb_documents WHERE kb_id = :id", { id: kbId });
    } catch (e) { console.log("[kb] 清理向量失败:", e.message); }
    audit(store, "kb", `删除知识库 ${kb.name}`);
    await saveStore(store);
    return ok(res, kb);
  }

  // 文档摄入:接收已提取的纯文本(前端用 mammoth/pdf.js/xlsx 解析),后端分块 + embedding + 入库
  if (pathname.startsWith("/api/knowledge-bases/") && pathname.endsWith("/ingest") && req.method === "POST") {
    const kbId = pathname.split("/")[3];
    const kb = store.knowledgeBases.find((k) => k.id === kbId);
    if (!kb) return bad(res, "知识库不存在", 404);
    const body = await readBody(req);
    const text = String(body.text || "").trim();
    const filename = String(body.filename || "未命名文档").trim();
    if (!text) return bad(res, "文档内容为空");
    if (text.length > 500000) return bad(res, "文档过长(上限 50 万字符)");
    // 记录文档
    const pool = await db();
    const [docRes] = await pool.execute(
      "INSERT INTO agent_kb_documents (kb_id, filename, file_size, chunk_count, status) VALUES (:kb, :fn, :sz, 0, :st)",
      { kb: kbId, fn: filename, sz: text.length, st: "processing" }
    );
    const docId = docRes.insertId;
    try {
      // 分块
      const chunks = chunkText(text);
      if (!chunks.length) throw new Error("分块结果为空");
      // embedding(如果配了 key)
      const sfKey = process.env.SILICONFLOW_API_KEY;
      let vectors = [];
      if (sfKey) {
        vectors = await embedTexts(chunks.map((c) => c.content), { apiKey: sfKey });
      }
      // 入库
      for (let i = 0; i < chunks.length; i++) {
        const vec = vectors[i] ? JSON.stringify(vectors[i]) : null;
        await pool.execute(
          "INSERT INTO agent_kb_vectors (kb_id, chunk_idx, content, embedding) VALUES (:kb, :idx, :c, :e)",
          { kb: kbId, idx: chunks[i].idx, c: chunks[i].content, e: vec }
        );
      }
      // 更新文档状态
      await pool.execute("UPDATE agent_kb_documents SET chunk_count = :cc, status = 'ready' WHERE id = :id", { cc: chunks.length, id: docId });
      // 更新知识库元数据
      kb.documentCount = Number(kb.documentCount || 0) + 1;
      kb.chunkCount = Number(kb.chunkCount || 0) + chunks.length;
      kb.updatedAt = Date.now();
      await saveStore(store);
      audit(store, "kb", `知识库 ${kb.name} 摄入文档 ${filename}(${chunks.length} 块)`);
      return ok(res, { docId, chunkCount: chunks.length, embedded: vectors.length, filename });
    } catch (e) {
      await pool.execute("UPDATE agent_kb_documents SET status = 'failed', error_msg = :e WHERE id = :id", { e: e.message.slice(0, 500), id: docId });
      return bad(res, `文档处理失败: ${e.message}`, 500);
    }
  }

  // 知识库检索(内部用:智能体对话时调)
  // GET /api/knowledge-bases/:id/search?q=xxx  → 返回 top-K 相关块
  if (pathname.includes("/search") && pathname.startsWith("/api/knowledge-bases/") && req.method === "GET") {
    const kbId = pathname.split("/")[3];
    const searchUrl = new URL(req.url, "http://localhost");
    const query = String(searchUrl.searchParams.get("q") || "").trim();
    if (!query) return ok(res, { results: [], context: "" });
    const pool = await db();
    const [rows] = await pool.execute(
      "SELECT chunk_idx, content, embedding FROM agent_kb_vectors WHERE kb_id = :id ORDER BY chunk_idx",
      { id: kbId }
    );
    if (!rows.length) return ok(res, { results: [], context: "", mode: "empty" });
    const sfKey = process.env.SILICONFLOW_API_KEY;
    if (sfKey) {
      // 语义检索:query embedding + 余弦相似度
      try {
        const [queryVec] = await embedTexts([query], { apiKey: sfKey });
        const candidates = rows.map((r) => ({
          chunk: { idx: r.chunk_idx, content: r.content },
          vector: r.embedding ? JSON.parse(r.embedding) : [],
        }));
        const results = retrieveTopK(queryVec, candidates);
        return ok(res, { results, context: buildRagContext(results), mode: "semantic" });
      } catch (e) {
        console.log("[kb] 语义检索失败,降级关键词:", e.message);
      }
    }
    // 降级:关键词检索
    const results = keywordRetrieve(query, rows.map((r) => ({ idx: r.chunk_idx, content: r.content })));
    return ok(res, { results, context: buildRagContext(results), mode: "keyword" });
  }

  // 文档列表(管理员看某个知识库下的文档)
  if (pathname.startsWith("/api/knowledge-bases/") && pathname.endsWith("/documents") && req.method === "GET") {
    const kbId = pathname.split("/")[3];
    const pool = await db();
    const [rows] = await pool.execute(
      "SELECT id, filename, file_size, chunk_count, status, error_msg, created_at FROM agent_kb_documents WHERE kb_id = :id ORDER BY created_at DESC",
      { id: kbId }
    );
    return ok(res, { documents: rows });
  }

  if (pathname === "/api/recharges" && req.method === "POST") {
    const body = await readBody(req);
    const user = store.users.find((item) => item.id === body.userId);
    if (!user) return bad(res, "User not found", 404);
    let amount;
    try {
      amount = normalizeRechargeAmount(body.amount);
    } catch (error) {
      return bad(res, error.message);
    }
    const fundingSource = body.fundingSource === "offline_payment" ? "offline_payment" : "adjustment";
    const tradeNo = String(body.tradeNo || "").trim().slice(0, 120);
    const cashReceived = fundingSource === "offline_payment";
    if (cashReceived && !tradeNo) return bad(res, "Offline payment reference is required");
    if (cashReceived) {
      const receipt = manualCashReceiptDecision(store.orders, {
        userId: user.id,
        amount,
        tradeNo,
      });
      if (receipt.kind === "replay") {
        return ok(res, { user: publicUser(user), order: receipt.order, replayed: true });
      }
      if (receipt.kind !== "new") return bad(res, "Offline payment reference already used", 409);
    }
    const order = {
      id: createNumericOrderId(),
      userId: user.id,
      userEmail: user.email,
      planId: body.planId || null,
      planName: "余额充值",
      type: "manual_wallet_recharge",
      channel: cashReceived ? "offline_payment" : "manual_adjustment",
      fundingSource,
      cashReceived,
      tradeNo: cashReceived ? tradeNo : null,
      amount,
      credits: 0,
      status: "pending",
      note: String(body.note || "").trim().slice(0, 500),
      createdAt: now(),
      paidAt: null,
    };
    store.orders.unshift(order);
    try {
      await fulfillOrder(store, order);
    } catch (error) {
      store.orders = store.orders.filter((item) => item !== order);
      return bad(res, safeBillingError(error, "充值入账失败"), 502);
    }
    audit(store, "billing", cashReceived
      ? `给 ${user.email} 线下收款入账 ¥${amount}(${tradeNo})`
      : `给 ${user.email} 调整余额 ¥${amount}`);
    await saveStore(store);
    return ok(res, { user: publicUser(user), order });
  }

  if (pathname.startsWith("/api/orders/") && pathname.endsWith("/approve") && req.method === "POST") {
    const orderId = pathname.split("/").at(-2);
    const order = store.orders.find((item) => item.id === orderId);
    if (!order) return bad(res, "Order not found", 404);
    if (order.status !== "pending") return bad(res, "Only pending orders can be approved");
    await fulfillOrder(store, order);
    const user = store.users.find((item) => item.id === order.userId);
    return ok(res, { user: publicUser(user), order });
  }

  if (pathname.startsWith("/api/invoices/") && req.method === "PATCH") {
    const invoiceId = pathname.split("/").at(-1);
    const invoice = store.invoices.find((item) => item.id === invoiceId);
    if (!invoice) return bad(res, "Invoice not found", 404);
    const body = await readBody(req);
    const status = String(body.status || invoice.status);
    if (!["pending", "approved", "issued", "rejected"].includes(status)) return bad(res, "Invalid invoice status");
    invoice.status = status;
    if (body.invoiceNo !== undefined) invoice.invoiceNo = String(body.invoiceNo || "");
    if (body.invoiceUrl !== undefined) invoice.invoiceUrl = String(body.invoiceUrl || "");
    if (body.adminNote !== undefined) invoice.adminNote = String(body.adminNote || "");
    const appName = store.meta.appName || APP_NAME;
    if (status === "approved") {
      invoice.approvedAt = now();
      invoice.approvedBy = ADMIN_EMAIL;
      invoice.handledAt = null;
      audit(store, "invoice", `审批通过发票申请 ${invoice.id}`);
      await trySendMail(store, invoice.email, `【${appName}】发票申请已通过`,
        `<p>您的发票申请(¥${invoice.amount},抬头:${invoice.title})已通过审核,即将开具。</p>`);
    } else if (status === "issued") {
      invoice.handledAt = now();
      audit(store, "invoice", `开具完成 ${invoice.id}${invoice.invoiceNo ? `(${invoice.invoiceNo})` : ""}`);
      await trySendMail(store, invoice.email, `【${appName}】发票已开具`,
        `<p>您的发票已开具${invoice.invoiceNo ? `,发票号:${invoice.invoiceNo}` : ""}。</p>${invoice.invoiceUrl ? `<p><a href="${invoice.invoiceUrl}">点击查看 / 下载发票</a></p>` : ""}`);
    } else if (status === "rejected") {
      invoice.handledAt = now();
      audit(store, "invoice", `驳回发票申请 ${invoice.id}`);
      await trySendMail(store, invoice.email, `【${appName}】发票申请未通过`,
        `<p>您的发票申请(¥${invoice.amount},抬头:${invoice.title})未通过审核。${invoice.adminNote ? `原因:${invoice.adminNote}` : "如有疑问请联系客服。"}</p>`);
    } else {
      invoice.handledAt = status === "pending" ? null : now();
      audit(store, "invoice", `处理发票申请 ${invoice.id}: ${status}`);
    }
    await saveStore(store);
    return ok(res, invoice);
  }

  if (pathname === "/api/invoices/batch" && req.method === "POST") {
    const body = await readBody(req);
    const ids = Array.isArray(body.ids) ? body.ids.filter(Boolean) : [];
    const action = body.action === "reject" ? "reject" : "approve";
    if (!ids.length) return bad(res, "未选择发票申请");
    const appName = store.meta.appName || APP_NAME;
    const results = [];
    for (const invId of ids) {
      const inv = store.invoices.find((it) => it.id === invId);
      if (!inv) { results.push({ id: invId, ok: false, error: "不存在" }); continue; }
      if (inv.status !== "pending") { results.push({ id: invId, ok: false, error: `当前状态 ${inv.status},仅待审批可批量处理` }); continue; }
      if (action === "approve") {
        inv.status = "approved";
        inv.approvedAt = now();
        inv.approvedBy = ADMIN_EMAIL;
        inv.handledAt = null;
        audit(store, "invoice", `审批通过发票申请 ${inv.id}`);
        await trySendMail(store, inv.email, `【${appName}】发票申请已通过`,
          `<p>您的发票申请(¥${inv.amount},抬头:${inv.title})已通过审核,即将开具。</p>`);
      } else {
        inv.status = "rejected";
        inv.handledAt = now();
        if (body.adminNote) inv.adminNote = String(body.adminNote);
        audit(store, "invoice", `驳回发票申请 ${inv.id}`);
        await trySendMail(store, inv.email, `【${appName}】发票申请未通过`,
          `<p>您的发票申请(¥${inv.amount},抬头:${inv.title})未通过审核。${inv.adminNote ? `原因:${inv.adminNote}` : "如有疑问请联系客服。"}</p>`);
      }
      results.push({ id: invId, ok: true, status: inv.status });
    }
    await saveStore(store);
    return ok(res, { results });
  }

  if (pathname === "/api/usage" && req.method === "POST") {
    const body = await readBody(req);
    const user = store.users.find((item) => item.id === body.userId);
    if (!user) return bad(res, "User not found", 404);
    const cost = Number(body.cost || 0);
    if (!Number.isSafeInteger(cost) || cost <= 0) return bad(res, "Cost must be a positive safe integer");
    const clientRequestId = String(body.requestId || "").trim().slice(0, 120);
    const existing = clientRequestId
      ? store.usage.find((entry) => (
        entry.source === "manual"
        && entry.userId === user.id
        && entry.clientRequestId === clientRequestId
      ))
      : null;
    if (existing) {
      if (
        Number(existing.cost || 0) !== cost
        || String(existing.model || "") !== String(body.model || "unknown")
      ) {
        return bad(res, "Request id was already used for different usage data", 409);
      }
      return ok(res, { user: publicUser(user), usage: existing });
    }
    if (user.balance < cost) return bad(res, "Insufficient balance", 402);
    const item = {
      id: id("usage"),
      userId: user.id,
      userEmail: user.email,
      model: String(body.model || "unknown"),
      promptTokens: Number(body.promptTokens || 0),
      completionTokens: Number(body.completionTokens || 0),
      cost,
      source: "manual",
      clientRequestId: clientRequestId || null,
      createdAt: now(),
    };
    if (clientRequestId) {
      item.id = `usage_${sha256(`${user.id}:${clientRequestId}`).slice(0, 32)}`;
    }
    try {
      await syncGatewayQuota(user, -cost, {
        kind: "usage_debit",
        operationId: item.id,
      });
    } catch (error) {
      return bad(res, error.message || "Gateway quota debit failed", Number(error.status) || 503);
    }
    const projected = store.usage.find((entry) => entry.id === item.id);
    if (projected) {
      if (
        Number(projected.cost || 0) !== cost
        || String(projected.model || "") !== String(item.model || "")
      ) {
        return bad(res, "Request id was already used for different usage data", 409);
      }
      return ok(res, { user: publicUser(user), usage: projected });
    }
    store.usage.unshift(item);
    audit(store, "usage", `${user.email} 消耗 ${cost} Token`);
    await saveStore(store);
    return ok(res, { user: publicUser(user), usage: item });
  }

  if (pathname === "/api/settings" && req.method === "PATCH") {
    const body = await readBody(req);
    for (const key of ["appName", "currency", "newApiBaseUrl", "publicBaseUrl", "rechargeNotice"]) {
      if (body[key] !== undefined) store.meta[key] = String(body[key]);
    }
    // 易支付配置(商户密钥仅在非空时更新,避免脱敏回填把已有密钥覆盖成空)
    store.meta.payment ||= { epay: {} };
    store.meta.payment.epay ||= {};
    const epay = store.meta.payment.epay;
    epay.enabled = body.epayEnabled === "true" || body.epayEnabled === true;
    const epayFields = { epayApiUrl: "apiUrl", epayPid: "pid", epayType: "type", epayNotifyUrl: "notifyUrl", epayReturnUrl: "returnUrl" };
    for (const [formKey, field] of Object.entries(epayFields)) {
      if (body[formKey] !== undefined) epay[field] = String(body[formKey]);
    }
    if (body.epayKey !== undefined && String(body.epayKey).trim() !== "") {
      epay.key = String(body.epayKey).trim();
    }
    // 支付宝官方直连配置(应用私钥仅在非空时更新,避免脱敏回填覆盖)
    store.meta.payment.alipay ||= {};
    const alipay = store.meta.payment.alipay;
    alipay.enabled = body.alipayEnabled === "true" || body.alipayEnabled === true;
    const alipayFields = {
      alipayAppId: "appId",
      alipayEndpoint: "endpoint",
      alipaySignType: "signType",
      alipayKeyType: "keyType",
      alipayNotifyUrl: "notifyUrl",
      alipayReturnUrl: "returnUrl",
      alipayPublicKey: "alipayPublicKey",
    };
    for (const [formKey, field] of Object.entries(alipayFields)) {
      if (body[formKey] !== undefined) alipay[field] = String(body[formKey]).trim();
    }
    if (body.alipayAppPrivateKey !== undefined && String(body.alipayAppPrivateKey).trim() !== "") {
      alipay.appPrivateKey = String(body.alipayAppPrivateKey).trim();
    }
    // 微信支付 V3 配置(私钥/apiV3Key 仅在非空时更新,避免脱敏回填覆盖)
    store.meta.payment.wechat ||= {};
    const wechat = store.meta.payment.wechat;
    wechat.enabled = body.wechatEnabled === "true" || body.wechatEnabled === true;
    const wechatFields = {
      wechatAppId: "appId",
      wechatMchId: "mchId",
      wechatSerialNo: "serialNo",
      wechatNotifyUrl: "notifyUrl",
    };
    for (const [formKey, field] of Object.entries(wechatFields)) {
      if (body[formKey] !== undefined) wechat[field] = String(body[formKey]).trim();
    }
    if (body.wechatApiV3Key !== undefined && String(body.wechatApiV3Key).trim() !== "") {
      wechat.apiV3Key = String(body.wechatApiV3Key).trim();
    }
    if (body.wechatPrivateKey !== undefined && String(body.wechatPrivateKey).trim() !== "") {
      wechat.privateKey = String(body.wechatPrivateKey).trim();
    }
    if (body.wechatPlatformCert !== undefined && String(body.wechatPlatformCert).trim() !== "") {
      wechat.platformCert = String(body.wechatPlatformCert).trim();
    }
    // SMTP 邮箱验证码配置(授权码仅在非空时更新)
    store.meta.smtp ||= {};
    const smtp = store.meta.smtp;
    smtp.enabled = body.smtpEnabled === "true" || body.smtpEnabled === true;
    const smtpFields = { smtpHost: "host", smtpPort: "port", smtpUser: "user", smtpFrom: "from" };
    for (const [formKey, field] of Object.entries(smtpFields)) {
      if (body[formKey] !== undefined) smtp[field] = String(body[formKey]);
    }
    if (body.smtpPass !== undefined && String(body.smtpPass).trim() !== "") {
      smtp.pass = String(body.smtpPass).trim();
    }
    if (body.upstreamModels !== undefined) {
      store.meta.upstreamModels = String(body.upstreamModels)
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (body.chatDefaultsJson !== undefined) {
      store.meta.qiniuChatDefaults = normalizeQiniuChatDefaults(body.chatDefaultsJson);
    }
    store.meta.mediaBilling = normalizeMediaBilling({
      ...store.meta.mediaBilling,
      ...(body.mediaImageCredits !== undefined ? { imageCredits: body.mediaImageCredits } : {}),
      ...(body.mediaVideoCreditsPerSecond !== undefined ? { videoCreditsPerSecond: body.mediaVideoCreditsPerSecond } : {}),
      ...(body.mediaVideoProMultiplier !== undefined ? { videoProMultiplier: body.mediaVideoProMultiplier } : {}),
    });
    if (body.mediaImageCredits !== undefined || body.mediaVideoCreditsPerSecond !== undefined || body.mediaVideoProMultiplier !== undefined) {
      store.meta.mediaBillingSource = "admin-manual";
      store.meta.mediaBillingUpdatedAt = now();
    }
    audit(store, "settings", "更新平台设置");
    await saveStore(store);
    return ok(res, maskedSettings(store.meta));
  }

  if (pathname === "/api/admin/sync-models" && req.method === "POST") {
    const models = await listGatewayModels(store, { includeConfigured: false });
    store.meta.upstreamModels = models;
    audit(store, "settings", `同步 New API 模型 ${models.length} 个`);
    await saveStore(store);
    return ok(res, { models });
  }

  if (pathname === "/api/admin/configure-pricing" && req.method === "POST") {
    const models = await listGatewayModels(store, { includeConfigured: false });
    const pool = await db();
    if (!pool) return bad(res, "Gateway database is unavailable", 500);
    const [rows] = await pool.execute("SELECT `key`, `value` FROM options WHERE `key` IN ('ModelRatio', 'CompletionRatio')");
    let existing = {};
    let existingCompletion = {};
    for (const row of rows) {
      try {
        const parsed = row?.value ? JSON.parse(row.value) : {};
        if (row.key === "CompletionRatio") existingCompletion = isPlainObject(parsed) ? parsed : {};
        if (row.key === "ModelRatio") existing = isPlainObject(parsed) ? parsed : {};
      } catch {
        if (row.key === "CompletionRatio") existingCompletion = {};
        if (row.key === "ModelRatio") existing = {};
      }
    }
    const generated = defaultModelRatio(models);
    const generatedCompletion = defaultCompletionRatio(models);
    const merged = { ...existing, ...generated };
    const mergedCompletion = {
      "gpt-4-all": 2,
      "gpt-4o-gizmo-*": 3,
      "gpt-image-1": 8,
      ...existingCompletion,
      ...generatedCompletion,
    };
    await upsertOption("ModelRatio", JSON.stringify(merged, null, 2));
    await upsertOption("CompletionRatio", JSON.stringify(mergedCompletion, null, 2));
    store.meta.upstreamModels = models;
    audit(store, "pricing", `一键配置模型价格 ${Object.keys(generated).length} 个`);
    await saveStore(store);
    return ok(res, { updated: Object.keys(generated).length, models, ratios: generated, completionRatios: generatedCompletion });
  }

  return bad(res, "Not found", 404);
}

async function customerApi(req, res, pathname, store) {
  const session = requireCustomer(req, res);
  if (!session) return;

  const user = store.users.find((item) => item.id === session.userId);
  if (!user || user.status !== "active") return bad(res, "User disabled", 403);

  if (pathname === "/api/customer/assets" && req.method === "POST") {
    const rl = assetRateLimiter.consume(`${user.id}:assets`);
    if (!rl.allowed) return bad(res, "请求过于频繁，请稍后再试", 429);
    const body = (await readBody(req)) || {};
    const action = String(body.Action || "");
    if (!ASSET_ACTIONS.includes(action)) return bad(res, "不支持的操作", 400);
    const { Action, ...params } = body;
    try {
      return ok(res, { result: await runAssetAction(store, user, action, params, req) });
    } catch (error) {
      const status = error.status || 500;
      return bad(res, status >= 500 && !error.code ? "素材库服务异常，请稍后重试" : error.message, status);
    }
  }

  if (pathname === "/api/customer/api-key-usage" && req.method === "GET") {
    if (!enforceRateLimit(req, res, apiKeyUsageRateLimiter, user.id)) return;
    const url = new URL(req.url, "http://localhost");
    try {
      const usage = await buildCustomerApiKeyUsage(await db(), {
        gatewayUserId: user.gatewayUserId,
        apiKeys: user.apiKeys,
        supplementalUsage: store.usage.filter((item) => (
          item.userId === user.id && item.source === "qiniu-tool"
        )),
        days: Number(url.searchParams.get("days") || 7),
      });
      const searchQuote = await qiniuToolQuote("web_search", 1);
      return send(res, 200, {
        ...usage,
        toolPricing: {
          webSearch: {
            currency: "CNY",
            priceCnyPerRequest: searchQuote.priceCnyPerUnit,
            creditsPerRequest: searchQuote.cost,
            usdCnyRate: searchQuote.usdCnyRate,
            quotaPerUsd: searchQuote.quotaPerUsd,
          },
        },
      }, { "cache-control": "no-store" });
    } catch (error) {
      console.error(`[api-key-usage] ${user.id}: ${error.message}`);
      return bad(res, "API Key 用量暂不可用，请稍后重试", 503);
    }
  }

  // ===== Media workbench =====
  if (pathname === "/api/customer/media/config" && req.method === "GET") {
    const billing = mediaBillingConfig(store);
    const seedanceModels = seedanceConsoleModels();
    const models = seedanceModels;
    return send(res, 200, {
      enabled: Boolean(getTotasMediaUpstream() || getModellandMediaUpstream()),
      channels: {
        official: Boolean(getModellandMediaUpstream()),
        adv: Boolean(getTotasMediaUpstream()),
      },
      billingMode: "cny",
      billingReady: models.every((item) => item.billingConfigured !== false),
      billing,
      imageSizes: MEDIA_IMAGE_SIZES,
      videoSizes: MEDIA_VIDEO_SIZES,
      videoSeconds: MEDIA_VIDEO_SECONDS,
      seedance: {
        resolutions: ARK_ALL_RESOLUTIONS,
        ratios: ARK_RATIOS,
        durationMin: ARK_DURATION_MIN,
        durationMax: ARK_DURATION_MAX,
        defaults: { ...ARK_DEFAULTS },
      },
      models,
    }, { "cache-control": "no-store" });
  }

  if (pathname === "/api/customer/media/images" && req.method === "POST") {
    if (!enforceRateLimit(req, res, mediaRateLimiter, `${user.id}:image`)) return;
    const body = await readBody(req);
    const model = mediaModel(store, body.model, "image");
    if (!model) return bad(res, "图片模型不可用", 400);
    const upstream = getQiniuMediaUpstream();
    if (!upstream) return bad(res, "图片媒体通道尚未配置", 503);
    const prompt = String(body.prompt || "").trim();
    if (!prompt || prompt.length > 4000) return bad(res, "图片提示词不能为空且不超过 4000 字符", 400);
    let reference;
    try { reference = validateMediaReference(body.image || body.referenceImage, { allowBase64: false }); } catch (error) { return bad(res, error.message, 400); }
    const size = MEDIA_IMAGE_SIZES.includes(String(body.size)) ? String(body.size) : MEDIA_IMAGE_SIZES[0];
    const quote = mediaQuote(store, model);
    let clientRequestId;
    try {
      clientRequestId = normalizeMediaRequestId(body.requestId);
    } catch (error) {
      return bad(res, error.message, 400);
    }
    const requestFingerprint = buildMediaRequestFingerprint({
      kind: "image",
      model: model.id,
      prompt,
      size,
      reference,
    });
    const existingRequest = findMediaRequest(store.mediaTasks, {
      userId: user.id,
      kind: "image",
      clientRequestId,
      requestFingerprint,
    });
    if (existingRequest.conflict) {
      return bad(res, "Request id was already used for different media inputs", 409);
    }
    if (existingRequest.task) {
      return send(res, 200, mediaTaskPublic(existingRequest.task), { "cache-control": "no-store" });
    }
    const task = {
      id: `media_${sha256(`${user.id}:image:${clientRequestId}`).slice(0, 32)}`,
      clientRequestId,
      requestFingerprint,
      providerId: null, userId: user.id, kind: "image", model: model.id,
      status: "reserve_pending", result: [], error: null, createdAt: now(), updatedAt: now(),
      billing: {
        status: "reserve_pending",
        currency: "Token",
        units: Number(quote.units || 0),
        unit: quote.unit || "task",
        rate: Number(quote.rate || 0),
        cost: Math.max(0, Math.ceil(Number(quote.cost || 0))),
      },
    };
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) {
      return bad(res, "Media task is currently being submitted", 409);
    }
    try {
      store.mediaTasks.unshift(task);
      store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
      await saveStore(store);
      await reserveMediaCharge(store, user, task, quote, {
        operationId: task.id,
      });
      task.status = "reserved";
      task.updatedAt = now();
      await saveStore(store);
      task.status = "provider_calling";
      task.updatedAt = now();
      await saveStore(store);
    } catch (error) {
      await refundMediaCharge(store, task);
      task.status = "failed";
      task.error = safeBillingError(error, "Media reservation failed");
      task.updatedAt = now();
      try { await saveStore(store); } catch {}
      releaseMediaTask(activeMediaSubmissions, task.id);
      return bad(res, error.message, error.status && error.status < 500 ? error.status : 503);
    }
    let payload;
    try {
      try {
        payload = await qiniuMediaRequest(upstream, "/images/generations", {
          method: "POST",
          body: {
            model: model.upstreamModel,
            prompt,
            n: 1,
            size,
            ...(reference ? { image: reference } : {}),
          },
        });
        task.status = "provider_returned";
      } catch (error) {
        if (toolFailureBillingAction(error) === "refund") {
          await refundMediaCharge(store, task);
          task.status = "failed";
          task.error = safeBillingError(error, "Media provider rejected the request");
          task.updatedAt = now();
        } else {
          markMediaBillingReview(task, error);
        }
        await saveStore(store);
        return bad(res, error.message, error.status && error.status < 500 ? error.status : 502);
      }
      const providerId = payload.task_id || payload.id;
      const directData = Array.isArray(payload.data) ? payload.data.map((item) => ({ url: item.url || item.b64_json || "" })).filter((item) => item.url) : [];
      if (!providerId && !directData.length) {
        const error = new Error("Qiniu did not return a media task id");
        error.providerOutcome = "unknown";
        markMediaBillingReview(task, error);
        await saveStore(store);
        return bad(res, task.error, 502);
      }
      task.providerId = providerId || null;
      task.status = directData.length ? "succeed" : "submitted";
      task.result = directData;
      task.updatedAt = now();
      if (directData.length) {
        task.finishedAt = now();
        await settleMediaBilling(store, task);
      }
      await saveStore(store);
      return send(res, 200, mediaTaskPublic(task, { status: task.status, data: directData, url: directData[0]?.url }), { "cache-control": "no-store" });
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname.startsWith("/api/customer/media/images/") && req.method === "GET") {
    const taskId = decodeURIComponent(pathname.slice("/api/customer/media/images/".length));
    const task = store.mediaTasks.find((item) => item.id === taskId && item.userId === user.id && item.kind === "image");
    if (!task) return bad(res, "图片任务不存在", 404);
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) {
      return bad(res, "Media task is currently being updated", 409);
    }
    try {
      if (!task.providerId || ["succeed", "succeeded", "failed", "cancelled"].includes(task.status)) {
        await settleMediaBilling(store, task);
        await saveStore(store);
        return send(res, 200, mediaTaskPublic(task, { data: task.result, url: task.result?.[0]?.url, error: task.error }), { "cache-control": "no-store" });
      }
      try { return send(res, 200, await pollQiniuMediaTask(store, task), { "cache-control": "no-store" }); }
      catch (error) { return bad(res, error.message, error.status && error.status < 500 ? error.status : 502); }
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname === "/api/customer/media/videos" && req.method === "POST") {
    const body = await readBody(req);
    const modelName = String(body.model || "").trim().replace(/^totas\//, "");
    if (isTemporarilyDisabledSeedanceModel(modelName)) return bad(res, SEEDANCE_TEMP_UNAVAILABLE_MESSAGE, 400);
    const modelDef = ARK_SEEDANCE_MODELS[modelName];
    if (!modelDef || !seedanceChannelConfigured(modelDef)) {
      const available = listAvailableSeedanceModelNames().join(", ") || "暂无可用模型";
      return bad(res, `视频模型不可用，请选择：${available}`, 400);
    }

    let content;
    try {
      content = buildConsoleArkContent(body, modelDef);
    } catch (error) {
      return bad(res, error.message, error.status || 400);
    }
    const isDraftFinal = content.length === 1 && content[0]?.type === "draft_task";

    let resolution = body.resolution !== undefined && body.resolution !== null && body.resolution !== ""
      ? String(body.resolution)
      : undefined;
    let ratio = body.ratio !== undefined && body.ratio !== null && body.ratio !== ""
      ? String(body.ratio)
      : undefined;
    if (resolution && !ARK_RESOLUTIONS.includes(resolution.toLowerCase()) && ARK_VIDEO_SIZE_PARAMS[resolution]) {
      const mapped = ARK_VIDEO_SIZE_PARAMS[resolution];
      resolution = mapped.resolution;
      if (!ratio) ratio = mapped.ratio;
    }
    let normalized;
    try {
      normalized = normalizeArkVideoRequest({
        model: modelName,
        content,
        resolution: isDraftFinal && (resolution === undefined || resolution === null || resolution === "") ? undefined : resolution,
        ratio: isDraftFinal ? undefined : ratio,
        duration: isDraftFinal ? undefined : (body.duration !== undefined ? body.duration : (body.seconds !== undefined ? Number(body.seconds) : undefined)),
        generate_audio: isDraftFinal ? undefined : (body.generate_audio === undefined ? ARK_DEFAULTS.generate_audio : Boolean(body.generate_audio)),
        watermark: isDraftFinal ? undefined : (typeof body.watermark === "boolean" ? body.watermark : undefined),
        camera_fixed: isDraftFinal ? undefined : (typeof body.camera_fixed === "boolean" ? body.camera_fixed : undefined),
        seed: isDraftFinal ? undefined : body.seed,
        draft: isDraftFinal ? undefined : (typeof body.draft === "boolean" ? body.draft : undefined),
        output_format: body.output_format,
        omni_reference_task_type: isDraftFinal ? undefined : body.omni_reference_task_type,
        callback_url: body.callback_url,
        execution_expires_after: body.execution_expires_after,
        priority: body.priority,
        safety_identifier: body.safety_identifier,
        tools: isDraftFinal ? undefined : body.tools,
        return_last_frame: typeof body.return_last_frame === "boolean" ? body.return_last_frame : undefined,
      }, { store, user });
    } catch (error) {
      return bad(res, error.message, error.status || 400);
    }

    const { modelDef: def, params } = normalized;
    const assetCheck = assetRefsNotAllowed(store, user, params.content, def);
    if (assetCheck.missing.length) {
      return bad(res, "引用的素材不存在或不属于当前账号，请使用本账号素材库中的素材 ID", 400);
    }
    if (assetCheck.mismatch.length) {
      return bad(res, "该素材与当前视频通道或模型不匹配（带日期的模型须使用同一模型素材库中的 asset://，画质增强版须使用画质增强版素材库）", 400);
    }

    const provider = seedanceProviderOf(def);
    const upstream = getSeedanceMediaUpstream(provider);
    if (!upstream) return bad(res, "视频通道尚未配置", 503);
    const model = { id: def.id || modelName, provider, kind: "video", upstreamModel: def.upstreamModel || modelName };
    const quote = arkQuote(def, params);
    if (!quote.configured || !(Number(quote.cost) > 0)) {
      return bad(res, `${modelName} 的计费价格尚未配置，请联系管理员`, 503);
    }

    let clientRequestId;
    try {
      clientRequestId = normalizeMediaRequestId(body.requestId || id("consolevideo"));
    } catch (error) {
      return bad(res, error.message, 400);
    }
    const requestFingerprint = buildMediaRequestFingerprint({
      kind: "video", model: model.id, prompt: JSON.stringify(params), size: params.resolution, seconds: params.duration, mode: "ark-console",
    });
    const existingRequest = findMediaRequest(store.mediaTasks, {
      userId: user.id, kind: "video", clientRequestId, requestFingerprint,
    });
    if (existingRequest.conflict) return bad(res, "Request id was already used for different media inputs", 409);
    if (existingRequest.task) return send(res, 200, mediaTaskPublic(existingRequest.task), { "cache-control": "no-store" });

    const task = {
      id: `media_${sha256(`${user.id}:video:${clientRequestId}`).slice(0, 32)}`,
      clientRequestId,
      requestFingerprint,
      providerId: null,
      provider,
      userId: user.id,
      keyId: null,
      kind: "video",
      model: model.id,
      arkModel: modelName,
      source: "console",
      usagePricing: { model: modelName, hasVideoInput: quote.hasVideoInput },
      arkRequest: {
        resolution: params.resolution, ratio: params.ratio, duration: params.duration, generate_audio: params.generate_audio,
        draft: params.draft, output_format: params.output_format, omni_reference_task_type: params.omni_reference_task_type,
        callback_url: params.callback_url, execution_expires_after: params.execution_expires_after, priority: params.priority,
        safety_identifier: params.safety_identifier, tools: params.tools, watermark: params.watermark, return_last_frame: params.return_last_frame, seed: params.seed,
      },
      consoleInput: sanitizeConsoleInputSnapshot(body, isDraftFinal),
      status: "reserve_pending",
      result: [],
      error: null,
      createdAt: now(),
      updatedAt: now(),
      billing: {
        status: "reserve_pending",
        currency: "Token",
        units: Number(quote.units || 0),
        unit: quote.unit || "token",
        rate: Number(quote.rate || 0),
        cost: Math.max(0, Math.ceil(Number(quote.cost || 0))),
        reservedCost: Math.max(0, Math.ceil(Number(quote.cost || 0))),
      },
    };
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) {
      return bad(res, "Media task is currently being submitted", 409);
    }
    try {
      try {
        store.mediaTasks.unshift(task);
        store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
        await saveStore(store);
        await reserveMediaCharge(store, user, task, quote, { operationId: task.id });
        task.status = "provider_calling";
        task.updatedAt = now();
        await saveStore(store);
      } catch (error) {
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error = safeBillingError(error, "Media reservation failed");
        task.updatedAt = now();
        try { await saveStore(store); } catch {}
        return bad(res, error.message, error.status && error.status < 500 ? error.status : 503);
      }
      let payload;
      try {
        payload = await createSeedanceVideoTask(upstream, provider, { model, arkParams: params });
        task.status = "provider_returned";
      } catch (error) {
        classifyTotasCreateFailure(error);
        if (toolFailureBillingAction(error) === "refund") {
          await refundMediaCharge(store, task);
          task.status = "failed";
          task.error = arkFriendlyUpstreamMessage(error.message, error.status);
          task.updatedAt = now();
        } else {
          markMediaBillingReview(task, error);
        }
        await saveStore(store);
        return bad(res, arkFriendlyUpstreamMessage(error.message, error.status), error.status && error.status < 500 ? error.status : 502);
      }
      const providerId = payload.id || payload.task_id;
      if (!providerId) {
        const error = new Error("Official/media channel did not return a media task id");
        error.providerOutcome = "unknown";
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error = "视频服务未返回任务 ID，已自动退回冻结金额";
        task.updatedAt = now();
        await saveStore(store);
        return bad(res, "视频服务暂时不可用，请稍后重试", 502);
      }
      task.providerId = providerId;
      task.status = contentGenerationTaskStatusToPlatform(payload.status || "queued");
      task.updatedAt = now();
      await saveStore(store);
      return send(res, 200, mediaTaskPublic(task), { "cache-control": "no-store" });
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname.startsWith("/api/customer/media/videos/") && req.method === "GET") {
    const taskId = decodeURIComponent(pathname.slice("/api/customer/media/videos/".length));
    const task = store.mediaTasks.find((item) => item.id === taskId && item.userId === user.id && item.kind === "video");
    if (!task) return bad(res, "视频任务不存在", 404);
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) {
      return bad(res, "Media task is currently being updated", 409);
    }
    try {
      if (!task.providerId || ["succeed", "succeeded", "completed", "failed", "cancelled", "review_pending"].includes(task.status)) {
        if (!task.providerId && task.billing && ["reserve_pending", "reserved", "review_pending", "refund_pending"].includes(task.billing.status)) {
          await refundMediaCharge(store, task);
          task.status = "failed";
          task.error ||= "创建未获得上游任务 ID，已自动退回冻结金额";
          task.finishedAt ||= now();
          task.updatedAt = now();
        } else {
          await settleMediaBilling(store, task);
        }
        await saveStore(store);
        return send(res, 200, mediaTaskPublic(task, { data: task.result, url: task.result?.[0]?.url, error: task.error }), { "cache-control": "no-store" });
      }
      try {
        const polled = isSeedanceCompatApiTask(task)
          ? await pollSeedanceMediaTask(store, task)
          : await pollQiniuMediaTask(store, task);
        return send(res, 200, polled, { "cache-control": "no-store" });
      } catch (error) {
        return bad(res, error.message, error.status && error.status < 500 ? error.status : 502);
      }
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname === "/api/customer/media/upload" && req.method === "POST") {
    return handleCustomerMediaUpload(req, res, store, user);
  }

  if (pathname === "/api/customer/media/tasks" && req.method === "GET") {
    const urlObj = new URL(req.url || "/", "http://localhost");
    const limit = Math.min(100, Math.max(1, Number(urlObj.searchParams.get("limit") || 50) || 50));
    const wantStatus = String(urlObj.searchParams.get("status") || "").trim().toLowerCase();
    const query = String(urlObj.searchParams.get("q") || "").trim().toLowerCase();
    const days = Number(urlObj.searchParams.get("days") || 0);
    const cutoffMs = days > 0 ? Date.now() - days * 86400_000 : 0;

    let tasks = (store.mediaTasks || []).filter((item) => (
      item.userId === user.id
      && item.kind === "video"
      && !item.customerHiddenAt
      && !item.arkDeleted
    ));
    if (cutoffMs > 0) {
      tasks = tasks.filter((item) => {
        const ts = Date.parse(item.createdAt || "");
        return Number.isFinite(ts) && ts >= cutoffMs;
      });
    }
    let items = tasks.map((item) => customerVideoTaskItem(item));
    if (wantStatus && wantStatus !== "all") {
      items = items.filter((item) => item.normalizedStatus === wantStatus);
    }
    if (query) {
      items = items.filter((item) => (
        String(item.taskId || "").toLowerCase().includes(query)
        || String(item.model || "").toLowerCase().includes(query)
        || String(item.consoleInput?.prompt || "").toLowerCase().includes(query)
      ));
    }
    items.sort((a, b) => {
      const tb = Date.parse(b.createdAt || b.updatedAt || "") || 0;
      const ta = Date.parse(a.createdAt || a.updatedAt || "") || 0;
      return tb - ta;
    });
    return send(res, 200, {
      ok: true,
      total: items.length,
      tasks: items.slice(0, limit),
    }, { "cache-control": "no-store" });
  }

  if (pathname.startsWith("/api/customer/media/tasks/") && req.method === "DELETE") {
    const taskId = decodeURIComponent(pathname.slice("/api/customer/media/tasks/".length));
    const task = (store.mediaTasks || []).find((item) => (
      item.id === taskId
      && item.userId === user.id
      && item.kind === "video"
      && !item.customerHiddenAt
      && !item.arkDeleted
    ));
    if (!task) return bad(res, "视频任务不存在", 404);
    if (task.provider === "official" && task.providerId && !["succeed", "succeeded", "completed", "failed", "cancelled"].includes(task.status)) {
      if (tryClaimMediaTask(activeMediaSubmissions, task.id)) {
        try { await pollOfficialMediaTask(store, task); } catch { /* use last known */ }
        finally { releaseMediaTask(activeMediaSubmissions, task.id); }
      }
    }
    const status = isSeedanceCompatApiTask(task) ? arkStatus(task) : String(task.status || "").toLowerCase();
    if (status === "running" || ["provider_calling", "provider_returned", "reserve_pending"].includes(String(task.status || ""))) {
      return bad(res, "运行中的任务暂不支持取消或删除，请等待完成后操作", 400);
    }
    if (status === "queued") {
      if (task.provider !== "official") {
        return bad(res, "画质增强版排队中的任务不支持取消，请等待结束后再删除记录", 400);
      }
      const upstream = getModellandMediaUpstream();
      if (!upstream) return bad(res, "视频通道尚未配置", 503);
      try {
        if (task.providerId) {
          await officialMediaRequest(upstream, `/contents/generations/tasks/${encodeURIComponent(task.providerId)}`, { method: "DELETE" });
        }
      } catch (error) {
        const httpStatus = Number(error.status);
        // Official DELETE has historically returned 400 even when the queue item can be cancelled.
        if (httpStatus !== 404 && httpStatus !== 400) {
          return bad(res, arkFriendlyUpstreamMessage(error.message, error.status), error.status && error.status < 500 ? error.status : 502);
        }
        if (task.providerId && tryClaimMediaTask(activeMediaSubmissions, task.id)) {
          try { await pollOfficialMediaTask(store, task); } catch { /* use last known */ }
          finally { releaseMediaTask(activeMediaSubmissions, task.id); }
        }
        const latest = isSeedanceCompatApiTask(task) ? arkStatus(task) : String(task.status || "").toLowerCase();
        if (latest === "running" || ["provider_calling", "provider_returned", "reserve_pending"].includes(String(task.status || ""))) {
          return bad(res, "运行中的任务暂不支持取消或删除，请等待完成后操作", 400);
        }
        if (["succeeded", "succeed", "completed"].includes(latest) || ["succeed", "succeeded", "completed"].includes(String(task.status || "").toLowerCase())) {
          return bad(res, "任务已结束，无法取消，请刷新后查看结果", 400);
        }
      }
      const latestStatus = isSeedanceCompatApiTask(task) ? arkStatus(task) : String(task.status || "").toLowerCase();
      if (["succeeded", "succeed", "completed"].includes(latestStatus) || ["succeed", "succeeded", "completed"].includes(String(task.status || "").toLowerCase())) {
        return bad(res, "任务已结束，无法取消，请刷新后查看结果", 400);
      }
      task.status = "failed";
      task.upstream = { ...(task.upstream || {}), status: "cancelled" };
      task.error = "任务已取消；已退回冻结金额";
      task.finishedAt = task.finishedAt || now();
      task.updatedAt = now();
      await settleMediaBilling(store, task);
      await saveStore(store);
      return send(res, 200, { ok: true, action: "cancelled", task: customerVideoTaskItem(task) }, { "cache-control": "no-store" });
    }
    // Hide the record in the customer console only; do not mark arkDeleted so API history stays intact.
    task.customerHiddenAt = now();
    task.updatedAt = now();
    await saveStore(store);
    return send(res, 200, { ok: true, action: "deleted" }, { "cache-control": "no-store" });
  }

  if (pathname === "/api/customer/me" && req.method === "GET") {
    await refreshGatewayBalances(store, [user]);
    const availableModels = await listCustomerAvailableModels(store);
    // 返回订单时剥离 payForm(支付表单 HTML 很大且有时效,只在下单瞬间用,不落订单列表)
    const orders = store.orders
      .filter((order) => order.userId === user.id && !order.adminHiddenAt)
      .map(({ payForm, ...rest }) => rest);
    const usage = [
      ...store.usage.filter((item) => item.userId === user.id),
      ...mediaFailureUsageRows(store, user.id),
    ];
    return ok(res, {
      user: publicUser(user),
      plans: store.plans
        .filter((plan) => plan.status === "active")
        .map((plan) => ({
          ...plan,
          purchaseEligible: canPurchasePlan(store.orders, user.id, plan),
        })),
      orders,
      invoices: store.invoices.filter((invoice) => invoice.userId === user.id),
      invoiceTitles: Array.isArray(user.invoiceTitles) ? user.invoiceTitles : [],
      usage,
      quotaSummary: (() => { const q = buildPackageQuotaSummary(user, usage); return { ...q, totalCny: creditsToCny(q.total), usedCny: creditsToCny(q.used), remainingCny: creditsToCny(q.remaining) }; })(),
      settings: maskedSettings(store.meta),
      availableModels,
      apiKeyModels: listApiKeySelectableModels(),
      mediaEnabled: Boolean(getTotasMediaUpstream() || getModellandMediaUpstream()),
      mediaModels: seedanceConsoleModels(),
    });
  }

  // 客户删除自己的未支付订单(已支付订单保留作交易记录,不允许删)
  if (pathname.startsWith("/api/customer/orders/") && req.method === "DELETE") {
    if (activePlanPurchases.has(user.id)) {
      return bad(res, "套餐订单正在履约，不能删除", 409);
    }
    const orderId = decodeURIComponent(pathname.split("/").pop() || "");
    const order = store.orders.find((o) => o.id === orderId && o.userId === user.id);
    if (!order) return bad(res, "订单不存在", 404);
    if (order.status !== "pending") return bad(res, "只能删除未支付的订单");
    if (order.channel !== "wallet") {
      return bad(res, "外部支付订单需保留等待支付结果核对，不能删除", 409);
    }
    if (order.walletDebitedAt || order.packageCreditedAt) {
      return bad(res, "订单正在履约或等待恢复，不能删除", 409);
    }
    store.orders = store.orders.filter((o) => o.id !== orderId);
    audit(store, "billing", `${user.email} 删除未支付订单 ${orderId}(${order.planName || order.type},¥${order.amount})`);
    await saveStore(store);
    return ok(res, { ok: true });
  }

  if (pathname === "/api/customer/me" && req.method === "PATCH") {
    const body = await readBody(req);
    const name = String(body.name || "").trim();
    if (!name) return bad(res, "用户名称不能为空");
    if (name.length > 40) return bad(res, "用户名称过长（最多 40 个字符）");
    user.name = name;
    audit(store, "user", `用户 ${user.email} 更新个人资料`);
    await saveStore(store);
    return ok(res, { user: publicUser(user) });
  }

  if (pathname === "/api/customer/support/knowledge" && req.method === "GET") {
    const activeEntries = store.supportPublishedKnowledge
      .filter((entry) => entry.visibility === "customer")
      .sort((left, right) => Number(right.priority || 0) - Number(left.priority || 0))
      .map(publicSupportKnowledgeEntry);
    const quickEntries = activeEntries.filter((entry) => entry.quick);
    return send(res, 200, {
      version: store.supportKnowledgeVersion,
      entries: activeEntries,
      quickQuestions: (quickEntries.length ? quickEntries : activeEntries.slice(0, 4))
        .slice(0, 6)
        .map((entry) => entry.question),
    }, { "cache-control": "no-store" });
  }

  if (pathname === "/api/customer/support/unmatched" && req.method === "POST") {
    if (!enforceRateLimit(req, res, supportFeedbackRateLimiter, `unmatched:${user.id}`)) return;
    const body = await readBody(req);
    if (supportAccountQueryType(body.question)) return ok(res, { recorded: false });
    const question = redactSupportUnmatchedQuestion(body.question);
    if (question.length < 2) return bad(res, "问题内容过短");
    const normalized = question.toLowerCase().replace(/[\s，。？！、,.?!:：；;"'“”‘’（）()【】\[\]]+/g, "").slice(0, 1000);
    let item = store.supportUnmatchedQuestions.find((row) => row.normalized === normalized && row.status === "open");
    if (item) {
      item.count = Math.min(100000, Number(item.count || 0) + 1);
      item.lastAskedAt = now();
      item.question = question;
    } else {
      item = normalizeSupportUnmatchedQuestion({ id: id("support_unmatched"), question, normalized, count: 1, firstAskedAt: now(), lastAskedAt: now() });
      store.supportUnmatchedQuestions.push(item);
    }
    if (store.supportUnmatchedQuestions.length > 5000) store.supportUnmatchedQuestions = store.supportUnmatchedQuestions.slice(-5000);
    await saveStore(store);
    return ok(res, { recorded: true });
  }

  if (pathname === "/api/customer/support/tickets" && req.method === "GET") {
    const tickets = store.supportTickets
      .filter((item) => item.userId === user.id)
      .slice(-20)
      .reverse()
      .map((item) => ({
        id: item.id,
        ticketNo: item.ticketNo,
        category: item.category,
        message: item.message,
        status: item.status,
        priority: item.priority || "normal",
        resolution: item.resolution || "",
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      }));
    return ok(res, { tickets });
  }

  if (pathname === "/api/customer/support/account-query" && req.method === "POST") {
    if (!enforceRateLimit(req, res, supportAccountRateLimiter, user.id)) return;
    const body = await readBody(req);
    const question = String(body.question || "").trim().slice(0, 1000);
    if (!question) return bad(res, "请填写需要查询的问题");
    await refreshGatewayBalances(store, [user]);
    const snapshot = buildSupportAccountSnapshot(user, {
      usage: store.usage.filter((item) => item.userId === user.id),
      orders: store.orders.filter((item) => item.userId === user.id),
      invoices: store.invoices.filter((item) => item.userId === user.id),
    });
    const result = answerSupportAccountQuestion(question, snapshot);
    if (result) {
      audit(store, "support", `${user.email} 客服账户查询 ${result.id}`);
      await saveStore(store);
    }
    return send(res, 200, {
      matched: Boolean(result),
      result,
    }, { "cache-control": "no-store" });
  }

  if ((pathname === "/api/customer/support/feedback" || pathname === "/api/customer/support-feedback") && req.method === "POST") {
    if (!enforceRateLimit(req, res, supportFeedbackRateLimiter, user.id)) return;
    const feedback = normalizeSupportFeedbackInput(await readBody(req));
    const item = {
      id: id("support_feedback"),
      userId: user.id,
      ...feedback,
      createdAt: now(),
    };
    store.supportFeedback.push(item);
    if (store.supportFeedback.length > 10000) store.supportFeedback = store.supportFeedback.slice(-10000);
    await saveStore(store);
    return ok(res, { ok: true });
  }

  if (pathname === "/api/customer/support/tickets" && req.method === "POST") {
    if (!enforceRateLimit(req, res, supportTicketRateLimiter, user.id)) return;
    const input = normalizeSupportTicketInput(await readBody(req));
    const ticket = {
      id: id("support_ticket"),
      ticketNo: `YB${Date.now().toString(36).toUpperCase()}`,
      userId: user.id,
      userEmail: user.email,
      userName: user.name || "",
      ...input,
      status: "open",
      priority: "normal",
      assignee: "",
      adminNote: "",
      resolution: "",
      createdAt: now(),
      updatedAt: now(),
    };
    store.supportTickets.push(ticket);
    audit(store, "support", `${user.email} 提交客服工单 ${ticket.ticketNo}`);
    await saveStore(store);
    return ok(res, {
      ticket: {
        id: ticket.id,
        ticketNo: ticket.ticketNo,
        category: ticket.category,
        status: ticket.status,
        createdAt: ticket.createdAt,
      },
    });
  }

  // ===== 发票抬头记忆(CRUD,挂在 user.invoiceTitles[]) =====
  if (pathname === "/api/customer/invoice-titles" && req.method === "GET") {
    return ok(res, { titles: Array.isArray(user.invoiceTitles) ? user.invoiceTitles : [] });
  }

  if (pathname === "/api/customer/invoice-titles" && req.method === "POST") {
    const body = await readBody(req);
    const kind = String(body.kind || "enterprise") === "personal" ? "personal" : "enterprise";
    const title = String(body.title || "").trim();
    if (!title) return bad(res, "抬头名称不能为空");
    const taxNo = String(body.taxNo || "").trim();
    if (!isValidTaxNo(taxNo, kind)) return bad(res, "单位抬头的税号需为 18 位统一社会信用代码");
    user.invoiceTitles ||= [];
    const t = {
      id: id("title"),
      kind,
      title,
      taxNo,
      phone: String(body.phone || "").trim(),
      address: String(body.address || "").trim(),
      bankName: String(body.bankName || "").trim(),
      bankAccount: String(body.bankAccount || "").trim(),
      isDefault: Boolean(body.isDefault),
      createdAt: now(),
    };
    if (t.isDefault) user.invoiceTitles.forEach((it) => (it.isDefault = false));
    user.invoiceTitles.unshift(t);
    audit(store, "invoice", `${user.email} 新增发票抬头 ${t.title}`);
    await saveStore(store);
    return ok(res, { titles: user.invoiceTitles });
  }

  if (pathname.startsWith("/api/customer/invoice-titles/") && req.method === "PUT") {
    const tid = decodeURIComponent(pathname.split("/").at(-1));
    user.invoiceTitles ||= [];
    const t = user.invoiceTitles.find((it) => it.id === tid);
    if (!t) return bad(res, "抬头不存在", 404);
    const body = await readBody(req);
    if (body.kind !== undefined) t.kind = body.kind === "personal" ? "personal" : "enterprise";
    if (body.title !== undefined) t.title = String(body.title).trim();
    if (body.taxNo !== undefined) {
      t.taxNo = String(body.taxNo).trim();
      if (!isValidTaxNo(t.taxNo, t.kind)) return bad(res, "单位抬头的税号需为 18 位统一社会信用代码");
    }
    if (body.phone !== undefined) t.phone = String(body.phone).trim();
    if (body.address !== undefined) t.address = String(body.address).trim();
    if (body.bankName !== undefined) t.bankName = String(body.bankName).trim();
    if (body.bankAccount !== undefined) t.bankAccount = String(body.bankAccount).trim();
    if (body.isDefault === true) user.invoiceTitles.forEach((it) => (it.isDefault = it.id === t.id));
    audit(store, "invoice", `${user.email} 更新发票抬头 ${t.title}`);
    await saveStore(store);
    return ok(res, { titles: user.invoiceTitles });
  }

  if (pathname.startsWith("/api/customer/invoice-titles/") && req.method === "DELETE") {
    const tid = decodeURIComponent(pathname.split("/").at(-1));
    user.invoiceTitles ||= [];
    const idx = user.invoiceTitles.findIndex((it) => it.id === tid);
    if (idx === -1) return bad(res, "抬头不存在", 404);
    const [t] = user.invoiceTitles.splice(idx, 1);
    audit(store, "invoice", `${user.email} 删除发票抬头 ${t.title}`);
    await saveStore(store);
    return ok(res, { titles: user.invoiceTitles });
  }

  if (pathname === "/api/customer/orders" && req.method === "POST") {
    pathname = "/api/customer/purchases";
  }

  if (pathname === "/api/customer/orders" && req.method === "POST") {
    const body = await readBody(req);
    const plan = store.plans.find((item) => item.id === body.planId && item.status === "active");
    if (!plan) return bad(res, "Plan not found", 404);
    const epay = store.meta.payment?.epay || {};
    const useEpay = false; // 易支付已弃用,统一走支付宝官方直连(保留代码作备用通道)
    const alipay = store.meta.payment?.alipay || {};
    const useAlipay = alipay.enabled && alipay.appId && alipay.appPrivateKey && alipay.alipayPublicKey && body.payType === "alipay";
    const order = {
      id: createNumericOrderId(),
      userId: user.id,
      userEmail: user.email,
      planId: plan.id,
      planName: plan.name,
      type: "plan_recharge",
      channel: useAlipay ? "alipay" : useEpay ? "epay" : "manual_review",
      amount: Number(plan.price || 0),
      credits: Number(plan.credits || 0),
      status: "pending",
      note: String(body.note || ""),
      createdAt: now(),
      paidAt: null,
      outTradeNo: null,
      tradeNo: null,
      payUrl: null,
      payForm: null,  // 支付宝电脑网站支付返回的是自动提交表单 HTML
    };
    let payUrl = null;
    let payForm = null;
    if (useAlipay) {
      order.outTradeNo = order.id;
      try {
        payForm = await createPagePay(alipay, {
          outTradeNo: order.outTradeNo,
          subject: `${store.meta.appName || "充值"}-${plan.name}`,
          amount: Number(plan.price || 0),
          notifyUrl: alipay.notifyUrl || undefined,
          returnUrl: alipay.returnUrl || undefined,
        });
        order.payForm = payForm;
      } catch (err) {
        console.log(`[order] 支付宝下单失败,回退人工审核: ${err.message}`);
        order.channel = "manual_review";
      }
    } else if (useEpay) {
      order.outTradeNo = order.id;
      payUrl = epayBuildPayUrl(epay, {
        outTradeNo: order.outTradeNo,
        name: `${store.meta.appName || "充值"}-${plan.name}`,
        money: Number(plan.price || 0).toFixed(2),
      });
      order.payUrl = payUrl;
    }
    store.orders.unshift(order);
    audit(store, "billing", `${user.email} 创建充值订单 ${plan.name}(${order.channel})`);
    await saveStore(store);
    return ok(res, { order, payUrl, payForm });
  }

  if (pathname === "/api/customer/purchases" && req.method === "POST") {
    return bad(res, "套餐已下线，请直接充值余额", 410);
  }

  if (pathname === "/api/customer/purchases" && req.method === "POST") {
    if (activePlanPurchases.has(user.id)) return bad(res, "套餐购买正在处理中，请勿重复提交", 409);
    activePlanPurchases.add(user.id);
    try {
      const body = await readBody(req);
      const plan = store.plans.find((item) => item.id === body.planId);
      if (!plan) return bad(res, "Plan not found", 404);
      const purchaseRequestId = String(body.requestId || "").trim().slice(0, 120);
      const requestOrder = purchaseRequestId
        ? store.orders.find((item) => (
          item.userId === user.id
          && item.purchaseRequestId === purchaseRequestId
        ))
        : null;
      if (requestOrder && requestOrder.planId !== plan.id) {
        return bad(res, "Request id was already used for a different purchase", 409);
      }
      if (requestOrder?.status === "paid") {
        return ok(res, { order: requestOrder, user: publicUser(user) });
      }
      if (requestOrder && requestOrder.status !== "pending") {
        return bad(res, `Purchase cannot be resumed from ${requestOrder.status}`, 409);
      }
      let order = requestOrder || store.orders.find((item) => (
        item.userId === user.id
        && item.planId === plan.id
        && item.channel === "wallet"
        && item.status === "pending"
      ));
      if (!order && plan.status !== "active") return bad(res, "Plan not found", 404);
      if (!order && !canPurchasePlan(store.orders, user.id, plan)) {
        return bad(res, "体验单每个账号仅限购买一次", 409);
      }
      let billing;
      try {
        billing = normalizePurchaseBilling({
          amount: order?.amount ?? plan.price,
          credits: order?.credits ?? plan.credits,
        });
      } catch (error) {
        return bad(res, error.message, 400);
      }
      const { amount, credits } = billing;
      if (!order) {
        if (Number(user.walletBalance || 0) < amount) return bad(res, "余额不足，请先充值", 402);
        order = {
          id: createNumericOrderId(),
          userId: user.id,
          userEmail: user.email,
          planId: plan.id,
          planName: plan.name,
          planCode: plan.code,
          type: "plan_purchase",
          channel: "wallet",
          amount,
          credits,
          status: "pending",
          purchaseRequestId: purchaseRequestId || null,
          note: String(body.note || ""),
          createdAt: now(),
          paidAt: null,
          walletDebitedAt: null,
          packageCreditedAt: null,
          outTradeNo: null,
          tradeNo: null,
          payUrl: null,
        };
        store.orders.unshift(order);
        await saveStore(store);
      }

      if (!order.walletDebitedAt) {
        if (Number(user.walletBalance || 0) < amount) return bad(res, "余额不足，请先充值", 402);
        const previousWalletBalance = Number(user.walletBalance || 0);
        user.walletBalance = previousWalletBalance - amount;
        order.walletDebitedAt = now();
        try {
          await saveStore(store);
        } catch (error) {
          user.walletBalance = previousWalletBalance;
          order.walletDebitedAt = null;
          throw error;
        }
      }

      const previousPackageCredits = Number(user.packageCredits || 0);
      const previousTotalPurchase = Number(user.totalPurchase || 0);
      const previousUsedCredits = Number(user.usedCredits || 0);
      await syncGatewayQuota(user, credits, {
        kind: "package_credit",
        operationId: `order:${order.id}:credit`,
      });
      if (!order.packageCreditedAt) {
        user.packageCredits = previousPackageCredits + credits;
        user.totalPurchase = previousTotalPurchase + amount;
        user.usedCredits = buildPackageQuotaSummary(user).used;
      }
      order.packageCreditedAt ||= now();
      order.status = "paid";
      order.paidAt ||= now();
      audit(store, "billing", `${user.email} 购买套餐 ${plan.name}`);
      try {
        await saveStore(store);
      } catch (error) {
        user.packageCredits = previousPackageCredits;
        user.totalPurchase = previousTotalPurchase;
        user.usedCredits = previousUsedCredits;
        order.packageCreditedAt = null;
        order.status = "pending";
        order.paidAt = null;
        throw error;
      }
      return ok(res, { order, user: publicUser(user) });
    } finally {
      activePlanPurchases.delete(user.id);
    }
  }

  if (pathname === "/api/customer/recharges" && req.method === "POST") {
    const body = await readBody(req);
    let amount;
    try {
      amount = normalizeRechargeAmount(body.amount);
    } catch {
      return bad(res, "充值金额必须大于 0，且最多保留两位小数");
    }
    const payType = String(body.payType || "alipay");
    const alipay = store.meta.payment?.alipay || {};
    const wechat = store.meta.payment?.wechat || {};
    const channel = payType === "wechat" ? "wechat" : "alipay";
    // 按通道校验配置是否齐全
    if (channel === "wechat") {
      if (!wechat.enabled || !wechat.appId || !wechat.mchId || !wechat.apiV3Key || !wechat.serialNo || !wechat.privateKey)
        return bad(res, "微信支付暂未开通，请联系管理员配置");
    } else {
      if (!alipay.appId || !alipay.appPrivateKey || !alipay.alipayPublicKey)
        return bad(res, "在线支付暂未开通，请联系管理员配置支付宝");
    }
    const order = {
      id: createNumericOrderId(),
      userId: user.id,
      userEmail: user.email,
      planId: null,
      planName: "余额充值",
      type: "wallet_recharge",
      channel,
      amount: Math.round(amount * 100) / 100,
      credits: 0,
      status: "pending",
      note: String(body.note || ""),
      createdAt: now(),
      paidAt: null,
      outTradeNo: null,
      tradeNo: null,
      payUrl: null,
      payForm: null,
      codeUrl: null,  // 微信 Native 支付二维码链接
    };
    order.outTradeNo = order.id;
    let payForm = null;
    let codeUrl = null;
    try {
      if (channel === "wechat") {
        codeUrl = await createNativePay(wechat, {
          outTradeNo: order.outTradeNo,
          description: `${store.meta.appName || "充值"}-余额充值`,
          amount: Number(order.amount || 0),
          notifyUrl: wechat.notifyUrl || undefined,
        });
        order.codeUrl = codeUrl;
      } else {
        payForm = await createPagePay(alipay, {
          outTradeNo: order.outTradeNo,
          subject: `${store.meta.appName || "充值"}-余额充值`,
          amount: Number(order.amount || 0),
          notifyUrl: alipay.notifyUrl || undefined,
          returnUrl: alipay.returnUrl || undefined,
        });
        order.payForm = payForm;
      }
    } catch (err) {
      console.log(`[recharge] ${channel} 下单失败: ${err.message}`);
      audit(store, "payment", `${user.email} 充值下单失败 ¥${order.amount}(${channel}): ${err.message}`);
      await saveStore(store);
      return bad(res, `${channel === "wechat" ? "微信" : "支付宝"}下单失败：${err.message}`);
    }
    store.orders.unshift(order);
    audit(store, "billing", `${user.email} 创建余额充值订单 ¥${order.amount}(${channel})`);
    await saveStore(store);
    return ok(res, { order, payUrl: null, payForm, codeUrl });
  }

  // 微信支付主动查单(前端轮询):查微信支付状态,已支付则幂等入账。
  // 用途:异步回调偶发延迟/失败时,前端扫完码后轮询此接口兜底入账。
  // 成功时附带最新余额,便于扫码页立刻刷新用户可见余额。
  if (pathname.startsWith("/api/customer/orders/") && pathname.endsWith("/pay-status") && req.method === "GET") {
    const orderId = pathname.split("/")[4];
    const order = store.orders.find((item) => item.id === orderId && item.userId === user.id);
    if (!order) return bad(res, "订单不存在", 404);
    const paidBalancePayload = async () => {
      try { await refreshGatewayBalances(store, [user]); } catch { /* 网关刷新失败不阻断已入账结果 */ }
      return {
        paid: true,
        status: "paid",
        balance: Number(user.balance || 0),
        balanceCny: creditsToCny(user.balance),
        user: publicUser(user),
      };
    };
    if (order.status === "paid") return ok(res, await paidBalancePayload());
    // 非微信订单不查单(支付宝靠异步回调,这里直接返回 pending)
    if (order.channel !== "wechat" || !order.outTradeNo) return ok(res, { paid: false, status: order.status });
    const wechat = store.meta.payment?.wechat || {};
    try {
      const result = await queryByOutTradeNo(wechat, order.outTradeNo);
      if (result && result.trade_state === "SUCCESS") {
        // 金额校验(微信金额单位是分)
        const fen = Number(result.amount?.total || 0);
        const expect = Math.round(Number(order.amount) * 100);
        if (fen === expect) {
          order.tradeNo = result.transaction_id || order.tradeNo;
          await fulfillOrder(store, order);
          audit(store, "payment", `微信轮询入账 order=${order.id} ¥${order.amount} trade=${order.tradeNo}`);
          await saveStore(store);
          return ok(res, await paidBalancePayload());
        }
      }
    } catch (e) {
      console.log(`[wechat-query] 查单失败 order=${order.id}: ${e.message}`);
    }
    return ok(res, { paid: false, status: order.status });
  }

  if (pathname === "/api/customer/invoices" && req.method === "POST") {
    const body = await readBody(req);
    // 兼容单 orderId(老)与多 orderIds[](月结合并)
    const wantIds = Array.isArray(body.orderIds) && body.orderIds.length
      ? body.orderIds
      : body.orderId
        ? [body.orderId]
        : [];
    let picked;
    try {
      picked = pickInvoiceOrders(store, user.id, wantIds);
    } catch (e) {
      return bad(res, e.message || "订单不可开票");
    }
    const orderIds = picked.map((o) => o.id);
    const orderNames = picked.map((o) => o.planName || o.type || o.id);
    const amount = sumOrderAmount(picked);
    const consolidated = orderIds.length > 1;

    // 抬头:可指定 titleId 取已存抬头(字段未传则回退用已存值),或现场填
    let kind = String(body.kind || "enterprise");
    let title = String(body.title || "").trim();
    let taxNo = String(body.taxNo || "").trim();
    let phone = String(body.phone || "").trim();
    let address = String(body.address || "").trim();
    let bankName = String(body.bankName || "").trim();
    let bankAccount = String(body.bankAccount || "").trim();
    if (body.titleId) {
      const t = (user.invoiceTitles || []).find((it) => it.id === body.titleId);
      if (t) {
        kind = t.kind || kind;
        title = title || t.title;
        taxNo = taxNo || t.taxNo;
        phone = phone || t.phone;
        address = address || t.address;
        bankName = bankName || t.bankName;
        bankAccount = bankAccount || t.bankAccount;
      }
    }
    const email = String(body.email || user.email || "").trim();
    if (!title) return bad(res, "发票抬头不能为空");
    if (!email) return bad(res, "接收邮箱不能为空");
    if (!isValidTaxNo(taxNo, kind)) return bad(res, "单位抬头的税号需为 18 位统一社会信用代码");

    const invoice = {
      id: id("invoice"),
      orderIds,
      orderId: orderIds[0] ?? null,
      userId: user.id,
      userEmail: user.email,
      amount,
      orderNames,
      orderName: orderNames[0] || "",
      consolidated,
      type: String(body.type || "vat_normal"),
      kind,
      title,
      taxNo,
      email,
      phone,
      address,
      bankName,
      bankAccount,
      note: String(body.note || "").trim(),
      status: "pending",
      invoiceNo: "",
      invoiceUrl: "",
      adminNote: "",
      approvedAt: null,
      approvedBy: "",
      createdAt: now(),
      handledAt: null,
    };
    store.invoices.unshift(invoice);
    audit(store, "invoice", `${user.email} 申请发票 ¥${amount}(${orderIds.length} 单)`);
    await saveStore(store);
    // 邮件:客户受理确认 + 管理员新申请提醒(SMTP 未配静默跳过)
    const appName = store.meta.appName || APP_NAME;
    await trySendMail(store, email, `【${appName}】发票申请已受理`,
      `<p>您的发票申请已提交,金额 ¥${amount}${consolidated ? `(含 ${orderIds.length} 笔订单)` : ""},抬头:${title}。</p><p>我们将在审核并开具后,把发票号和 PDF 链接发到此邮箱。</p>`);
    if (ADMIN_EMAIL && ADMIN_EMAIL !== "admin@local") {
      await trySendMail(store, ADMIN_EMAIL, `【${appName}】新发票申请`,
        `<p>${user.email} 申请发票 ¥${amount}(${orderIds.length} 单),抬头:${title}。请到后台审核。</p>`);
    }
    return ok(res, invoice);
  }

  // ===== 智能体(用户端:只看 published,脱敏 systemPrompt) =====
  if (pathname === "/api/customer/agents" && req.method === "GET") {
    const published = store.agents.filter((a) => a.status === "published").map(publicAgent);
    return ok(res, { agents: published });
  }
  if (pathname.startsWith("/api/customer/agents/") && req.method === "GET") {
    const agentId = pathname.split("/").pop();
    const agent = store.agents.find((a) => a.id === agentId && a.status === "published");
    if (!agent) return bad(res, "智能体不存在或已下线", 404);
    return ok(res, publicAgent(agent));
  }

  if (pathname === "/api/customer/api-keys" && req.method === "POST") {
    const body = await readBody(req);
    const keyName = String(body.name || "API Key");
    const rawModelLimits = Array.isArray(body.modelLimits)
      ? body.modelLimits.map(String).filter(Boolean)
      : String(body.modelLimits || "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
    // 存公开 id，totas/ 别名归一，避免下拉/展示重复
    const modelLimits = [...new Set(rawModelLimits.map(normalizeSeedanceModelId).filter(Boolean))];
    const { rawKey, gatewayTokenId } = await createGatewayToken(user, keyName, modelLimits);
    const item = {
      id: id("key"),
      name: keyName,
      prefix: rawKey.slice(0, 12),
      keyHash: sha256(rawKey),
      gatewayTokenId,
      modelLimits,
      status: "active",
      createdAt: now(),
      lastUsedAt: null,
    };
    user.apiKeys.unshift(item);
    audit(store, "key", `${user.email} 创建 API Key ${item.name}`);
    await saveStore(store);
    return ok(res, { key: rawKey, item: publicUser(user).apiKeys[0] });
  }

  if (pathname.startsWith("/api/customer/api-keys/") && req.method === "DELETE") {
    const keyId = pathname.split("/").at(-1);
    const keyIndex = user.apiKeys.findIndex((item) => item.id === keyId);
    const key = user.apiKeys[keyIndex];
    if (!key) return bad(res, "Key not found", 404);
    user.apiKeys.splice(keyIndex, 1);
    await deleteGatewayToken(user, key.gatewayTokenId);
    audit(store, "key", `${user.email} 删除 API Key ${key.name}`);
    await saveStore(store);
    return ok(res, publicUser(user));
  }

  if (pathname === "/api/customer/artifacts" && req.method === "GET") {
    const artifacts = store.userArtifacts
      .filter((item) => item.userId === user.id)
      .slice(-100)
      .reverse()
      .map(({ content, ...item }) => item);
    return ok(res, { artifacts });
  }

  if (pathname.startsWith("/api/customer/artifacts/") && pathname.endsWith("/download") && req.method === "GET") {
    const artifactId = pathname.split("/").at(-2);
    const item = store.userArtifacts.find((entry) => entry.id === artifactId && entry.userId === user.id);
    if (!item) return bad(res, "产物不存在", 404);
    const rate = artifactRateLimiter.consume(`${user.id}:download`);
    if (!rate.allowed) {
      return send(res, 429, { error: "文件生成请求过于频繁，请稍后再试" }, { "retry-after": String(rate.retryAfterSeconds) });
    }
    if (activeArtifactJobs.has(user.id)) return bad(res, "已有文件生成任务正在处理", 429);
    activeArtifactJobs.add(user.id);
    try {
      const artifact = await generateArtifact(item.type, normalizeArtifactInput({ title: item.title, content: item.content }), { appName: store.meta.appName || APP_NAME });
      return sendDownload(res, artifact.buffer, artifact.mimeType, `${item.title}.${artifact.extension}`, { "x-yby-artifact-id": item.id });
    } catch (error) {
      return bad(res, error.message || "文件生成失败", 400);
    } finally {
      activeArtifactJobs.delete(user.id);
    }
  }

  if (pathname.startsWith("/api/customer/artifacts/") && req.method === "POST") {
    const type = pathname.split("/").at(-1);
    const rate = artifactRateLimiter.consume(`${user.id}:create`);
    if (!rate.allowed) {
      return send(res, 429, { error: "文件生成请求过于频繁，请稍后再试" }, { "retry-after": String(rate.retryAfterSeconds) });
    }
    if (activeArtifactJobs.has(user.id)) return bad(res, "已有文件生成任务正在处理", 429);
    activeArtifactJobs.add(user.id);
    let previousArtifacts = null;
    try {
      const body = await readBody(req);
      const input = normalizeArtifactInput(body);
      const baseName = input.title.replace(/[\\/:*?"<>|]/g, "").trim().slice(0, 48) || "AI生成内容";
      const artifactId = id("artifact");
      const record = { id: artifactId, userId: user.id, type, title: baseName, content: input.content, createdAt: now() };
      const nextArtifacts = appendUserArtifact(store.userArtifacts, record);
      const artifact = await generateArtifact(type, input, { appName: store.meta.appName || APP_NAME });
      previousArtifacts = store.userArtifacts;
      store.userArtifacts = nextArtifacts;
      await saveStore(store);
      previousArtifacts = null;
      console.log(`[artifact] user=${user.id} type=${type} bytes=${artifact.buffer.length}`);
      return sendDownload(res, artifact.buffer, artifact.mimeType, `${baseName}.${artifact.extension}`, { "x-yby-artifact-id": artifactId });
    } catch (error) {
      if (previousArtifacts) store.userArtifacts = previousArtifacts;
      console.log(`[artifact] 生成失败 type=${type}: ${error.message}`);
      return bad(res, error.message || "文件生成失败", Number(error.status) || 400);
    } finally {
      activeArtifactJobs.delete(user.id);
    }
  }

  if (pathname === "/api/customer/chat" && req.method === "POST") {
    const body = await readBody(req);
    const taskMode = normalizeChatTaskMode(body.taskMode);
    // 模型名兼容映射：旧会话可能存了已废弃的模型名，自动迁移到当前有效名
    const rawModel = String(body.model || "").trim();
    let model = rawModel;
    console.log(`[chat] 请求 model=${model} msgs=${Array.isArray(body.messages) ? body.messages.length : 0}`);
    if (!model) return bad(res, "Model is required");
    if (isRetiredCustomerChatModel(model)) {
      return bad(res, "该对话模型已下线，请改用 Seedance 视频 API 或联系管理员", 410);
    }
    // 单用户并发上限:最多 3 个对话同时进行,与前端对齐
    const active = userActiveChats.get(user.id) || new Set();
    if (active.size >= MAX_CONCURRENT_CHATS) {
      return bad(res, "最多同时进行 3 个对话，请先等其中一个完成或暂停", 429);
    }
    const chatReqId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    active.add(chatReqId);
    userActiveChats.set(user.id, active);
    // 请求结束(正常/异常/客户端断开)时清理在途计数
    let chatSlotReleased = false;
    const releaseChatSlot = () => {
      if (chatSlotReleased) return;
      chatSlotReleased = true;
      const set = userActiveChats.get(user.id);
      if (set) { set.delete(chatReqId); if (!set.size) userActiveChats.delete(user.id); }
    };
    req.on("close", releaseChatSlot);
    res.on("finish", releaseChatSlot);
    // 智能体:如果 body.agentId,查 store.agents 注入 systemPrompt + 可能覆盖 model
    const activeAgent = body.agentId ? store.agents.find((a) => a.id === body.agentId && a.status === "published") : null;
    if (activeAgent && activeAgent.model) model = activeAgent.model; // 智能体指定模型优先
    // 模型可用性校验:与模型广场/对话下拉一致,包含 upstreamModels(七牛云直连的模型
    // 当前没有对客户开放对话模型；New API 中残留的历史渠道不能继续被调用。
    const availableModels = await listCustomerAvailableModels(store);
    if (!availableModels.includes(model)) {
      return bad(res, "Selected model is not available", 400);
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (!messages.length) return bad(res, "Messages are required");

    const directUpstream = getDirectChatUpstream();

    // 时间感知:永远注入当前北京时间(+星期);联网搜索时再叠搜索结果
    // 智能体 systemPrompt 放在最前(作为角色设定)
    const sysParts = [`当前北京时间:${portalNowCN()}。`];
    if (activeAgent) {
      if (activeAgent.systemPrompt) sysParts.unshift(activeAgent.systemPrompt);
      activeAgent.usageCount = Number(activeAgent.usageCount || 0) + 1;
    }
    const taskPrompt = chatTaskSystemPrompt(taskMode);
    if (taskPrompt) sysParts.push(taskPrompt);
    try {
      const userQuery = latestUserText(messages);
      const needSearch = shouldWebSearch(userQuery);
      console.log(`[chat] 联网判断: query="${userQuery.slice(0, 40)}" needSearch=${needSearch}`);
      // Enabled agents search inside their own tool loop. Running this direct
      // branch as well would create a duplicate upstream search and charge.
      const agentWillUseTools = Boolean(activeAgent && activeAgent.enableTools !== false);
      if (needSearch && !agentWillUseTools) {
        const searchKey = await ensureChatApiKey(store, user);
        const webSearchResults = await runBillableWebSearch(
          store,
          user,
          searchKey,
          directUpstream,
          userQuery,
          `portal-search:${randomUUID()}`,
          model,
        );
        const searchContext = buildWebSearchContext(webSearchResults);
        if (searchContext) sysParts.push(searchContext);
      }
    } catch (err) {
      if ([402, 403, 503].includes(Number(err.status))) {
        return bad(res, err.message || "联网搜索计费暂不可用", Number(err.status));
      }
      console.log(`[chat] 联网搜索失败(跳过): ${err.message}`);
    }
    // 知识库 RAG 检索:智能体绑定了知识库时,查询相关片段注入 system prompt
    if (activeAgent?.knowledgeBaseId) {
      try {
        const kbQuery = latestUserText(messages);
        const pool = await db();
        const [kbRows] = await pool.execute(
          "SELECT chunk_idx, content, embedding FROM agent_kb_vectors WHERE kb_id = :id ORDER BY chunk_idx",
          { id: activeAgent.knowledgeBaseId }
        );
        if (kbRows.length) {
          const sfKey = process.env.SILICONFLOW_API_KEY;
          let kbResults = [];
          if (sfKey) {
            const [qVec] = await embedTexts([kbQuery], { apiKey: sfKey });
            const cands = kbRows.map((r) => ({ chunk: { idx: r.chunk_idx, content: r.content }, vector: r.embedding ? JSON.parse(r.embedding) : [] }));
            kbResults = retrieveTopK(qVec, cands);
          } else {
            kbResults = keywordRetrieve(kbQuery, kbRows.map((r) => ({ idx: r.chunk_idx, content: r.content })));
          }
          const ragCtx = buildRagContext(kbResults);
          if (ragCtx) {
            sysParts.push(ragCtx);
            console.log(`[chat] 知识库检索: ${kbResults.length} 块相关(sf=${Boolean(sfKey)})`);
          }
        }
      } catch (err) {
        console.log(`[chat] 知识库检索失败(跳过): ${err.message}`);
      }
    }

    // ===== 智能体工具调用分支 =====
    // 仅当:智能体存在 + 启用工具 + 查询疑似需要工具 时,走 agent loop(自带多轮工具调用)。
    // 命中工具 → 返回一次性结果(含 tool_trace);未命中或失败 → 返回 null,落回下方原流式路径。
    // 普通对话(无 agentId)完全不受影响。
    if (activeAgent && activeAgent.enableTools !== false) {
      const userQuery = latestUserText(messages);
      // 智能体模型请求也必须经过 New API，确保统一鉴权、计费和审计。
      let agentUpstream = null;
      let agentBillingKey = null;
      try {
        const ak = await ensureChatApiKey(store, user);
        const agentRawKey = await getGatewayTokenKey(user, ak.gatewayTokenId);
        if (agentRawKey) {
          await saveStore(store);
          agentUpstream = { url: "http://new-api:3000/v1/chat/completions", apiKey: agentRawKey };
          agentBillingKey = ak;
        }
      } catch (err) {
        console.log(`[chat] agent 上游解析失败(跳过工具): ${err.message}`);
      }

      if (agentUpstream) {
        const toolConfig = {
          qnaigcKey: QNAIGC_CHAT_API_KEY,
          qnaigcSearchUrl: directUpstream?.searchUrl || "https://api.qnaigc.com/v1/search/web",
          timezone: "Asia/Shanghai",
        };
        const agentResult = await maybeRunAgentTools({
          agent: activeAgent,
          userQuery,
          messages: trimChatMessages(messages),
          model,
          upstream: agentUpstream,
          toolConfig,
          billingScope: "portal-agent",
          conversationModel: model,
          billTool: async (input) => ({
            charge: publicToolCharge(await billPortalTool(store, user, agentBillingKey, input)),
          }),
          extraSysParts: sysParts,
        });
        if (agentResult) {
          console.log(`[chat] 走 agent 工具循环 model=${model} rounds=${agentResult._agent_meta?.rounds} tools=${agentResult.tool_trace?.length || 0}`);
          // 转成 SSE 帧(与前端解析兼容:先 content delta,再 [DONE])
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            "connection": "keep-alive",
            "x-yby-request-id": chatReqId,
            "x-yby-route": "gateway-auto",
          });
          res.write(`event: route\ndata: ${JSON.stringify({ requestId: chatReqId, model, routedVia: "统一网关自动路由", fallback: false })}\n\n`);
          const content = agentResult.choices?.[0]?.message?.content || "";
          // 把工具调用轨迹作为前置提示事件发给前端(前端可识别并渲染)
          if (Array.isArray(agentResult.tool_trace) && agentResult.tool_trace.length) {
            res.write(`event: tool_trace\ndata: ${JSON.stringify(agentResult.tool_trace)}\n\n`);
          }
          // 正文分块输出(给前端类似流式的体验)
          const CHUNK = 24;
          for (let i = 0; i < content.length; i += CHUNK) {
            const piece = content.slice(i, i + CHUNK);
            res.write(`data: ${JSON.stringify({
              id: agentResult.id,
              object: "chat.completion.chunk",
              created: agentResult.created,
              model: agentResult.model,
              choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
            })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({
            id: agentResult.id,
            object: "chat.completion.chunk",
            created: agentResult.created,
            model: agentResult.model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        // agentResult === null:查询不需要工具或工具循环失败,落回原流式路径
      }
    }
    // ===== 智能体工具调用分支结束 =====

    const nextMessages = [{ role: "system", content: sysParts.join("\n\n") }, ...trimChatMessages(messages)];

    const chatPayload = buildQiniuChatPayload(store.meta.qiniuChatDefaults, {
      model,
      messages: nextMessages,
      body,
    });
    // 支持 OpenAI 流式用量的渠道会在最后一帧回传真实 Token；不支持时由前端明确标注为估算值。
    if (chatPayload.stream !== false) {
      chatPayload.stream_options = { ...(chatPayload.stream_options || {}), include_usage: true };
    }

    // 所有网页端模型请求统一经过 New API。禁止失败后直连上游，否则会绕过
    // New API 的用户额度、分组优先级、渠道审计和计费。
    let upstreamResponse;
    const routedVia = "gateway";
    try {
      const key = await ensureChatApiKey(store, user);
      const rawKey = await getGatewayTokenKey(user, key.gatewayTokenId);
      if (!rawKey) return bad(res, "Gateway API key is unavailable", 503);
      await saveStore(store);
      upstreamResponse = await fetch("http://new-api:3000/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${rawKey}`,
        },
        body: JSON.stringify(chatPayload),
      });
      console.log(`[chat] 走 new-api 统一网关 model=${model} status=${upstreamResponse.status}`);
    } catch (err) {
      console.log(`[chat] New API 网关请求失败: ${err.message}`);
      return bad(res, "Model gateway unavailable", 503);
    }

    if (!upstreamResponse.ok) {
      const errText = await upstreamResponse.text().catch(() => "");
      let errMsg = `Upstream ${upstreamResponse.status}`;
      try {
        const errJson = JSON.parse(errText);
        errMsg = errJson.error?.message || errJson.message || errMsg;
      } catch {}
      console.log(`[chat] 上游错误 ${upstreamResponse.status}: ${errText.slice(0, 200)}`);
      return bad(res, errMsg, upstreamResponse.status);
    }
    console.log(`[chat] 上游响应 ok via=${routedVia} status=${upstreamResponse.status} ct=${upstreamResponse.headers.get("content-type")}`);

    // SSE 流式转发：逐块读取上游，以标准 SSE 格式输出给前端
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      "connection": "keep-alive",
      "x-yby-request-id": chatReqId,
      "x-yby-route": "gateway-auto",
    });
    res.write(`event: route\ndata: ${JSON.stringify({ requestId: chatReqId, model, routedVia, fallback: false })}\n\n`);

    const decoder = new TextDecoder();
    const reader = upstreamResponse.body.getReader();
    let buffer = "";
    let chunkCount = 0;

    try {
      while (true) {
        // stall 超时:180 秒没收到新数据就中止(与前端对齐)。
        // 七牛云偶发半开连接(连接在但不传数据)会让 reader.read() 永久 await,
        // 导致并发 slot 泄漏 → 后续请求被 429。超时后 break 释放 slot。
        let stallTimer;
        const stallGuard = new Promise((_, reject) => {
          stallTimer = setTimeout(() => reject(new Error("upstream stream stall")), 180000);
        });
        let readResult;
        try {
          readResult = await Promise.race([reader.read(), stallGuard]);
        } catch (e) {
          console.log(`[chat] 流式 stall/中断 via=${routedVia}: ${e.message}`);
          break;
        } finally {
          clearTimeout(stallTimer);
        }
        const { done, value } = readResult;
        if (done) break;
        chunkCount++;
        buffer += decoder.decode(value, { stream: true });

        // 上游可能在一个 chunk 里返回多行 SSE，按 \n\n 分割
        const parts = buffer.split("\n\n");
        // 最后一个片段可能不完整，保留到下次循环
        buffer = parts.pop();

        for (const part of parts) {
          const trimmed = part.trim();
          if (!trimmed) continue;
          if (trimmed === "data: [DONE]") {
            res.write("data: [DONE]\n\n");
            continue;
          }
          // 直接透传上游的 data: 行，保持 SSE 兼容
          if (trimmed.startsWith("data:")) {
            res.write(`${trimmed}\n\n`);
          }
        }
      }

      // 处理剩余 buffer（最后一个 chunk）
      if (buffer.trim()) {
        res.write(`${buffer.trim()}\n\n`);
      }
    } catch (err) {
      // 流中断时发送错误事件，前端可捕获
      res.write(`event: error\ndata: ${JSON.stringify({ error: err.message || "Stream interrupted" })}\n\n`);
    } finally {
      // 兜底释放并发 slot:res.on("finish") 在正常结束时已释放,
      // 但流式 stall/异常路径可能不触发 finish,这里确保 slot 不泄漏。
      releaseChatSlot();
      try { reader.releaseLock?.(); } catch {}
    }

    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  // 代码运行(Judge0 CE 公共 API,免费无需认证)
  if (pathname === "/api/customer/run-code" && req.method === "POST") {
    const body = await readBody(req);
    const language = String(body.language || "").trim().toLowerCase();
    const sourceCode = String(body.sourceCode || "");
    if (!language || !sourceCode) return bad(res, "language and sourceCode are required");
    const JUDGE0_LANGS = {
      python: 71, py: 71, python3: 71,
      javascript: 63, js: 63, node: 63,
      typescript: 74, ts: 74,
      c: 50, cpp: 54, "c++": 54,
      java: 62, go: 60, rust: 73, rs: 73,
      ruby: 72, rb: 72, php: 68,
      bash: 46, sh: 46, shell: 46,
      sql: 82, csharp: 51, "c#": 51, cs: 51,
      kotlin: 78, kt: 78, swift: 83, scala: 81,
    };
    const langId = JUDGE0_LANGS[language];
    if (!langId) return bad(res, `不支持的语言: ${language}`);
    try {
      const resp = await fetch("https://ce.judge0.com/submissions/?wait=true&fields=stdout,stderr,status,compile_output,message,time", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ language_id: langId, source_code: sourceCode }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) return bad(res, data.message || `Judge0 ${resp.status}`, 502);
      return ok(res, data);
    } catch (err) {
      return bad(res, err.message || "代码执行服务请求失败", 502);
    }
  }

  return bad(res, "Not found", 404);
}

// ===== Ark 兼容视频任务 API（盈倍云 API Key 鉴权 → Totas Seedance）=====
// POST /api/v3/contents/generations/tasks       创建任务（返回盈倍云任务 ID）
// GET  /api/v3/contents/generations/tasks       列出当前账号视频任务
// GET  /api/v3/contents/generations/tasks/{id}  查询任务（Ark 响应结构）
// DELETE /api/v3/contents/generations/tasks/{id} 取消或删除带日期模型任务（画质增强版仍 405）
// 任务 ID 为盈倍云自己的 media_ ID，通道侧任务 ID 只保存在 task.providerId，不对外暴露。
const ARK_TASKS_PATH = "/api/v3/contents/generations/tasks";
// 计费与 Totas 对齐（同价不加价）：Totas 模型目录价，单位 元/百万 tokens。
// 档位：无视频输入 480p/720p=std、1080p=hd；含视频输入（content 中有 video_url）用 videoInput 档。
// 依据：Totas 模型目录（2026-10 测试报告记录），并经实测 usage×单价 与 Totas 扣款一致
// （2.0-adv 40594 tokens≈¥1.87，2.5-adv 38830 tokens≈¥2.72）。
const ARK_SEEDANCE_MODELS = Object.freeze({
  "doubao-seedance-2.0": {
    id: "totas/doubao-seedance-2.0", provider: "totas", upstreamModel: "doubao-seedance-2.0",
    label: "Seedance 2.0", maxDuration: 15, resolutions: ["480p", "720p", "1080p"],
    priceCnyPerMTokens: { std: 46, hd: 51, videoInputStd: 28, videoInputHd: 31 },
  },
  "doubao-seedance-2.0-adv": {
    id: "totas/doubao-seedance-2.0-adv", provider: "totas", upstreamModel: "doubao-seedance-2.0-adv",
    label: "Seedance 2.0 画质增强版", maxDuration: 15, resolutions: ["480p", "720p", "1080p"],
    priceCnyPerMTokens: { std: 46, hd: 51, videoInputStd: 28, videoInputHd: 31 },
  },
  "doubao-seedance-2.5-adv": {
    id: "totas/doubao-seedance-2.5-adv", provider: "totas", upstreamModel: "doubao-seedance-2.5-adv",
    label: "Seedance 2.5 画质增强版", maxDuration: 30, resolutions: ["480p", "720p", "1080p"],
    priceCnyPerMTokens: { std: 70, hd: 77, videoInputStd: 42, videoInputHd: 46 },
  },
  // Official channel: customer-facing IDs are the dated public IDs (no totas/ prefix).
  "doubao-seedance-2-0-260128": {
    id: "doubao-seedance-2-0-260128", provider: "official", upstreamModel: "doubao-seedance-2-0-260128",
    label: "Seedance 2.0", maxDuration: 15, resolutions: ["480p", "720p", "1080p", "4k"],
    maxContentItems: 16,
    priceCnyPerMTokens: { std: 46, hd: 51, uhd: 26, videoInputStd: 28, videoInputHd: 31, videoInputUhd: 16 },
  },
  "doubao-seedance-2-0-fast-260128": {
    id: "doubao-seedance-2-0-fast-260128", provider: "official", upstreamModel: "doubao-seedance-2-0-fast-260128",
    label: "Seedance 2.0 Fast", maxDuration: 15, resolutions: ["480p", "720p"],
    maxContentItems: 16,
    priceCnyPerMTokens: { std: 37, videoInputStd: 22 },
  },
  "doubao-seedance-2-0-mini-260615": {
    id: "doubao-seedance-2-0-mini-260615", provider: "official", upstreamModel: "doubao-seedance-2-0-mini-260615",
    label: "Seedance 2.0 Mini", maxDuration: 15, resolutions: ["480p", "720p"],
    maxContentItems: 16,
    priceCnyPerMTokens: { std: 23, videoInputStd: 14 },
  },
  "doubao-seedance-2-5-260628": {
    id: "doubao-seedance-2-5-260628", provider: "official", upstreamModel: "doubao-seedance-2-5-260628",
    label: "Seedance 2.5", maxDuration: 30, resolutions: ["480p", "720p", "1080p"],
    maxContentItems: 51,
    priceCnyPerMTokens: { std: 70, hd: 77, videoInputStd: 42, videoInputHd: 46 },
  },
});
// 冻结额度用的每秒 token 上限（宁多勿少）：官方公式 宽×高×24fps÷1024 按 21:9 最宽画幅取整再上浮；
// 实测 480p/720p 约 10,150 tokens/秒。含视频输入时再 ×2 预留输入 token。
// 4k：21:9 @2160p ≈ 255,150 tokens/秒，取 300,000 作为保守冻结。
const ARK_HOLD_TOKENS_PER_SECOND = Object.freeze({ "480p": 14000, "720p": 30000, "1080p": 65000, "4k": 300000 });
const ARK_RESOLUTIONS = Object.freeze(["480p", "720p", "1080p"]);
const ARK_ALL_RESOLUTIONS = Object.freeze(["480p", "720p", "1080p", "4k"]);
const ARK_RATIOS = Object.freeze(["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]);
const ARK_DURATION_MIN = 4;
const ARK_DURATION_MAX = 30;
const ARK_DEFAULTS = Object.freeze({ resolution: "720p", ratio: "16:9", duration: 5, generate_audio: true });
const ARK_MEDIA_TYPES = Object.freeze({
  image_url: ["first_frame", "last_frame", "reference_image"],
  video_url: ["reference_video"],
  audio_url: ["reference_audio"],
});
const ARK_MAX_CONTENT_ITEMS = 12;
const ARK_MAX_TEXT = 5000;

// 上游报错转中文：不向调用方透出上游原文 / Request id，原文只写内部日志。
const ARK_UPSTREAM_ERROR_MAP = [
  [/InputImageSensitiveContentDetected\.PrivacyInformation|may contain real person/i, "参考图或素材可能包含不被当前模型接受的真人内容。画质增强版请先完成真人核验，将照片放入 LivenessFace 组后用 asset:// 引用。Seedance 2.0（260128）和 2.5（260628）可将普通真人公网 https 图片直接作为参考图；若仍被拒绝，请更换为普通非公众人物照片后重试"],
  [/copyright|版权|OutputVideoSensitiveContentDetected|media_OutputVideoSensitive/i, "内容未通过版权/合规审核，任务已失败；已退回冻结金额。请调整提示词或素材后重试（例如避免烟花等受限题材）"],
  [/SensitiveContent|sensitive|risk|安全策略/i, "提示词或参考素材未通过内容安全审核，任务已失败；已退回冻结金额。请调整后重试"],
  [/asset_not_portable|跨账号|认证账号不一致|asset_unavailable|asset_unav/i, "该真人认证素材与当前视频通道不匹配，暂时无法用于生成。请联系平台核对通道配置后重试；已退回冻结金额"],
  [/unknown asset:\/\//i, "引用的素材不存在或不可用，请检查素材 ID"],
  [/the operation was aborted due to timeout|operation was aborted due to timeout/i, "视频生成请求超时，请稍后重试"],
  [/\bresolution\b/i, "resolution 不被当前模型或任务类型支持，请更换分辨率"],
  [/\bratio\b/i, "ratio 不被当前模型或任务类型支持，请更换画面比例或不传 ratio"],
  [/\bduration\b/i, "duration 不被当前模型或任务类型支持。Seedance 2.0 / 2.5 可传 -1 由模型选择整数秒（2.5 编辑必须为 -1）；画质增强版请传入允许范围内的整数秒（2.0-adv 为 4-15 秒，2.5-adv 为 4-30 秒）"],
  [/TaskTypeConstraint|TASKTYPECONSTRAINT/i, "当前参数组合不被该模型支持，请调整 content 或参数"],
  [/download|fetch|unreachable|timeout.*(image|video|audio|url)|InvalidUrl|invalid url/i, "素材 URL 无法访问，请确认是公网可直接下载的 https 地址"],
];
function arkFriendlyUpstreamMessage(raw, status) {
  const text = String(raw || "");
  if (text) console.warn(`[ark] upstream error status=${status || ""} ${text.slice(0, 800)}`);
  for (const [re, msg] of ARK_UPSTREAM_ERROR_MAP) if (re.test(text)) return msg;
  if (status === 429) return "请求过于频繁，请稍后重试";
  if (status && status < 500) return "请求参数不被模型接受，请检查参数后重试；已退回冻结金额";
  return "视频服务暂时不可用，请稍后重试";
}


// 创建阶段明确的参数/任务类型错误：即使上游偶发 5xx，也应按客户端错误退款，避免无任务 ID 的孤儿冻结。
const TOTAS_CREATE_CLIENT_ERROR_RE = /\bratio\b|\bresolution\b|\bduration\b|InvalidParameter|TASKTYPECONSTRAINT|TaskTypeConstraint|not support|unsupported|不被.*支持|may contain real person|SensitiveContent|copyright|版权|unknown asset:\/\//i;
function classifyTotasCreateFailure(error) {
  const message = String(error?.message || "");
  const status = Number(error?.status);
  if (TOTAS_CREATE_CLIENT_ERROR_RE.test(message)) {
    error.providerOutcome = "rejected";
    if (!Number.isInteger(status) || status >= 500 || status < 400) error.status = 400;
    return error;
  }
  return error;
}

function arkError(res, status, code, message) {
  return send(res, status, { error: { code, message, type: status >= 500 ? "server_error" : "invalid_request_error" } }, { "cache-control": "no-store" });
}

function arkBearer(req) {
  const header = String(req.headers.authorization || "");
  const raw = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  return raw && raw.length <= 512 ? raw : "";
}

function arkValidMediaUrl(type, url) {
  const value = String(url || "").trim();
  if (/^https:\/\/[^\s]+$/i.test(value) && value.length <= 4096) return value;
  if (type === "image_url" && /^data:image\/(png|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i.test(value)) return value;
  if (/^asset:\/\/[A-Za-z0-9_.:-]{1,200}$/.test(value)) return value; // Totas 素材库引用
  return null;
}

function isOfficialSeedanceDef(def = {}) {
  return seedanceProviderOf(def) === "official";
}

function isOfficialSeedance25(def = {}) {
  const id = String(def.upstreamModel || def.id || "");
  return isOfficialSeedanceDef(def) && /seedance-2-5/.test(id);
}

function officialMultimodalLimits(def) {
  if (isOfficialSeedance25(def)) {
    return { maxImages: 30, maxVideos: 10, maxAudios: 10, clipMin: 2, clipMax: 30, totalMax: 30, audioOnly: true, optionalText: true };
  }
  return { maxImages: 9, maxVideos: 3, maxAudios: 3, clipMin: 2, clipMax: 15, totalMax: 15, audioOnly: false, optionalText: true };
}

function officialPromptLanguages(def) {
  if (isOfficialSeedance25(def)) {
    return ["中文", "英语", "西班牙语", "印尼语", "葡萄牙语", "日语", "马来语", "泰语", "阿拉伯语", "越南语", "韩语"];
  }
  if (isOfficialSeedanceDef(def)) {
    return ["中文", "英语", "西班牙语", "印尼语", "葡萄牙语", "日语"];
  }
  return ["中文", "英语"];
}

function isPublicHttpsUrl(value, { max = 4096 } = {}) {
  const url = String(value || "").trim();
  if (!/^https:\/\/[^\s]+$/i.test(url) || url.length > max) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")
      || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host)) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function arkValidOfficialMediaUrl(type, url) {
  const value = String(url || "").trim();
  const basic = arkValidMediaUrl(type, value);
  if (basic) return basic;
  if (type === "audio_url" && /^data:audio\/(wav|mpeg|mp3);base64,[a-z0-9+/=\s]+$/i.test(value) && value.length <= 15 * 1024 * 1024 * 1.4 + 64) {
    return value;
  }
  return null;
}

const OFFICIAL_ARK_CREATE_KEYS = Object.freeze([
  "content", "resolution", "ratio", "duration", "generate_audio", "watermark",
  "return_last_frame", "seed", "callback_url", "execution_expires_after",
  "priority", "safety_identifier", "tools", "output_format", "draft",
  "omni_reference_task_type",
]);


function asMediaItemList(value) {
  if (value === undefined || value === null || value === "") return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeConsoleMediaRef(raw, type, { official = false } = {}) {
  let reference;
  if (typeof raw === "object" && raw && raw.url) reference = String(raw.url).trim();
  else reference = String(raw || "").trim();
  if (!reference) return null;
  if (type === "image_url" && !/^https:\/\//i.test(reference) && !reference.startsWith("asset://") && !/^data:image\//i.test(reference)
    && /^[a-z0-9+/]+=*$/i.test(reference.slice(0, 80))) {
    reference = `data:image/png;base64,${reference}`;
  }
  if (type === "image_url" && reference.length > Math.ceil(MEDIA_MAX_REFERENCE_BYTES * 1.4) + 64) {
    const error = new Error("参考图不能超过 10MB");
    error.status = 400;
    throw error;
  }
  const url = (official ? arkValidOfficialMediaUrl : arkValidMediaUrl)(type, reference);
  if (!url) {
    const messages = {
      image_url: "参考图必须是 https 链接、asset:// 素材或 PNG/JPG/WebP 的 data-URI",
      video_url: "参考视频必须是 https 链接或 asset:// 素材 ID",
      audio_url: official
        ? "参考音频必须是 https 链接、asset:// 素材或 wav/mp3 的 data-URI"
        : "参考音频必须是 https 链接或 asset:// 素材 ID",
    };
    const error = new Error(messages[type] || "素材地址无效");
    error.status = 400;
    throw error;
  }
  return url;
}

function buildConsoleArkContent(body, modelDef) {
  const fail = (message) => { const error = new Error(message); error.status = 400; throw error; };
  const official = isOfficialSeedanceDef(modelDef);
  const official25 = isOfficialSeedance25(modelDef);

  if (Array.isArray(body.content) && body.content.length) return body.content;

  const draftId = String(body.draft_task_id || body.draftTaskId || body.draft_task?.id || "").trim();
  if (draftId) {
    if (!official25) fail("draft_task 仅适用于 Seedance 2.5");
    return [{ type: "draft_task", draft_task: { id: draftId } }];
  }

  const content = [];
  const prompt = String(body.prompt || "").trim();
  if (prompt.length > ARK_MAX_TEXT) fail(`提示词不能超过 ${ARK_MAX_TEXT} 字符`);
  if (prompt) content.push({ type: "text", text: prompt });

  let imageItems = asMediaItemList(body.images);
  if (!imageItems.length) {
    const raw = body.image || body.referenceImage || body.image_url;
    if (Array.isArray(raw)) imageItems = raw;
    else if (raw) imageItems = [typeof raw === "object" ? raw : { url: raw, role: body.image_role }];
  }
  for (const item of imageItems) {
    const rawUrl = typeof item === "object" && item
      ? (item.url || item.image_url?.url || item.image)
      : item;
    const url = normalizeConsoleMediaRef(rawUrl, "image_url", { official });
    if (!url) continue;
    const roleRaw = (typeof item === "object" && item && item.role) || body.image_role || "";
    const role = ["first_frame", "last_frame", "reference_image"].includes(String(roleRaw))
      ? String(roleRaw)
      : "reference_image";
    content.push({ type: "image_url", image_url: { url }, role });
  }

  const videoItems = body.reference_videos != null
    ? asMediaItemList(body.reference_videos)
    : asMediaItemList(body.reference_video || body.referenceVideo || body.video_url);
  for (const item of videoItems) {
    const rawUrl = typeof item === "object" && item ? (item.url || item.video_url?.url) : item;
    const url = normalizeConsoleMediaRef(rawUrl, "video_url", { official });
    if (!url) continue;
    content.push({ type: "video_url", video_url: { url }, role: "reference_video" });
  }

  const audioItems = body.reference_audios != null
    ? asMediaItemList(body.reference_audios)
    : asMediaItemList(body.reference_audio || body.referenceAudio || body.audio_url);
  for (const item of audioItems) {
    const rawUrl = typeof item === "object" && item ? (item.url || item.audio_url?.url) : item;
    const url = normalizeConsoleMediaRef(rawUrl, "audio_url", { official });
    if (!url) continue;
    content.push({ type: "audio_url", audio_url: { url }, role: "reference_audio" });
  }

  if (!content.length) fail(official ? "请填写提示词或添加参考素材" : "提示词不能为空且不超过 " + ARK_MAX_TEXT + " 字符");
  return content;
}

function officialArkCreateBody(model, arkParams = {}) {
  const body = { model: model.upstreamModel || model.id };
  for (const key of OFFICIAL_ARK_CREATE_KEYS) {
    if (arkParams[key] !== undefined) body[key] = arkParams[key];
  }
  return body;
}

function arkQuoteHoldSeconds(modelDef, params = {}) {
  const hold = Number(params.holdDuration);
  if (Number.isFinite(hold) && hold > 0) return hold;
  const duration = Number(params.duration);
  if (duration === -1) return Number(modelDef.maxDuration || ARK_DURATION_MAX);
  return duration;
}

function isTotasAssetRecord(rec) {
  return rec && rec.provider !== "official";
}

function isOfficialAssetRecord(rec, model) {
  return rec && rec.provider === "official" && (!model || rec.model === model);
}

function resolveOfficialAssetModelName(value) {
  const modelName = String(value || "").trim().replace(/^totas\//, "");
  if (!modelName) return null;
  const def = ARK_SEEDANCE_MODELS[modelName];
  if (!def || seedanceProviderOf(def) !== "official") return null;
  return modelName;
}

function officialAssetModelFromRequest(req, body = {}) {
  try {
    const url = req ? new URL(req.url, "http://localhost") : null;
    const raw = (url && url.searchParams.get("model")) || body.model || body.Model || "";
    return resolveOfficialAssetModelName(raw);
  } catch {
    return resolveOfficialAssetModelName(body.model || body.Model);
  }
}

function assetRefIdsOf(content) {
  const ids = [];
  for (const item of content || []) {
    const url = item?.[item?.type]?.url;
    if (typeof url === "string" && url.startsWith("asset://")) ids.push(url.slice("asset://".length));
  }
  return ids;
}

function assetRefsNotAllowed(store, user, content, modelDef) {
  ensureAssetStore(store);
  const official = isOfficialSeedanceDef(modelDef);
  const modelName = official ? String(modelDef.upstreamModel || modelDef.id || "") : "";
  const missing = [];
  const mismatch = [];
  for (const aid of assetRefIdsOf(content)) {
    const rec = (store.assets || []).find((a) => a.id === aid && a.userId === user.id && !a.deletedAt);
    if (!rec) {
      missing.push(aid);
      continue;
    }
    if (official) {
      if (!isOfficialAssetRecord(rec, modelName)) mismatch.push(aid);
    } else if (!isTotasAssetRecord(rec)) {
      mismatch.push(aid);
    }
  }
  return { missing, mismatch };
}

async function officialAssetRequest(action, model, body) {
  const upstream = getModellandMediaUpstream();
  if (!upstream) assetFail(503, "ServiceUnavailable", "该模型素材通道尚未配置");
  const endpoint = MODELLAND_ASSET_ENDPOINT || "https://www.modelland.cc";
  const url = new URL(endpoint);
  url.searchParams.set("Action", action);
  url.searchParams.set("Version", ASSET_VERSION);
  url.searchParams.set("model", model);
  const bodyStr = JSON.stringify(body || {});
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${upstream.apiKey}`,
        "content-type": "application/json",
      },
      body: bodyStr,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    assetFail(502, "UpstreamError", "素材库服务暂时不可用，请稍后重试");
  }
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ignore */ }
  const upstreamError = data?.ResponseMetadata?.Error;
  if (!response.ok || upstreamError || !data) {
    const error = new Error(assetSafeMessage(upstreamError?.Message || data?.message) || "素材库请求失败，请稍后重试");
    error.status = response.status >= 400 && response.status < 500 ? 400 : (response.ok ? 400 : 502);
    error.code = upstreamError?.Code || (response.status >= 500 ? "UpstreamError" : "InvalidParameter");
    console.error(`[assets] official ${action} model=${model} http=${response.status} code=${error.code}`);
    throw error;
  }
  return data.Result || {};
}

function officialAssetPublic(item) {
  if (!item || typeof item !== "object") return item;
  const { ProjectName, ...rest } = item;
  return rest;
}

function ownedOfficialAssetGroup(store, user, groupId, model) {
  const gid = String(groupId || "");
  return store.assetGroups.find((g) => g.id === gid && g.userId === user.id && !g.deletedAt && isOfficialAssetRecord(g, model)) || null;
}

function ownedOfficialAsset(store, user, assetId, model) {
  const aid = String(assetId || "");
  return store.assets.find((a) => a.id === aid && a.userId === user.id && !a.deletedAt && isOfficialAssetRecord(a, model)) || null;
}

function ownedOfficialGroupsOfType(store, user, model, groupType) {
  return store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt && isOfficialAssetRecord(g, model) && assetGroupTypeOf(g) === groupType);
}

function rewriteOfficialDraftTasks(params, store, user, fail) {
  for (const item of params.content || []) {
    if (item.type !== "draft_task") continue;
    const rawId = String(item.draft_task?.id || "").trim();
    const task = (store.mediaTasks || []).find((entry) => (
      entry.userId === user.id
      && entry.kind === "video"
      && !entry.arkDeleted
      && (entry.id === rawId || entry.providerId === rawId)
    ));
    if (!task) fail("draft_task.id 不存在或不属于当前账号");
    if (task.provider !== "official") fail("draft_task 必须指向同一模型通道上成功的 Draft 任务");
    if (!task.providerId) fail("该 Draft 任务尚未获得有效任务 ID，请稍后再试");
    const succeeded = ["succeed", "succeeded", "completed"].includes(String(task.status || "").toLowerCase())
      || String(task.upstream?.status || "").toLowerCase() === "succeeded";
    if (!succeeded) fail("draft_task 必须是已成功的 Draft 任务");
    const isDraft = task.arkRequest?.draft === true || task.upstream?.draft === true;
    if (!isDraft) fail("draft_task 必须引用 Draft 任务，不能引用成片任务");
    item.draft_task = { id: task.providerId };
    const sourceDuration = Number(task.upstream?.duration || task.arkRequest?.duration);
    if (Number.isInteger(sourceDuration) && sourceDuration > 0) params.holdDuration = sourceDuration;
    if (task.usagePricing && task.usagePricing.hasVideoInput !== undefined) {
      params.inheritedHasVideoInput = Boolean(task.usagePricing.hasVideoInput);
    }
  }
}

async function runOfficialAssetAction(store, user, action, body, model) {
  ensureAssetStore(store);
  body = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const P = { ProjectName: "default" };
  const notFound = (what) => assetFail(404, "NotFound", `${what}不存在`);
  const call = (act, payload) => officialAssetRequest(act, model, payload);
  switch (action) {
    case "CreateAssetGroup": {
      const Name = assetStr(body.Name, "Name", { max: 64, required: true });
      const Description = assetStr(body.Description, "Description", { max: 300 });
      const groupType = body.GroupType === undefined ? "AIGC" : String(body.GroupType);
      if (groupType !== "AIGC") {
        assetFail(400, "InvalidParameter", "GroupType 只支持 AIGC；真人素材组请走 CreateVisualValidateSession → GetVisualValidateResult，不能手建 LivenessFace");
      }
      const count = store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt).length;
      if (count >= ASSET_MAX_GROUPS_PER_USER) assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_GROUPS_PER_USER} 个素材组`);
      const result = await call(action, { Name, GroupType: "AIGC", ...(Description ? { Description } : {}), ...P });
      if (!result.Id) assetFail(502, "UpstreamError", "素材组创建失败，请稍后重试");
      store.assetGroups.push({
        id: String(result.Id), userId: user.id, name: Name, groupType: "AIGC",
        provider: "official", model, createdAt: now(),
      });
      await saveStore(store);
      return { Id: result.Id, Name, GroupType: "AIGC", Model: model };
    }
    case "GetAssetGroup": {
      if (!ownedOfficialAssetGroup(store, user, body.Id, model)) notFound("素材组");
      return officialAssetPublic(await call(action, { Id: String(body.Id), ...P }));
    }
    case "UpdateAssetGroup": {
      if (!ownedOfficialAssetGroup(store, user, body.Id, model)) notFound("素材组");
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const Description = assetStr(body.Description, "Description", { max: 300 });
      const result = await call(action, { Id: String(body.Id), ...(Name ? { Name } : {}), ...(Description !== undefined ? { Description } : {}), ...P });
      const g = ownedOfficialAssetGroup(store, user, body.Id, model);
      if (g && Name) g.name = Name;
      await saveStore(store);
      return { Id: result.Id || String(body.Id) };
    }
    case "DeleteAssetGroup": {
      const g = ownedOfficialAssetGroup(store, user, body.Id, model);
      if (!g) notFound("素材组");
      await call(action, { Id: g.id, ...P });
      const at = now();
      g.deletedAt = at;
      for (const a of store.assets) {
        if (a.groupId === g.id && a.userId === user.id && isOfficialAssetRecord(a, model) && !a.deletedAt) a.deletedAt = at;
      }
      await saveStore(store);
      return {};
    }
    case "ListAssetGroups": {
      const page = assetPage(body);
      const filter = body.Filter && typeof body.Filter === "object" ? body.Filter : {};
      let wantType = filter.GroupType === undefined || filter.GroupType === "" ? null : String(filter.GroupType);
      if (wantType && !ASSET_GROUP_TYPES.includes(wantType)) {
        assetFail(400, "InvalidParameter", "Filter.GroupType 只能是 AIGC 或 LivenessFace");
      }
      let groups = store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt && isOfficialAssetRecord(g, model));
      if (wantType) groups = groups.filter((g) => assetGroupTypeOf(g) === wantType);
      if (Array.isArray(filter.GroupIds)) {
        const want = new Set(filter.GroupIds.map(String));
        groups = groups.filter((g) => want.has(g.id));
      }
      const Name = assetStr(filter.Name, "Filter.Name", { max: 64 });
      if (Name) groups = groups.filter((g) => String(g.name || "").includes(Name));
      const total = groups.length;
      const start = (page.PageNumber - 1) * page.PageSize;
      const slice = groups.slice(start, start + page.PageSize);
      const items = [];
      for (const g of slice) {
        try {
          const fresh = officialAssetPublic(await call("GetAssetGroup", { Id: g.id, ...P }));
          items.push({ ...fresh, Id: fresh.Id || g.id, Model: model, GroupType: fresh.GroupType || assetGroupTypeOf(g) });
        } catch {
          items.push({ Id: g.id, Name: g.name, GroupType: assetGroupTypeOf(g), Model: model });
        }
      }
      return { Items: items, TotalCount: total, PageNumber: page.PageNumber, PageSize: page.PageSize };
    }
    case "CreateAsset": {
      const g = ownedOfficialAssetGroup(store, user, body.GroupId, model);
      if (!g) notFound("素材组");
      const AssetType = String(body.AssetType || "");
      if (!["Image", "Video", "Audio"].includes(AssetType)) assetFail(400, "InvalidParameter", "AssetType 只能是 Image / Video / Audio");
      const URLValue = isPublicHttpsUrl(body.URL);
      if (!URLValue) assetFail(400, "InvalidParameter", "URL 必须是公网可访问的 https 地址");
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const count = store.assets.filter((a) => a.userId === user.id && !a.deletedAt).length;
      if (count >= ASSET_MAX_ASSETS_PER_USER) assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_ASSETS_PER_USER} 个素材`);
      const payload = { GroupId: g.id, AssetType, URL: URLValue, ...(Name ? { Name } : {}), ...P };
      if (body.Moderation && typeof body.Moderation === "object") {
        const strategy = String(body.Moderation.Strategy || "");
        if (!["Default", "Skip"].includes(strategy)) assetFail(400, "InvalidParameter", "Moderation.Strategy 只能是 Default 或 Skip");
        payload.Moderation = { Strategy: strategy };
      }
      const result = await call(action, payload);
      if (!result.Id) assetFail(502, "UpstreamError", "素材创建失败，请稍后重试");
      store.assets.push({
        id: String(result.Id), groupId: g.id, userId: user.id, assetType: AssetType,
        provider: "official", model, createdAt: now(),
      });
      await saveStore(store);
      return officialAssetPublic({ ...result, GroupId: result.GroupId || g.id, AssetType: result.AssetType || AssetType, Model: model });
    }
    case "GetAsset": {
      if (!ownedOfficialAsset(store, user, body.Id, model)) notFound("素材");
      return officialAssetPublic(await call(action, { Id: String(body.Id), ...P }));
    }
    case "UpdateAsset": {
      if (!ownedOfficialAsset(store, user, body.Id, model)) notFound("素材");
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const result = await call(action, { Id: String(body.Id), ...(Name ? { Name } : {}), ...P });
      return { Id: result.Id || String(body.Id) };
    }
    case "DeleteAsset": {
      const a = ownedOfficialAsset(store, user, body.Id, model);
      if (!a) notFound("素材");
      await call(action, { Id: a.id, ...P });
      a.deletedAt = now();
      await saveStore(store);
      return {};
    }
    case "ListAssets": {
      const page = assetPage(body);
      const filter = body.Filter && typeof body.Filter === "object" ? body.Filter : {};
      let assets = store.assets.filter((a) => a.userId === user.id && !a.deletedAt && isOfficialAssetRecord(a, model));
      if (Array.isArray(filter.GroupIds)) {
        const want = new Set(filter.GroupIds.map(String));
        assets = assets.filter((a) => want.has(a.groupId));
      }
      const statuses = Array.isArray(filter.Statuses) ? filter.Statuses.map(String) : null;
      if (statuses && statuses.some((s) => !["Active", "Processing", "Failed"].includes(s))) {
        assetFail(400, "InvalidParameter", "Filter.Statuses 只能包含 Active / Processing / Failed");
      }
      const Name = assetStr(filter.Name, "Filter.Name", { max: 64 });
      const totalUnknown = assets.length;
      const start = (page.PageNumber - 1) * page.PageSize;
      const slice = assets.slice(start, start + page.PageSize);
      const items = [];
      for (const a of slice) {
        try {
          const fresh = officialAssetPublic(await call("GetAsset", { Id: a.id, ...P }));
          if (Name && !String(fresh.Name || "").includes(Name)) continue;
          if (statuses && fresh.Status && !statuses.includes(String(fresh.Status))) continue;
          items.push({ ...fresh, Id: fresh.Id || a.id, GroupId: fresh.GroupId || a.groupId, Model: model });
        } catch {
          if (!Name && !statuses) items.push({ Id: a.id, GroupId: a.groupId, AssetType: a.assetType, Model: model });
        }
      }
      return { Items: items, TotalCount: totalUnknown, PageNumber: page.PageNumber, PageSize: page.PageSize };
    }
    case "CreateVisualValidateSession": {
      const CallbackURL = assetStr(body.CallbackURL, "CallbackURL", { max: 2048, required: true });
      if (!isPublicHttpsUrl(CallbackURL, { max: 2048 })) {
        assetFail(400, "InvalidParameter", "CallbackURL 必须是公网可访问的 https 地址，不能是本地或内网地址");
      }
      const ProjectName = assetStr(body.ProjectName, "ProjectName", { max: 128 }) || "default";
      const personName = assetStr(body.Name, "Name", { max: 64 });
      const livenessCount = ownedOfficialGroupsOfType(store, user, model, "LivenessFace").length;
      if (livenessCount >= ASSET_MAX_LIVENESS_GROUPS_PER_USER) {
        assetFail(400, "QuotaExceeded", `每个账号在同一模型下最多 ${ASSET_MAX_LIVENESS_GROUPS_PER_USER} 个真人素材组`);
      }
      const cutoff = Date.now() - 40 * 60_000;
      store.visualValidateSessions = store.visualValidateSessions.filter((s) => {
        const t = Date.parse(s.createdAt || 0);
        return Number.isFinite(t) && t >= cutoff && !s.consumedAt;
      });
      const result = await call(action, { ProjectName, CallbackURL });
      const bytedToken = String(result.BytedToken || "");
      const h5Link = String(result.H5Link || "");
      if (!bytedToken || !h5Link) assetFail(502, "UpstreamError", "创建真人核验会话失败，请稍后重试");
      store.visualValidateSessions.push({
        tokenHash: assetSha256Hex(bytedToken),
        userId: user.id,
        callbackURL: CallbackURL || "",
        projectName: ProjectName,
        personName: personName || "",
        provider: "official",
        model,
        createdAt: now(),
      });
      await saveStore(store);
      const out = { BytedToken: bytedToken, H5Link: h5Link, Model: model };
      const echoed = result.CallbackURL || CallbackURL;
      if (echoed) out.CallbackURL = echoed;
      if (personName) out.Name = personName;
      return out;
    }
    case "GetVisualValidateResult": {
      const BytedToken = assetStr(body.BytedToken, "BytedToken", { max: 512, required: true });
      const tokenHash = assetSha256Hex(BytedToken);
      const session = store.visualValidateSessions.find((s) => s.tokenHash === tokenHash && !s.consumedAt);
      if (!session) assetFail(400, "InvalidParameter", "BytedToken 无效、已过期或不属于当前账号，请重新 CreateVisualValidateSession");
      if (session.userId !== user.id) assetFail(403, "Forbidden", "BytedToken 不属于当前账号");
      if (session.provider === "official" && session.model && session.model !== model) {
        assetFail(400, "InvalidParameter", "BytedToken 与当前模型不匹配，请使用创建核验会话时的同一模型");
      }
      const createdMs = Date.parse(session.createdAt || 0);
      if (!Number.isFinite(createdMs) || Date.now() - createdMs > 35 * 60_000) {
        assetFail(400, "InvalidParameter", "BytedToken 已过期（约 30 分钟），请重新创建核验会话");
      }
      const ProjectName = assetStr(body.ProjectName, "ProjectName", { max: 128 }) || session.projectName || "default";
      const personName = assetStr(body.Name, "Name", { max: 64 }) || session.personName || "";
      const result = await call(action, { BytedToken, ProjectName });
      const groupId = String(result.GroupId || "");
      if (!groupId) assetFail(400, "InvalidParameter", "核验尚未完成或未通过，请确认本人已在 H5 完成活体后再查");
      const existing = store.assetGroups.find((g) => g.id === groupId && !g.deletedAt);
      if (existing && existing.userId !== user.id) assetFail(409, "Conflict", "该真人素材组已归属其他账号");
      if (existing && existing.provider === "official" && existing.model && existing.model !== model) {
        assetFail(409, "Conflict", "该真人素材组已绑定其他模型，素材 ID 不可跨模型使用");
      }
      const displayName = personName || "真人核验";
      if (!existing) {
        const count = store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt).length;
        if (count >= ASSET_MAX_GROUPS_PER_USER) {
          assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_GROUPS_PER_USER} 个素材组`);
        }
        store.assetGroups.push({
          id: groupId, userId: user.id, name: displayName, groupType: "LivenessFace",
          provider: "official", model, createdAt: now(), fromVisualValidate: true,
        });
      } else {
        if (assetGroupTypeOf(existing) !== "LivenessFace") existing.groupType = "LivenessFace";
        if (personName) existing.name = personName;
        existing.provider = "official";
        existing.model = model;
      }
      if (displayName && displayName !== "LivenessFace") {
        try { await call("UpdateAssetGroup", { Id: groupId, Name: displayName, ProjectName }); } catch (err) {
          console.warn(`[assets] official GetVisualValidateResult rename group=${groupId} skipped: ${err?.code || err?.message || err}`);
        }
      }
      session.consumedAt = now();
      session.groupId = groupId;
      session.provider = "official";
      session.model = model;
      if (personName) session.personName = personName;
      await saveStore(store);
      return { GroupId: groupId, Name: displayName, GroupType: "LivenessFace", Model: model };
    }
    default:
      return assetFail(400, "InvalidAction", `不支持的 Action，可用：${ASSET_ACTIONS.join(", ")}`);
  }
}


// 校验并规范化 Ark 请求体，只透传白名单字段；返回 { model, params, fingerprintSource } 或抛 400。
function normalizeArkVideoRequest(body, context = {}) {
  const fail = (message) => { const error = new Error(message); error.status = 400; throw error; };
  const modelName = String(body.model || "").trim().replace(/^totas\//, "");
  if (isTemporarilyDisabledSeedanceModel(modelName)) fail(SEEDANCE_TEMP_UNAVAILABLE_MESSAGE);
  const modelDef = ARK_SEEDANCE_MODELS[modelName];
  if (!modelDef || !seedanceChannelConfigured(modelDef)) {
    fail(`不支持的模型：${modelName || "(空)"}，可用：${listAvailableSeedanceModelNames().join(", ") || "暂无可用模型"}`);
  }
  const official = isOfficialSeedanceDef(modelDef);
  const official25 = isOfficialSeedance25(modelDef);
  const limits = official ? officialMultimodalLimits(modelDef) : null;

  if (official && body.camera_fixed !== undefined) fail("camera_fixed 不适用于当前模型");
  if (official && body.frames !== undefined) fail("frames 不适用于当前模型，请使用 duration");
  if (official && body.service_tier !== undefined) {
    const tier = String(body.service_tier);
    if (tier && tier !== "default") fail("当前模型不支持 service_tier=flex，请省略该字段或使用 default");
  }
  if (!official && body.output_format !== undefined) fail("output_format 仅适用于 Seedance 2.5");
  if (!official && body.draft !== undefined) fail("draft 仅适用于 Seedance 2.5");
  if (!official && body.omni_reference_task_type !== undefined) fail("omni_reference_task_type 仅适用于 Seedance 2.5");
  if (!official && (body.callback_url !== undefined || body.execution_expires_after !== undefined || body.priority !== undefined || body.safety_identifier !== undefined || body.tools !== undefined)) {
    fail("callback_url / execution_expires_after / priority / safety_identifier / tools 仅适用于 Seedance 2.0 / 2.5");
  }

  if (!Array.isArray(body.content) || body.content.length === 0) fail("content 必须是非空数组");
  const maxContentItems = Number(modelDef.maxContentItems) > 0 ? Number(modelDef.maxContentItems) : ARK_MAX_CONTENT_ITEMS;
  if (body.content.length > maxContentItems) fail(`content 最多 ${maxContentItems} 项`);
  const content = [];
  let textCount = 0;
  let imageCount = 0;
  let videoCount = 0;
  let audioCount = 0;
  let draftTaskCount = 0;
  let hasFirstFrame = false;
  let hasLastFrame = false;
  const mediaUrlOf = official ? arkValidOfficialMediaUrl : arkValidMediaUrl;
  for (const item of body.content) {
    if (!isPlainObject(item)) fail("content 项必须是对象");
    const type = String(item.type || "");
    if (type === "text") {
      const text = String(item.text || "").trim();
      if (!text || text.length > ARK_MAX_TEXT) fail(`text 不能为空且不超过 ${ARK_MAX_TEXT} 字符`);
      textCount += 1;
      content.push({ type: "text", text });
      continue;
    }
    if (type === "draft_task") {
      if (!official25) fail("draft_task 仅适用于 Seedance 2.5");
      const draftId = String(item.draft_task?.id || item.id || "").trim();
      if (!draftId || draftId.length > 200) fail("draft_task.id 不能为空");
      draftTaskCount += 1;
      content.push({ type: "draft_task", draft_task: { id: draftId } });
      continue;
    }
    const roles = ARK_MEDIA_TYPES[type];
    if (!roles) fail(`不支持的 content 类型：${type}`);
    const url = mediaUrlOf(type, item[type]?.url);
    if (!url) fail(`${type}.url 必须是 https 链接、asset:// 素材或 base64 图片`);
    const out = { type, [type]: { url } };
    if (item.role !== undefined) {
      const role = String(item.role);
      if (!roles.includes(role)) fail(`${type} 的 role 只能是 ${roles.join("/")}`);
      out.role = role;
      if (role === "first_frame") hasFirstFrame = true;
      if (role === "last_frame") hasLastFrame = true;
    }
    if (type === "image_url") imageCount += 1;
    else if (type === "video_url") videoCount += 1;
    else if (type === "audio_url") audioCount += 1;
    content.push(out);
  }
  if (textCount > 1) fail("content 中最多一个 text 项");
  const mediaCount = imageCount + videoCount + audioCount;
  if (draftTaskCount > 1) fail("content 中最多一个 draft_task 项");
  if (draftTaskCount && (mediaCount > 0 || textCount > 0)) {
    fail("从 Draft 生成成片时，content 只能包含一个 draft_task，不要再传提示词或参考素材");
  }
  if (!official) {
    if (textCount === 0) fail("content 中必须包含一条 type 为 text 的提示词");
  } else if (draftTaskCount === 0) {
    if (audioCount > 0 && imageCount === 0 && videoCount === 0 && !limits.audioOnly) {
      fail("当前模型不支持仅传入音频，请同时提供参考图或参考视频");
    }
    if (textCount === 0 && mediaCount === 0) fail("content 中必须包含提示词或参考素材");
  }

  if (official && limits) {
    if (imageCount > limits.maxImages) fail(`当前模型最多 ${limits.maxImages} 张参考图`);
    if (videoCount > limits.maxVideos) fail(`当前模型最多 ${limits.maxVideos} 个参考视频`);
    if (audioCount > limits.maxAudios) fail(`当前模型最多 ${limits.maxAudios} 段参考音频`);
  }

  if (official) {
    const unroledImages = content.filter((item) => item.type === "image_url" && !item.role).length;
    const explicitOmniImages = content.filter((item) => item.type === "image_url" && item.role === "reference_image").length;
    const hasFrameRole = hasFirstFrame || hasLastFrame;
    const hasOmniMedia = explicitOmniImages > 0 || videoCount > 0 || audioCount > 0;
    if (hasFrameRole && hasOmniMedia) {
      fail("图生视频的首帧或首尾帧不能与参考图、参考视频或参考音频同时使用");
    }
    if (hasLastFrame && !hasFirstFrame) {
      fail("使用尾帧时必须同时提供首帧");
    }
    if (hasFrameRole && imageCount > 2) {
      fail("首帧或首尾帧任务最多两张图片");
    }
    if (!hasFrameRole) {
      if (unroledImages && (hasOmniMedia || unroledImages > 2)) {
        fail("全模态参考图必须指定 role 为 reference_image");
      }
      if (!hasOmniMedia && unroledImages === 2) {
        fail("使用两张图作为首尾帧时，必须分别指定 first_frame 和 last_frame");
      }
    }
  }

  const params = { content };
  const isDraft = official25 && body.draft === true;
  const isDraftFinal = draftTaskCount > 0;
  if (official25 && body.draft !== undefined) {
    if (typeof body.draft !== "boolean") fail("draft 必须是布尔值");
    if (isDraftFinal && body.draft === true) fail("从 Draft 生成成片时不能再传 draft=true");
    if (!isDraftFinal) params.draft = body.draft;
  }

  const requestedResolution = body.resolution === undefined || body.resolution === null || body.resolution === ""
    ? undefined
    : String(body.resolution).toLowerCase();
  if (OFFICIAL_4K_TEMPORARILY_UNAVAILABLE && official && isUhdResolution(requestedResolution)) {
    fail("当前暂不支持 4k 分辨率，请选择 480p、720p 或 1080p");
  }

  const allowedResolutions = seedanceResolutionsOf(modelDef);
  if (isDraftFinal) {
    if (body.resolution !== undefined && body.resolution !== null && body.resolution !== "") {
      const resolution = String(body.resolution).toLowerCase();
      if (resolution !== "1080p") fail("从 Draft 生成成片时 resolution 只能省略或设为 1080p");
      params.resolution = "1080p";
    }
  } else if (isDraft) {
    const resolution = body.resolution === undefined || body.resolution === null || body.resolution === ""
      ? "480p"
      : String(body.resolution).toLowerCase();
    if (resolution !== "480p") fail("Draft 模式仅支持 480p");
    params.resolution = "480p";
  } else {
    const resolution = body.resolution === undefined ? ARK_DEFAULTS.resolution : String(body.resolution).toLowerCase();
    if (!allowedResolutions.includes(resolution)) fail(`resolution 只能是 ${allowedResolutions.join("/")}`);
    params.resolution = resolution;
  }

  if (official25 && body.omni_reference_task_type !== undefined) {
    const taskType = String(body.omni_reference_task_type);
    if (!["auto", "reference", "edit", "extend"].includes(taskType)) {
      fail("omni_reference_task_type 只能是 auto / reference / edit / extend");
    }
    if (isDraftFinal) fail("从 Draft 生成成片时不要再传 omni_reference_task_type");
    params.omni_reference_task_type = taskType;
  }
  const taskType = params.omni_reference_task_type;
  const frameTask = official25 && (hasFirstFrame || hasLastFrame);
  const editTask = official25 && taskType === "edit";
  const extendTask = official25 && taskType === "extend";
  const requireAdaptiveRatio = frameTask || editTask || extendTask;

  if (isDraftFinal) {
    if (body.ratio !== undefined && body.ratio !== null && body.ratio !== "") {
      fail("从 Draft 生成成片时不要再传 ratio");
    }
  } else if (official) {
    if (body.ratio !== undefined && body.ratio !== null && body.ratio !== "") {
      const ratio = String(body.ratio);
      if (!ARK_RATIOS.includes(ratio)) fail(`ratio 只能是 ${ARK_RATIOS.join("/")}`);
      if (requireAdaptiveRatio && ratio !== "adaptive") fail("当前任务类型的 ratio 必须为 adaptive");
      params.ratio = ratio;
    } else if (requireAdaptiveRatio || mediaCount === 0) {
      params.ratio = requireAdaptiveRatio ? "adaptive" : "adaptive";
    } else {
      params.ratio = "adaptive";
    }
  } else if (mediaCount === 0) {
    if (body.ratio !== undefined && body.ratio !== null && body.ratio !== "") {
      const ratio = String(body.ratio);
      if (!ARK_RATIOS.includes(ratio)) fail(`ratio 只能是 ${ARK_RATIOS.join("/")}`);
      params.ratio = ratio;
    } else {
      params.ratio = ARK_DEFAULTS.ratio;
    }
  } else if (body.ratio !== undefined && body.ratio !== null && body.ratio !== "") {
    const ratio = String(body.ratio);
    if (!ARK_RATIOS.includes(ratio)) fail(`ratio 只能是 ${ARK_RATIOS.join("/")}`);
    // 画质增强版带素材时不传 ratio，避免上游约束错误。
  }

  const maxDuration = modelDef.maxDuration || ARK_DURATION_MAX;
  if (isDraftFinal) {
    if (body.duration !== undefined && body.duration !== null && body.duration !== "") {
      fail("从 Draft 生成成片时不要再传 duration");
    }
    params.holdDuration = maxDuration;
  } else if (official && (body.duration === -1 || body.duration === "-1" || (editTask && (body.duration === undefined || body.duration === null || body.duration === "")))) {
    if (editTask && body.duration !== undefined && body.duration !== -1 && body.duration !== "-1") {
      fail("Seedance 2.5 视频编辑必须使用 duration=-1，且参考视频时长为 4–30 秒");
    }
    params.duration = -1;
    params.holdDuration = maxDuration;
  } else if (body.duration === -1 || body.duration === "-1") {
    fail(`不支持 duration=-1，请传入 ${ARK_DURATION_MIN}-${maxDuration} 的整数秒`);
  } else {
    if (editTask) fail("Seedance 2.5 视频编辑必须使用 duration=-1，且参考视频时长为 4–30 秒");
    const duration = body.duration === undefined ? ARK_DEFAULTS.duration : Number(body.duration);
    if (!Number.isInteger(duration) || duration < ARK_DURATION_MIN || duration > maxDuration) {
      fail(`duration 必须是 ${ARK_DURATION_MIN}-${maxDuration} 的整数秒`);
    }
    params.duration = duration;
  }

  if ((editTask || extendTask) && videoCount < 1) {
    fail(editTask ? "视频编辑至少需要一个 4–30 秒的参考视频" : "视频延展至少需要一个参考视频");
  }

  const flagNames = official
    ? ["generate_audio", "watermark", "return_last_frame"]
    : ["generate_audio", "watermark", "camera_fixed", "return_last_frame"];
  for (const flag of flagNames) {
    if (body[flag] === undefined) continue;
    if (typeof body[flag] !== "boolean") fail(`${flag} 必须是布尔值`);
    if (isDraftFinal && (flag === "generate_audio" || flag === "watermark")) {
      fail(`从 Draft 生成成片时不要再传 ${flag}`);
    }
    params[flag] = body[flag];
  }
  if (!isDraftFinal && params.generate_audio === undefined) params.generate_audio = ARK_DEFAULTS.generate_audio;
  if (body.seed !== undefined) {
    if (isDraftFinal) fail("从 Draft 生成成片时不要再传 seed");
    const seed = Number(body.seed);
    if (!Number.isInteger(seed) || seed < -1 || seed > 4294967295) fail("seed 必须是 -1 到 4294967295 的整数");
    params.seed = seed;
  }
  if (official25 && body.output_format !== undefined) {
    const format = String(body.output_format).toLowerCase();
    if (!["mp4", "mov"].includes(format)) fail("output_format 只能是 mp4 或 mov");
    params.output_format = format;
  } else if (body.output_format !== undefined && !official25) {
    fail("output_format 仅适用于 Seedance 2.5");
  }
  if (official && body.callback_url !== undefined) {
    const callbackUrl = isPublicHttpsUrl(body.callback_url, { max: 2048 });
    if (!callbackUrl) fail("callback_url 必须是公网可访问的 https 地址");
    params.callback_url = callbackUrl;
  }
  if (official && body.execution_expires_after !== undefined) {
    const expires = Number(body.execution_expires_after);
    if (!Number.isInteger(expires) || expires < 3600 || expires > 259200) {
      fail("execution_expires_after 必须是 3600–259200 的整数秒（默认 172800）");
    }
    params.execution_expires_after = expires;
  }
  if (official && body.priority !== undefined) {
    const priority = Number(body.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 9) fail("priority 必须是 0–9 的整数");
    params.priority = priority;
  }
  if (official && body.safety_identifier !== undefined) {
    const ident = String(body.safety_identifier);
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(ident)) fail("safety_identifier 必须是不超过 64 个英文字符的稳定标识（建议先哈希）");
    params.safety_identifier = ident;
  }
  if (official && body.tools !== undefined) {
    if (!Array.isArray(body.tools) || !body.tools.length) fail("tools 必须是非空数组");
    const tools = body.tools.map((tool) => {
      if (!isPlainObject(tool) || String(tool.type || "") !== "web_search") fail("tools 仅支持 { \"type\": \"web_search\" }");
      return { type: "web_search" };
    });
    if (isDraftFinal) fail("从 Draft 生成成片时不要再传 tools");
    params.tools = tools;
  }

  if (context.store && context.user && draftTaskCount) {
    rewriteOfficialDraftTasks(params, context.store, context.user, fail);
  }
  return { modelName, modelDef, params };
}


function resolutionPriceTier(resolution) {
  const res = String(resolution || "").toLowerCase();
  if (res === "4k" || res === "uhd" || res === "2160p") return "uhd";
  if (res === "1080p" || res === "hd") return "hd";
  return "std";
}

function arkPriceCnyPerMTokens(modelDef, resolution, hasVideoInput) {
  const table = modelDef?.priceCnyPerMTokens || {};
  const tier = resolutionPriceTier(resolution);
  if (tier === "uhd") {
    const priced = hasVideoInput ? table.videoInputUhd : table.uhd;
    return priced;
  }
  if (tier === "hd") return hasVideoInput ? table.videoInputHd : table.hd;
  return hasVideoInput ? table.videoInputStd : table.std;
}

// 1 元 = qiniuCnyToCredits(1) Token，与平台既有媒体换算一致（500000 / USD_CNY_RATE）。
function arkCnyToCredits(cny) {
  const value = Number(cny);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return qiniuCnyToCredits(value);
}

function arkQuote(modelDef, params) {
  const hasVideoInput = params.inheritedHasVideoInput !== undefined ? Boolean(params.inheritedHasVideoInput) : (params.content || []).some((item) => item.type === "video_url");
  const resolution = params.resolution || (params.draft ? "480p" : ARK_DEFAULTS.resolution);
  const tokensPerSecond = ARK_HOLD_TOKENS_PER_SECOND[resolution]
    || (resolutionPriceTier(resolution) === "uhd" ? ARK_HOLD_TOKENS_PER_SECOND["4k"] : ARK_HOLD_TOKENS_PER_SECOND["1080p"]);
  const holdSeconds = arkQuoteHoldSeconds(modelDef, params);
  const holdTokens = tokensPerSecond * holdSeconds * (hasVideoInput ? 2 : 1);
  // 冻结按非视频输入档（单价更高）估算，宁多勿少。
  const holdPrice = arkPriceCnyPerMTokens(modelDef, resolution, false);
  const cost = arkCnyToCredits((holdTokens * holdPrice) / 1_000_000);
  return { configured: cost > 0, units: holdTokens, unit: "token", rate: holdPrice, cost, hasVideoInput, label: `${holdPrice} 元/百万 tokens` };
}

// 按 Totas 返回 usage 实际结算：少于冻结则全额退回冻结再按实际扣，多于冻结则补扣差额。
// 返回 true 表示可以标记 settled；false 表示调账未完成，保持 reserved 等待下次轮询/恢复重试。
async function settleUsagePricedMedia(store, task) {
  const pricing = task.usagePricing;
  const billing = task.billing;
  const user = store.users.find((item) => item.id === task.userId);
  if (!user) return false;
  const usage = task.upstream?.usage || {};
  const tokens = Math.max(Number(usage.total_tokens || 0), Number(usage.completion_tokens || 0));
  const hold = Number(billing.reservedCost ?? billing.cost ?? 0);
  billing.reservedCost = hold;
  if (!(tokens > 0)) {
    billing.usageMissing = true; // 无 usage 时按冻结额结算（不少收），留待人工核对
    return true;
  }
  const resolution = task.upstream?.resolution || task.arkRequest?.resolution;
  const price = arkPriceCnyPerMTokens(ARK_SEEDANCE_MODELS[pricing.model] || {}, resolution, Boolean(pricing.hasVideoInput));
  const actual = arkCnyToCredits((tokens * price) / 1_000_000);
  billing.actualTokens = tokens;
  billing.priceCnyPerMTokens = price;
  billing.actualCostCny = Math.round(tokens * price) / 1_000_000;
  billing.finalCost = actual;
  const debitOperationId = billing.debitOperationId || `media:${task.id}:reserve`;
  try {
    if (actual < hold) {
      billing.refundOperationId = `media:${task.id}:refund`;
      billing.finalDebitOperationId = `media:${task.id}:final`;
      billing.adjustStatus = "pending";
      await saveStore(store);
      await syncGatewayQuota(user, hold, {
        refund: true, kind: "media_refund", operationId: billing.refundOperationId,
        relatedOperationId: debitOperationId, allowInactive: true,
      });
      if (actual > 0) {
        await syncGatewayQuota(user, -actual, { kind: "media_debit", operationId: billing.finalDebitOperationId });
      }
      billing.refundedHold = hold;
    } else if (actual > hold) {
      billing.supplementOperationId = `media:${task.id}:supplement`;
      billing.adjustStatus = "pending";
      await saveStore(store);
      await syncGatewayQuota(user, -(actual - hold), { kind: "media_debit", operationId: billing.supplementOperationId });
    }
  } catch (error) {
    billing.adjustError = safeBillingError(error, "Media usage settlement failed");
    billing.updatedAt = now();
    await saveStore(store);
    return false;
  }
  billing.adjustStatus = "done";
  delete billing.adjustError;
  billing.cost = actual;
  billing.units = tokens;
  billing.unit = "token";
  billing.rate = price;
  return true;
}

function pickTotasTaskMeta(payload = {}) {
  const pick = {};
  for (const key of ["status", "usage", "seed", "resolution", "ratio", "duration", "framespersecond", "generate_audio", "created_at", "updated_at", "draft", "output_format", "execution_expires_after", "priority", "safety_identifier", "tools", "watermark", "service_tier"]) {
    if (payload[key] !== undefined) pick[key] = payload[key];
  }
  if (payload.content?.last_frame_url) pick.last_frame_url = payload.content.last_frame_url;
  return pick;
}

function arkStatus(task) {
  const raw = String(task.upstream?.status || "").toLowerCase();
  if (["queued", "running", "succeeded", "failed", "expired", "cancelled"].includes(raw)) return raw;
  const status = String(task.status || "").toLowerCase();
  if (["succeed", "succeeded", "completed"].includes(status)) return "succeeded";
  if (["failed", "cancelled"].includes(status)) return "failed";
  if (["queued", "reserve_pending", "reserved", "provider_calling", "provider_returned"].includes(status)) return "queued";
  return "running";
}

function arkTaskErrorMessage(task) {
  const raw = String(task.error || "").replace(/\s*Request\s*id\s*:\s*\S+/gi, "").trim();
  let msg = "";
  if (!raw) msg = "视频生成任务失败";
  else if (/[\u4e00-\u9fa5]/.test(raw) && !/upstream|Request id|\{/i.test(raw)) msg = raw;
  else {
    for (const [re, mapped] of ARK_UPSTREAM_ERROR_MAP) {
      if (re.test(raw)) { msg = mapped; break; }
    }
    if (!msg) msg = "视频生成任务失败，请调整参数或素材后重试";
  }
  if (!/退回冻结|已退款|全额退/.test(msg)) {
    msg = `${msg.replace(/[。；;\s]+$/u, "")}；已退回冻结金额`;
  }
  return msg;
}

function arkTaskView(task) {
  const meta = task.upstream || {};
  const request = task.arkRequest || {};
  const status = arkStatus(task);
  const view = {
    id: task.id,
    model: task.arkModel || String(task.model || "").replace(/^totas\//, ""),
    status,
    created_at: Math.floor(new Date(task.createdAt).getTime() / 1000) || null,
    updated_at: Math.floor(new Date(task.updatedAt).getTime() / 1000) || null,
    resolution: meta.resolution ?? request.resolution,
    ratio: meta.ratio ?? request.ratio,
    duration: meta.duration ?? request.duration,
    generate_audio: meta.generate_audio ?? request.generate_audio,
  };
  for (const key of ["draft", "output_format", "execution_expires_after", "priority", "safety_identifier", "tools", "watermark"]) {
    if (meta[key] !== undefined) view[key] = meta[key];
    else if (request[key] !== undefined) view[key] = request[key];
  }
  if (meta.seed !== undefined) view.seed = meta.seed;
  if (meta.framespersecond !== undefined) view.framespersecond = meta.framespersecond;
  const videoUrl = task.result?.[0]?.url;
  if (videoUrl) view.content = { video_url: videoUrl, ...(meta.last_frame_url ? { last_frame_url: meta.last_frame_url } : {}) };
  if (meta.usage) view.usage = meta.usage;
  if (task.billing) {
    // 对外只返回人民币金额;内部 Token 账本字段不外露
    const b = task.billing;
    const frozen = b.status === "reserved" || b.status === "reserve_pending" || b.status === "review_pending";
    view.billing = { currency: "CNY", status: b.status, cost_cny: frozen || b.status === "refunded" ? 0 : creditsToCny(b.cost) };
    if (b.reservedCost !== undefined) view.billing.frozen_cny = frozen ? creditsToCny(b.reservedCost) : 0;
    if (b.priceCnyPerMTokens !== undefined) view.billing.price_cny_per_million_tokens = b.priceCnyPerMTokens;
  }
  if (status === "failed" || status === "expired") view.error = { code: "TaskFailed", message: arkTaskErrorMessage(task) };
  return view;
}

// ===== 素材库（用户自建素材）：盈倍云 API Key / 控制台会话 → Totas 素材库（火山 V4 签名）=====
// 对外：POST /api/v3/assets?Action=<Action>&Version=2024-01-01（Bearer 盈倍云 API Key）
//       POST /api/customer/assets  { Action, ...参数 }（控制台会话）
// 素材库按通道平行保存：未带 model 时走画质增强版素材库；带这些模型 ID 时走对应素材适配（素材 ID 按模型隔离，不可与画质增强版混用）。
const ASSET_API_PATH = "/api/v3/assets";
const ASSET_UPSTREAM_HOST = (process.env.TOTAS_ASSET_ENDPOINT || "https://api.totas.cn").replace(/\/+$/, "");
const ASSET_VERSION = "2024-01-01";
const ASSET_PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || "https://www.ybyun.com.cn").replace(/\/+$/, "");
const ASSET_MEDIA_HOST = (process.env.TOTAS_ASSET_MEDIA_HOST || "https://totas.cn").replace(/\/+$/, "");
const ASSET_MAX_GROUPS_PER_USER = 100;
const ASSET_MAX_ASSETS_PER_USER = 1000;
const ASSET_ACTIONS = Object.freeze([
  "CreateAssetGroup", "GetAssetGroup", "ListAssetGroups", "UpdateAssetGroup", "DeleteAssetGroup",
  "CreateAsset", "GetAsset", "ListAssets", "UpdateAsset", "DeleteAsset",
  "CreateVisualValidateSession", "GetVisualValidateResult",
]);
const ASSET_GROUP_TYPES = Object.freeze(["AIGC", "LivenessFace"]);
const ASSET_MAX_LIVENESS_GROUPS_PER_USER = 100;
const assetRateLimiter = createWindowRateLimiter({ limit: 300, windowMs: 10 * 60_000 });
let assetCredCache = null;

function assetCredentials() {
  if (assetCredCache) return assetCredCache;
  let ak = process.env.TOTAS_ASSET_AK || "";
  let sk = process.env.TOTAS_ASSET_SK || "";
  if (!ak || !sk) {
    try {
      const raw = JSON.parse(readFileSync(join(DATA_DIR, ".totas-asset.json"), "utf8"));
      ak = String(raw.ak || ""); sk = String(raw.sk || "");
    } catch { return null; }
  }
  if (!ak || !sk) return null;
  assetCredCache = { ak, sk };
  return assetCredCache;
}

function assetSha256Hex(value) { return createHash("sha256").update(value).digest("hex"); }
function assetHmac(key, value) { return createHmac("sha256", key).update(value).digest(); }

async function assetUpstreamCall(action, body) {
  const cred = assetCredentials();
  if (!cred) { const e = new Error("素材库暂未开通，请联系平台"); e.status = 503; e.code = "ServiceUnavailable"; throw e; }
  const url = new URL(`${ASSET_UPSTREAM_HOST}/?Action=${encodeURIComponent(action)}&Version=${ASSET_VERSION}`);
  const bodyStr = JSON.stringify(body || {});
  const xDate = new Date().toISOString().replace(/[:-]/g, "").replace(/\.\d{3}/, "");
  const shortDate = xDate.slice(0, 8);
  const payloadHash = assetSha256Hex(bodyStr);
  const signed = ["host", "x-date", "x-content-sha256", "content-type"];
  const values = { host: url.host, "x-date": xDate, "x-content-sha256": payloadHash, "content-type": "application/json" };
  const canonical = ["POST", url.pathname || "/", url.searchParams.toString().replace(/\+/g, "%20"),
    signed.map((n) => `${n}:${values[n]}`).join("\n") + "\n", signed.join(";"), payloadHash].join("\n");
  const scope = `${shortDate}/cn-beijing/ark/request`;
  const stringToSign = ["HMAC-SHA256", xDate, scope, assetSha256Hex(canonical)].join("\n");
  const key = assetHmac(assetHmac(assetHmac(assetHmac(cred.sk, shortDate), "cn-beijing"), "ark"), "request");
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", "X-Date": xDate, "X-Content-Sha256": payloadHash,
        Authorization: `HMAC-SHA256 Credential=${cred.ak}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${signature}`,
      },
      body: bodyStr,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    const e = new Error("素材库服务暂时不可用，请稍后重试"); e.status = 502; e.code = "UpstreamError"; throw e;
  }
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ignore */ }
  const upstreamError = data?.ResponseMetadata?.Error;
  if (!response.ok || upstreamError || !data) {
    const e = new Error(assetSafeMessage(upstreamError?.Message || data?.message) || "素材库请求失败，请稍后重试");
    e.status = response.status >= 400 && response.status < 500 ? 400 : (response.ok ? 400 : 502);
    e.code = upstreamError?.Code || (response.status >= 500 ? "UpstreamError" : "InvalidParameter");
    console.error(`[assets] ${action} upstream error http=${response.status} code=${e.code}`);
    throw e;
  }
  return data.Result || {};
}

function assetSafeMessage(message) {
  return String(message || "").replace(/https?:\/\/[^\s"']+/gi, "").replace(/totas|kuntu|\[MDO\]/gi, "").slice(0, 300).trim();
}

function assetFail(status, code, message) { const e = new Error(message); e.status = status; e.code = code; throw e; }

function assetStr(value, field, { max, required = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (required) assetFail(400, "InvalidParameter", `${field} 不能为空`);
    return undefined;
  }
  const s = String(value).trim();
  if (required && !s) assetFail(400, "InvalidParameter", `${field} 不能为空`);
  if (max && s.length > max) assetFail(400, "InvalidParameter", `${field} 不能超过 ${max} 个字符`);
  return s;
}

function assetPage(body) {
  const pageNumber = body.PageNumber === undefined ? 1 : Number(body.PageNumber);
  const pageSize = body.PageSize === undefined ? 20 : Number(body.PageSize);
  if (!Number.isInteger(pageNumber) || pageNumber < 1) assetFail(400, "InvalidParameter", "PageNumber 必须是从 1 开始的整数");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) assetFail(400, "InvalidParameter", "PageSize 必须是 1-100 的整数");
  const out = { PageNumber: pageNumber, PageSize: pageSize };
  if (body.SortBy !== undefined) {
    if (!["CreateTime", "UpdateTime", "GroupId"].includes(String(body.SortBy))) assetFail(400, "InvalidParameter", "SortBy 只能是 CreateTime / UpdateTime / GroupId");
    out.SortBy = String(body.SortBy);
  }
  if (body.SortOrder !== undefined) {
    if (!["Desc", "Asc"].includes(String(body.SortOrder))) assetFail(400, "InvalidParameter", "SortOrder 只能是 Desc / Asc");
    out.SortOrder = String(body.SortOrder);
  }
  return out;
}

function assetClean(item) {
  if (!item || typeof item !== "object") return item;
  const { ProjectName, ...rest } = item;
  if (rest.URL !== undefined) {
    const m = /\/media\/assets\/(ma-[A-Za-z0-9-]+)$/.exec(String(rest.URL || ""));
    if (m) rest.URL = `${ASSET_PUBLIC_BASE}${ASSET_API_PATH}/media/${m[1]}`;
    else delete rest.URL;
  }
  return rest;
}

function ensureAssetStore(store) {
  if (!Array.isArray(store.assetGroups)) store.assetGroups = [];
  if (!Array.isArray(store.assets)) store.assets = [];
  if (!Array.isArray(store.visualValidateSessions)) store.visualValidateSessions = [];
}

function assetGroupTypeOf(group) {
  const t = String(group?.groupType || "AIGC");
  return ASSET_GROUP_TYPES.includes(t) ? t : "AIGC";
}

function ownedGroupsOfType(store, user, groupType) {
  return store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt && isTotasAssetRecord(g) && assetGroupTypeOf(g) === groupType);
}

function ownedAssetGroup(store, user, groupId) {
  const gid = String(groupId || "");
  return store.assetGroups.find((g) => g.id === gid && g.userId === user.id && !g.deletedAt && isTotasAssetRecord(g)) || null;
}

function ownedAsset(store, user, assetId) {
  const aid = String(assetId || "");
  return store.assets.find((a) => a.id === aid && a.userId === user.id && !a.deletedAt && isTotasAssetRecord(a)) || null;
}

// 视频任务里 asset://ID 的归属校验：只允许引用本人通过素材库创建的素材。
function contentHasAssetRefs(content) {
  return (content || []).some((item) => {
    const url = item?.[item?.type]?.url;
    return typeof url === "string" && url.startsWith("asset://");
  });
}

function assetRefsNotOwned(store, user, content) {
  ensureAssetStore(store);
  const bad = [];
  for (const item of content || []) {
    const url = item?.[item?.type]?.url;
    if (typeof url === "string" && url.startsWith("asset://")) {
      const aid = url.slice("asset://".length);
      if (!ownedAsset(store, user, aid)) bad.push(aid);
    }
  }
  return bad;
}

async function runAssetAction(store, user, action, body, request = null) {
  ensureAssetStore(store);
  body = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const officialModel = officialAssetModelFromRequest(request, body);
  if (officialModel) {
    if (!getModellandMediaUpstream()) assetFail(503, "ServiceUnavailable", "该模型素材通道尚未配置");
    return runOfficialAssetAction(store, user, action, body, officialModel);
  }
  const P = { ProjectName: "default" };
  const notFound = (what) => assetFail(404, "NotFound", `${what}不存在`);
  switch (action) {
    case "CreateAssetGroup": {
      const Name = assetStr(body.Name, "Name", { max: 64, required: true });
      const Description = assetStr(body.Description, "Description", { max: 300 });
      const groupType = body.GroupType === undefined ? "AIGC" : String(body.GroupType);
      if (groupType !== "AIGC") {
        assetFail(400, "InvalidParameter", "GroupType 只支持 AIGC；真人素材组请走 CreateVisualValidateSession → GetVisualValidateResult，不能手建 LivenessFace");
      }
      const count = ownedGroupsOfType(store, user, "AIGC").length;
      if (count >= ASSET_MAX_GROUPS_PER_USER) assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_GROUPS_PER_USER} 个 AIGC 素材组`);
      const result = await assetUpstreamCall(action, { Name, GroupType: "AIGC", ...(Description ? { Description } : {}), ...P });
      if (!result.Id) assetFail(502, "UpstreamError", "素材组创建失败，请稍后重试");
      store.assetGroups.push({ id: String(result.Id), userId: user.id, name: Name, groupType: "AIGC", createdAt: now() });
      await saveStore(store);
      return { Id: result.Id, Name, GroupType: "AIGC" };
    }
    case "GetAssetGroup": {
      if (!ownedAssetGroup(store, user, body.Id)) notFound("素材组");
      return assetClean(await assetUpstreamCall(action, { Id: String(body.Id), ...P }));
    }
    case "UpdateAssetGroup": {
      if (!ownedAssetGroup(store, user, body.Id)) notFound("素材组");
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const Description = assetStr(body.Description, "Description", { max: 300 });
      const result = await assetUpstreamCall(action, { Id: String(body.Id), ...(Name ? { Name } : {}), ...(Description !== undefined ? { Description } : {}), ...P });
      const g = ownedAssetGroup(store, user, body.Id);
      if (g && Name) g.name = Name;
      await saveStore(store);
      return { Id: result.Id || String(body.Id) };
    }
    case "DeleteAssetGroup": {
      const g = ownedAssetGroup(store, user, body.Id);
      if (!g) notFound("素材组");
      await assetUpstreamCall(action, { Id: g.id, ...P });
      const at = now();
      g.deletedAt = at;
      for (const a of store.assets) if (a.groupId === g.id && a.userId === user.id && !a.deletedAt) a.deletedAt = at;
      await saveStore(store);
      return {};
    }
    case "ListAssetGroups": {
      const page = assetPage(body);
      const filter = body.Filter && typeof body.Filter === "object" ? body.Filter : {};
      let wantType = filter.GroupType === undefined || filter.GroupType === "" ? null : String(filter.GroupType);
      if (wantType && !ASSET_GROUP_TYPES.includes(wantType)) {
        assetFail(400, "InvalidParameter", "Filter.GroupType 只能是 AIGC 或 LivenessFace");
      }
      const types = wantType ? [wantType] : ["AIGC", "LivenessFace"];
      let ids = store.assetGroups
        .filter((g) => g.userId === user.id && !g.deletedAt && isTotasAssetRecord(g) && types.includes(assetGroupTypeOf(g)))
        .map((g) => g.id);
      if (Array.isArray(filter.GroupIds)) {
        const want = new Set(filter.GroupIds.map(String));
        ids = ids.filter((x) => want.has(x));
      }
      if (!ids.length) return { Items: [], TotalCount: 0, ...page };
      const Name = assetStr(filter.Name, "Filter.Name", { max: 64 });
      const own = new Set(ids);
      const items = [];
      let total = 0;
      for (const gt of types) {
        const typeIds = store.assetGroups
          .filter((g) => own.has(g.id) && assetGroupTypeOf(g) === gt)
          .map((g) => g.id);
        if (!typeIds.length) continue;
        const result = await assetUpstreamCall(action, {
          Filter: { GroupType: gt, GroupIds: typeIds, ...(Name ? { Name } : {}) },
          ...page,
          ...P,
        });
        for (const x of result.Items || []) {
          if (own.has(String(x.Id))) items.push(assetClean(x));
        }
        total += Number(result.TotalCount ?? 0);
      }
      return { Items: items, TotalCount: total || items.length, PageNumber: page.PageNumber, PageSize: page.PageSize };
    }
    case "CreateAsset": {
      const g = ownedAssetGroup(store, user, body.GroupId);
      if (!g) notFound("素材组");
      const AssetType = String(body.AssetType || "");
      if (!["Image", "Video", "Audio"].includes(AssetType)) assetFail(400, "InvalidParameter", "AssetType 只能是 Image / Video / Audio");
      const URLValue = String(body.URL || "").trim();
      if (!/^https:\/\/[^\s]+$/i.test(URLValue)) assetFail(400, "InvalidParameter", "URL 必须是公网可访问的 https 地址");
      try {
        const host = new URL(URLValue).hostname.toLowerCase();
        if (host === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
          assetFail(400, "InvalidParameter", "URL 不能是本地或内网地址");
        }
      } catch (error) { if (error.code) throw error; assetFail(400, "InvalidParameter", "URL 格式不正确"); }
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const count = store.assets.filter((a) => a.userId === user.id && !a.deletedAt).length;
      if (count >= ASSET_MAX_ASSETS_PER_USER) assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_ASSETS_PER_USER} 个素材`);
      const result = await assetUpstreamCall(action, { GroupId: g.id, AssetType, URL: URLValue, ...(Name ? { Name } : {}), ...P });
      if (!result.Id) assetFail(502, "UpstreamError", "素材创建失败，请稍后重试");
      store.assets.push({ id: String(result.Id), groupId: g.id, userId: user.id, assetType: AssetType, createdAt: now() });
      await saveStore(store);
      return assetClean({ ...result, GroupId: result.GroupId || g.id, AssetType: result.AssetType || AssetType });
    }
    case "GetAsset": {
      if (!ownedAsset(store, user, body.Id)) notFound("素材");
      return assetClean(await assetUpstreamCall(action, { Id: String(body.Id), ...P }));
    }
    case "UpdateAsset": {
      if (!ownedAsset(store, user, body.Id)) notFound("素材");
      const Name = assetStr(body.Name, "Name", { max: 64 });
      const result = await assetUpstreamCall(action, { Id: String(body.Id), ...(Name ? { Name } : {}), ...P });
      return { Id: result.Id || String(body.Id) };
    }
    case "DeleteAsset": {
      const a = ownedAsset(store, user, body.Id);
      if (!a) notFound("素材");
      await assetUpstreamCall(action, { Id: a.id, ...P });
      a.deletedAt = now();
      await saveStore(store);
      return {};
    }
    case "ListAssets": {
      const page = assetPage(body);
      const filter = body.Filter && typeof body.Filter === "object" ? body.Filter : {};
      let ids = store.assetGroups.filter((g) => g.userId === user.id && !g.deletedAt && isTotasAssetRecord(g)).map((g) => g.id);
      if (Array.isArray(filter.GroupIds)) { const want = new Set(filter.GroupIds.map(String)); ids = ids.filter((x) => want.has(x)); }
      if (!ids.length) return { Items: [], TotalCount: 0, ...page };
      const own = new Set(ids);
      const statuses = Array.isArray(filter.Statuses) ? filter.Statuses.map(String) : null;
      if (statuses && statuses.some((s) => !["Active", "Processing", "Failed"].includes(s))) {
        assetFail(400, "InvalidParameter", "Filter.Statuses 只能包含 Active / Processing / Failed");
      }
      const Name = assetStr(filter.Name, "Filter.Name", { max: 64 });
      const items = [];
      let total = 0;
      for (const gt of ASSET_GROUP_TYPES) {
        const typeIds = store.assetGroups
          .filter((g) => own.has(g.id) && assetGroupTypeOf(g) === gt)
          .map((g) => g.id);
        if (!typeIds.length) continue;
        const up = { GroupType: gt, GroupIds: typeIds };
        if (statuses) up.Statuses = statuses;
        if (Name) up.Name = Name;
        const result = await assetUpstreamCall(action, { Filter: up, ...page, ...P });
        for (const x of result.Items || []) {
          if (own.has(String(x.GroupId))) items.push(assetClean(x));
        }
        total += Number(result.TotalCount ?? 0);
      }
      return { Items: items, TotalCount: total || items.length, PageNumber: page.PageNumber, PageSize: page.PageSize };
    }
    case "CreateVisualValidateSession": {
      // CallbackURL 线上仍必填（公网 https）；同一账号可多次创建会话，为不同真人各建一组 LivenessFace
      const CallbackURL = assetStr(body.CallbackURL, "CallbackURL", { max: 2048, required: true });
      if (!/^https:\/\/[^\s]+$/i.test(CallbackURL)) assetFail(400, "InvalidParameter", "CallbackURL 必须是公网可访问的 https 地址");
      try {
        const host = new URL(CallbackURL).hostname.toLowerCase();
        if (host === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host.endsWith(".local") || host.endsWith(".internal")) {
          assetFail(400, "InvalidParameter", "CallbackURL 不能是本地或内网地址");
        }
      } catch (error) { if (error.code) throw error; assetFail(400, "InvalidParameter", "CallbackURL 格式不正确"); }
      const ProjectName = assetStr(body.ProjectName, "ProjectName", { max: 128 }) || "default";
      // 可选：给本次核验的真人起名，便于同一账号下区分多人（仅存平台侧；不传则默认「真人核验」）
      const personName = assetStr(body.Name, "Name", { max: 64 });
      const livenessCount = ownedGroupsOfType(store, user, "LivenessFace").length;
      if (livenessCount >= ASSET_MAX_LIVENESS_GROUPS_PER_USER) {
        assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_LIVENESS_GROUPS_PER_USER} 个真人素材组（每位真人各占一组；请删除不用的组后再核验新人）`);
      }
      const cutoff = Date.now() - 40 * 60_000;
      // 只清过期/已领取会话；未消费会话可并存，支持同一账号并行核验多人
      store.visualValidateSessions = store.visualValidateSessions.filter((s) => {
        const t = Date.parse(s.createdAt || 0);
        return Number.isFinite(t) && t >= cutoff && !s.consumedAt;
      });
      const upstreamBody = { ProjectName, CallbackURL };
      const result = await assetUpstreamCall(action, upstreamBody);
      const bytedToken = String(result.BytedToken || "");
      const h5Link = String(result.H5Link || "");
      if (!bytedToken || !h5Link) assetFail(502, "UpstreamError", "创建真人核验会话失败，请稍后重试");
      store.visualValidateSessions.push({
        tokenHash: assetSha256Hex(bytedToken),
        userId: user.id,
        callbackURL: CallbackURL || "",
        projectName: ProjectName,
        personName: personName || "",
        createdAt: now(),
      });
      await saveStore(store);
      console.log(`[assets] CreateVisualValidateSession user=${user.id} tokenHash=${assetSha256Hex(bytedToken).slice(0, 12)} name=${personName || "-"} openSessions=${store.visualValidateSessions.filter((s) => s.userId === user.id && !s.consumedAt).length}`);
      const out = {
        BytedToken: bytedToken,
        H5Link: h5Link,
      };
      const echoed = result.CallbackURL || CallbackURL;
      if (echoed) out.CallbackURL = echoed;
      if (personName) out.Name = personName;
      return out;
    }
    case "GetVisualValidateResult": {
      const BytedToken = assetStr(body.BytedToken, "BytedToken", { max: 512, required: true });
      const tokenHash = assetSha256Hex(BytedToken);
      const session = store.visualValidateSessions.find((s) => s.tokenHash === tokenHash && !s.consumedAt);
      if (!session) assetFail(400, "InvalidParameter", "BytedToken 无效、已过期或不属于当前账号，请重新 CreateVisualValidateSession");
      if (session.userId !== user.id) assetFail(403, "Forbidden", "BytedToken 不属于当前账号");
      const createdMs = Date.parse(session.createdAt || 0);
      if (!Number.isFinite(createdMs) || Date.now() - createdMs > 35 * 60_000) {
        assetFail(400, "InvalidParameter", "BytedToken 已过期（约 30 分钟），请重新创建核验会话");
      }
      const ProjectName = assetStr(body.ProjectName, "ProjectName", { max: 128 }) || session.projectName || "default";
      // 领取时可再传 Name 覆盖创建会话时的备注，便于同一账号区分多位真人
      const personName = assetStr(body.Name, "Name", { max: 64 }) || session.personName || "";
      const result = await assetUpstreamCall(action, { BytedToken, ProjectName });
      const groupId = String(result.GroupId || "");
      if (!groupId) assetFail(400, "InvalidParameter", "核验尚未完成或未通过，请确认本人已在 H5 完成活体后再查");
      const existing = store.assetGroups.find((g) => g.id === groupId && !g.deletedAt);
      if (existing && existing.userId !== user.id) {
        assetFail(409, "Conflict", "该真人素材组已归属其他账号");
      }
      const displayName = personName || "真人核验";
      if (!existing) {
        const count = ownedGroupsOfType(store, user, "LivenessFace").length;
        if (count >= ASSET_MAX_LIVENESS_GROUPS_PER_USER) {
          assetFail(400, "QuotaExceeded", `每个账号最多 ${ASSET_MAX_LIVENESS_GROUPS_PER_USER} 个真人素材组（每位真人各占一组）`);
        }
        store.assetGroups.push({
          id: groupId,
          userId: user.id,
          name: displayName,
          groupType: "LivenessFace",
          createdAt: now(),
          fromVisualValidate: true,
        });
      } else {
        if (assetGroupTypeOf(existing) !== "LivenessFace") existing.groupType = "LivenessFace";
        if (personName) existing.name = personName;
      }
      // 尽量把备注名同步到素材组，方便 ListAssetGroups 区分多人；失败不影响领取
      if (displayName && displayName !== "LivenessFace") {
        try {
          await assetUpstreamCall("UpdateAssetGroup", { Id: groupId, Name: displayName, ProjectName });
        } catch (err) {
          console.warn(`[assets] GetVisualValidateResult rename group=${groupId} skipped: ${err?.code || err?.message || err}`);
        }
      }
      session.consumedAt = now();
      session.groupId = groupId;
      if (personName) session.personName = personName;
      await saveStore(store);
      const livenessOwned = ownedGroupsOfType(store, user, "LivenessFace").length;
      console.log(`[assets] GetVisualValidateResult user=${user.id} group=${groupId} name=${displayName} livenessGroups=${livenessOwned}`);
      return { GroupId: groupId, Name: displayName, GroupType: "LivenessFace" };
    }
    default:
      return assetFail(400, "InvalidAction", `不支持的 Action，可用：${ASSET_ACTIONS.join(", ")}`);
  }
}

function assetSniffType(buf, assetType) {
  const h = buf.subarray(0, 12);
  if (h[0] === 0x89 && h[1] === 0x50) return "image/png";
  if (h[0] === 0xff && h[1] === 0xd8) return "image/jpeg";
  if (h.subarray(0, 3).toString() === "GIF") return "image/gif";
  if (h.subarray(0, 4).toString() === "RIFF" && h.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (h.subarray(0, 4).toString() === "RIFF" && h.subarray(8, 12).toString() === "WAVE") return "audio/wav";
  if (h.subarray(4, 8).toString() === "ftyp") return assetType === "Audio" ? "audio/mp4" : "video/mp4";
  if (h.subarray(0, 3).toString() === "ID3" || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  return "application/octet-stream";
}

// 素材文件代理：只对平台素材库登记过、未删除的素材 ID 生效，不暴露上游地址。
async function assetMediaApi(req, res, store, assetId) {
  ensureAssetStore(store);
  if (req.method !== "GET" && req.method !== "HEAD") return arkError(res, 405, "MethodNotAllowed", "仅支持 GET");
  const a = store.assets.find((x) => x.id === assetId && !x.deletedAt);
  if (!a) return arkError(res, 404, "NotFound", "素材不存在");
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    const up = await fetch(`${ASSET_MEDIA_HOST}/media/assets/${encodeURIComponent(a.id)}`, { signal: ctl.signal });
    if (!up.ok) { clearTimeout(timer); return arkError(res, up.status === 404 ? 404 : 502, up.status === 404 ? "NotFound" : "UpstreamError", up.status === 404 ? "素材文件不存在" : "素材文件暂时无法读取"); }
    const buf = Buffer.from(await up.arrayBuffer());
    clearTimeout(timer);
    res.writeHead(200, { "content-type": assetSniffType(buf, a.assetType), "content-length": buf.length, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" });
    return res.end(req.method === "HEAD" ? undefined : buf);
  } catch {
    return arkError(res, 502, "UpstreamError", "素材文件暂时无法读取");
  }
}

async function assetsApi(req, res, store) {
  const rawKey = arkBearer(req);
  if (!rawKey) return arkError(res, 401, "AuthenticationError", "缺少 Authorization: Bearer <盈倍云 API Key>");
  const owner = findApiKeyOwner(store.users, rawKey, { activeOnly: true });
  if (!owner) return arkError(res, 401, "AuthenticationError", "API Key 无效或已停用");
  const { user } = owner;
  if (user.status !== "active") return arkError(res, 403, "AccountDisabled", "账号已停用");
  if (req.method !== "POST") return arkError(res, 405, "MethodNotAllowed", "素材库接口仅支持 POST");
  const url = new URL(req.url, "http://localhost");
  const action = String(url.searchParams.get("Action") || "");
  const version = url.searchParams.get("Version");
  if (version && version !== ASSET_VERSION) return arkError(res, 400, "InvalidParameter", `Version 固定为 ${ASSET_VERSION}`);
  if (!ASSET_ACTIONS.includes(action)) return arkError(res, 400, "InvalidAction", `不支持的 Action，可用：${ASSET_ACTIONS.join(", ")}`);
  const rl = assetRateLimiter.consume(`${user.id}:assets`);
  if (!rl.allowed) return arkError(res, 429, "RateLimitExceeded", "请求过于频繁，请稍后再试");
  const body = await readBody(req);
  try {
    const result = await runAssetAction(store, user, action, body || {}, req);
    return send(res, 200, { ResponseMetadata: { RequestId: id("req"), Action: action, Version: ASSET_VERSION }, Result: result }, { "cache-control": "no-store" });
  } catch (error) {
    const status = error.status || 500;
    return arkError(res, status, error.code || "InternalError", status >= 500 && !error.code ? "素材库服务异常，请稍后重试" : error.message);
  }
}

async function arkCompatVideoApi(req, res, pathname, store) {
  const rawKey = arkBearer(req);
  if (!rawKey) return arkError(res, 401, "AuthenticationError", "缺少 Authorization: Bearer <盈倍云 API Key>");
  const owner = findApiKeyOwner(store.users, rawKey, { activeOnly: true });
  if (!owner) return arkError(res, 401, "AuthenticationError", "API Key 无效或已停用");
  const { user, key } = owner;
  if (user.status !== "active") return arkError(res, 403, "AccountDisabled", "账号已停用");

  if (pathname === ARK_TASKS_PATH && req.method === "POST") {
    const body = await readBody(req);
    let normalized;
    try { normalized = normalizeArkVideoRequest(body || {}, { store, user }); } catch (error) {
      return arkError(res, error.status || 400, "InvalidParameter", error.message);
    }
    const { modelName, modelDef, params } = normalized;
    const assetCheck = assetRefsNotAllowed(store, user, params.content, modelDef);
    if (assetCheck.missing.length) {
      return arkError(res, 400, "InvalidParameter", "引用的素材不存在或不属于当前账号，请使用本账号素材库中的素材 ID");
    }
    if (assetCheck.mismatch.length) {
      return arkError(res, 400, "InvalidParameter", "该素材与当前视频通道或模型不匹配（带日期的模型须使用同一模型素材库中的 asset://，画质增强版须使用画质增强版素材库）");
    }
    const limits = (key.modelLimits || []).map(String).filter(Boolean);
    if (!apiKeyAllowsSeedanceModel(limits, modelName, modelDef.id)) {
      return arkError(res, 403, "ModelNotAllowed", `该 API Key 无权调用 ${modelName}`);
    }
    const provider = seedanceProviderOf(modelDef);
    const upstream = getSeedanceMediaUpstream(provider);
    if (!upstream) return arkError(res, 503, "ServiceUnavailable", "视频通道尚未配置");
    const model = { id: modelDef.id || modelName, provider, kind: "video", upstreamModel: modelDef.upstreamModel || modelName };
    const quote = arkQuote(modelDef, params);
    if (!quote.configured || !(Number(quote.cost) > 0)) {
      return arkError(res, 503, "PriceNotConfigured", `${modelName} 的计费价格尚未配置，请联系管理员`);
    }
    let clientRequestId;
    try {
      clientRequestId = normalizeMediaRequestId(req.headers["x-request-id"] || body.request_id || id("arkreq"));
    } catch (error) {
      return arkError(res, 400, "InvalidParameter", error.message);
    }
    const requestFingerprint = buildMediaRequestFingerprint({
      kind: "video", model: model.id, prompt: JSON.stringify(params), size: params.resolution, seconds: params.duration, mode: "ark",
    });
    const existingRequest = findMediaRequest(store.mediaTasks, { userId: user.id, kind: "video", clientRequestId, requestFingerprint });
    if (existingRequest.conflict) return arkError(res, 409, "Conflict", "X-Request-Id 已用于不同的请求");
    if (existingRequest.task) return send(res, 200, arkTaskView(existingRequest.task), { "cache-control": "no-store" });

    const task = {
      id: `media_${sha256(`${user.id}:video:${clientRequestId}`).slice(0, 32)}`,
      clientRequestId,
      requestFingerprint,
      providerId: null, provider, userId: user.id, keyId: key.id, kind: "video", model: model.id,
      arkModel: modelName, source: "ark-api",
      usagePricing: { model: modelName, hasVideoInput: quote.hasVideoInput },
      arkRequest: {
        resolution: params.resolution, ratio: params.ratio, duration: params.duration, generate_audio: params.generate_audio,
        draft: params.draft, output_format: params.output_format, omni_reference_task_type: params.omni_reference_task_type,
        callback_url: params.callback_url, execution_expires_after: params.execution_expires_after, priority: params.priority,
        safety_identifier: params.safety_identifier, tools: params.tools, watermark: params.watermark, return_last_frame: params.return_last_frame, seed: params.seed,
      },
      consoleInput: (() => {
        const textItem = (params.content || []).find((c) => c?.type === "text");
        const draftItem = (params.content || []).find((c) => c?.type === "draft_task");
        return {
          mode: draftItem ? "draft_final" : "api",
          prompt: textItem ? String(textItem.text || "").slice(0, 5000) : "",
          draftTaskId: draftItem ? String(draftItem.draft_task?.id || "").slice(0, 120) : "",
          assets: [],
        };
      })(),
      status: "reserve_pending", result: [], error: null, createdAt: now(), updatedAt: now(),
      billing: {
        status: "reserve_pending", currency: "Token",
        units: Number(quote.units || 0), unit: quote.unit || "token", rate: Number(quote.rate || 0),
        cost: Math.max(0, Math.ceil(Number(quote.cost || 0))),
        reservedCost: Math.max(0, Math.ceil(Number(quote.cost || 0))),
      },
    };
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) return arkError(res, 409, "Conflict", "任务正在提交中");
    try {
      try {
        store.mediaTasks.unshift(task);
        store.mediaTasks = trimMediaTasks(store.mediaTasks, { historyLimit: 1000 });
        await saveStore(store);
        await reserveMediaCharge(store, user, task, quote, { operationId: task.id });
        task.status = "provider_calling";
        task.updatedAt = now();
        await saveStore(store);
      } catch (error) {
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error = safeBillingError(error, "Media reservation failed");
        task.updatedAt = now();
        try { await saveStore(store); } catch {}
        const status = error.status && error.status < 500 ? error.status : 503;
        return arkError(res, status, status === 402 ? "InsufficientBalance" : "ServiceUnavailable", error.message);
      }
      let payload;
      try {
        payload = await createSeedanceVideoTask(upstream, provider, { model, arkParams: params });
        task.status = "provider_returned";
      } catch (error) {
        classifyTotasCreateFailure(error);
        if (toolFailureBillingAction(error) === "refund") {
          await refundMediaCharge(store, task);
          task.status = "failed";
          task.error = arkFriendlyUpstreamMessage(error.message, error.status);
          task.updatedAt = now();
        } else {
          markMediaBillingReview(task, error);
        }
        await saveStore(store);
        const status = error.status && error.status < 500 ? error.status : 502;
        return arkError(res, status, status < 500 ? "InvalidParameter" : "UpstreamError", arkFriendlyUpstreamMessage(error.message, error.status));
      }
      const providerId = payload.id || payload.task_id;
      if (!providerId) {
        const error = new Error("Official/media channel did not return a media task id");
        error.providerOutcome = "unknown";
        // 创建响应无任务 ID：上游未受理，解冻退款，避免 review_pending 孤儿冻结
        await refundMediaCharge(store, task);
        task.status = "failed";
        task.error = "视频服务未返回任务 ID，已自动退回冻结金额";
        task.updatedAt = now();
        await saveStore(store);
        return arkError(res, 502, "UpstreamError", "视频服务暂时不可用，请稍后重试");
      }
      task.providerId = providerId;
      task.status = contentGenerationTaskStatusToPlatform(payload.status || "queued");
      task.updatedAt = now();
      await saveStore(store);
      // 创建成功即返回初始 status / billing（HTTP 200 ≠ 生成完成，须轮询）
      return send(res, 200, arkTaskView(task), { "cache-control": "no-store" });
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname.startsWith(`${ARK_TASKS_PATH}/`) && req.method === "GET") {
    const taskId = decodeURIComponent(pathname.slice(ARK_TASKS_PATH.length + 1));
    const task = (store.mediaTasks || []).find((item) => item.id === taskId && item.userId === user.id && item.kind === "video" && isSeedanceCompatApiTask(item) && !item.arkDeleted);
    if (!task) return arkError(res, 404, "NotFound", "任务不存在");
    const terminal = !task.providerId || ["succeed", "succeeded", "completed", "failed", "cancelled", "review_pending"].includes(task.status);
    if (terminal) {
      if (task.billing && ["reserve_pending", "reserved", "review_pending", "refund_pending"].includes(task.billing.status)) {
        if (tryClaimMediaTask(activeMediaSubmissions, task.id)) {
          try {
            if (!task.providerId) {
              // 无上游任务 ID 的冻结一律退回（创建未受理或卡在 review）
              await refundMediaCharge(store, task);
              task.status = "failed";
              task.error ||= "创建未获得上游任务 ID，已自动退回冻结金额";
              task.finishedAt ||= now();
              task.updatedAt = now();
            } else if (["reserved", "review_pending"].includes(task.billing.status)) {
              await settleMediaBilling(store, task);
            }
            await saveStore(store);
          } finally { releaseMediaTask(activeMediaSubmissions, task.id); }
        }
      }
      return send(res, 200, arkTaskView(task), { "cache-control": "no-store" });
    }
    if (!tryClaimMediaTask(activeMediaSubmissions, task.id)) return send(res, 200, arkTaskView(task), { "cache-control": "no-store" });
    try {
      await pollSeedanceMediaTask(store, task);
      return send(res, 200, arkTaskView(task), { "cache-control": "no-store" });
    } catch (error) {
      const status = error.status && error.status < 500 ? error.status : 502;
      return arkError(res, status, "UpstreamError", arkFriendlyUpstreamMessage(error.message, error.status));
    } finally {
      releaseMediaTask(activeMediaSubmissions, task.id);
    }
  }

  if (pathname === ARK_TASKS_PATH && req.method === "GET") {
    const url = new URL(req.url, "http://localhost");
    const pageNum = url.searchParams.get("page_num") === null ? 1 : Number(url.searchParams.get("page_num"));
    const pageSize = url.searchParams.get("page_size") === null ? 20 : Number(url.searchParams.get("page_size"));
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > 500) return arkError(res, 400, "InvalidParameter", "page_num 必须是 1–500 的整数");
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) return arkError(res, 400, "InvalidParameter", "page_size 必须是 1–500 的整数");
    const filterModel = String(url.searchParams.get("filter.model") || url.searchParams.get("model") || "").trim().replace(/^totas\//, "");
    const filterStatus = String(url.searchParams.get("filter.status") || url.searchParams.get("status") || "").trim().toLowerCase();
    const taskIds = url.searchParams.getAll("filter.task_ids").map(String).filter(Boolean);
    let items = (store.mediaTasks || []).filter((item) => (
      item.userId === user.id && item.kind === "video" && isSeedanceCompatApiTask(item) && !item.arkDeleted
    ));
    if (filterModel) {
      items = items.filter((item) => item.arkModel === filterModel || item.model === filterModel || String(item.model || "").endsWith(filterModel));
    }
    if (filterStatus) {
      if (!["queued", "running", "succeeded", "failed", "expired", "cancelled"].includes(filterStatus)) {
        return arkError(res, 400, "InvalidParameter", "filter.status 无效");
      }
      items = items.filter((item) => arkStatus(item) === filterStatus);
    }
    if (taskIds.length) {
      const want = new Set(taskIds);
      items = items.filter((item) => want.has(item.id));
    }
    const total = items.length;
    const start = (pageNum - 1) * pageSize;
    return send(res, 200, {
      total,
      items: items.slice(start, start + pageSize).map((item) => arkTaskView(item)),
    }, { "cache-control": "no-store" });
  }

  if (req.method === "DELETE" && pathname.startsWith(`${ARK_TASKS_PATH}/`)) {
    const taskId = decodeURIComponent(pathname.slice(ARK_TASKS_PATH.length + 1));
    const task = (store.mediaTasks || []).find((item) => item.id === taskId && item.userId === user.id && item.kind === "video" && isSeedanceCompatApiTask(item) && !item.arkDeleted);
    if (!task) return arkError(res, 404, "NotFound", "任务不存在");
    if (task.provider !== "official") {
      return arkError(res, 405, "MethodNotAllowed", "画质增强版任务暂不支持取消或删除，请使用 GET 查询任务状态");
    }
    const upstream = getModellandMediaUpstream();
    if (!upstream) return arkError(res, 503, "ServiceUnavailable", "视频通道尚未配置");
    if (task.providerId && !["succeed", "succeeded", "completed", "failed", "cancelled"].includes(task.status)) {
      if (tryClaimMediaTask(activeMediaSubmissions, task.id)) {
        try { await pollOfficialMediaTask(store, task); } catch { /* use last known status */ }
        finally { releaseMediaTask(activeMediaSubmissions, task.id); }
      }
    }
    const status = arkStatus(task);
    if (status === "running") {
      return arkError(res, 400, "InvalidParameter", "运行中的任务不支持取消或删除，请等待结束后再删");
    }
    try {
      if (task.providerId) {
        await officialMediaRequest(upstream, `/contents/generations/tasks/${encodeURIComponent(task.providerId)}`, { method: "DELETE" });
      }
    } catch (error) {
      const httpStatus = Number(error.status);
      // Official DELETE has historically returned 400 even when local cancel/hide is valid.
      if (httpStatus !== 404 && httpStatus !== 400) {
        const statusCode = httpStatus && httpStatus < 500 ? httpStatus : 502;
        const message = statusCode >= 500
          ? "视频服务暂时不可用，请稍后重试"
          : (status === "queued" ? "当前无法取消该任务，请稍后重试或等待任务结束" : "当前无法删除该任务记录，请稍后重试");
        return arkError(res, statusCode, statusCode < 500 ? "InvalidParameter" : "UpstreamError", message);
      }
      if (status === "queued" && task.providerId && tryClaimMediaTask(activeMediaSubmissions, task.id)) {
        try { await pollOfficialMediaTask(store, task); } catch { /* use last known status */ }
        finally { releaseMediaTask(activeMediaSubmissions, task.id); }
      }
    }
    const latestStatus = arkStatus(task);
    if (latestStatus === "running") {
      return arkError(res, 400, "InvalidParameter", "运行中的任务不支持取消或删除，请等待结束后再删");
    }
    if (latestStatus === "queued") {
      task.status = "failed";
      task.upstream = { ...(task.upstream || {}), status: "cancelled" };
      task.error = "任务已取消；已退回冻结金额";
      task.finishedAt = task.finishedAt || now();
      task.updatedAt = now();
      await settleMediaBilling(store, task);
      await saveStore(store);
      return send(res, 200, arkTaskView(task), { "cache-control": "no-store" });
    }
    task.arkDeleted = true;
    task.updatedAt = now();
    await saveStore(store);
    return send(res, 200, {}, { "cache-control": "no-store" });
  }
  return arkError(res, 405, "MethodNotAllowed", "仅支持 POST 创建、GET 查询/列表与带日期模型任务 DELETE");
}

async function api(req, res, pathname) {
  if (pathname === "/api/internal/tool-billing" && req.method === "POST") {
    if (!TOOL_BILLING_INTERNAL_SECRET) {
      return bad(res, "Tool billing service is not configured", 503);
    }
    const authorization = String(req.headers.authorization || "");
    const internalToken = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (!internalToken || !safeEqual(internalToken, TOOL_BILLING_INTERNAL_SECRET)) {
      return bad(res, "Unauthorized", 401);
    }
    const body = await readBody(req);
    try {
      const charge = await serializeToolBilling(async () => {
        const store = await loadStore();
        const action = String(body.action || "").trim();
        if (action === "reserve") {
          const rawApiKey = String(body.apiKey || "").trim();
          if (!rawApiKey || rawApiKey.length > 512) {
            throw toolBillingError("Invalid customer API key", 400);
          }
          const owner = findApiKeyOwner(store.users, rawApiKey, {
            activeOnly: action === "reserve",
          });
          if (!owner) throw toolBillingError("Customer API key is not managed by the portal", 403);
          return applyToolBillingActionWithRecovery(store, owner.user, owner.key, body);
        }
        return applyToolBillingActionWithRecovery(store, null, null, body);
      });
      return send(res, 200, { ok: true, charge: publicToolCharge(charge) }, { "cache-control": "no-store" });
    } catch (error) {
      return bad(res, error.message || "Tool billing failed", Number(error.status) || 500);
    }
  }

  if (pathname === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    if (!enforceRateLimit(req, res, loginRateLimiter, `admin:${body.email || ""}`)) return;
    if (!safeEqual(body.email, ADMIN_EMAIL) || !safeEqual(body.password, ADMIN_PASSWORD)) {
      return bad(res, "Invalid email or password", 401);
    }
    setSession(req, res, { role: "admin", email: ADMIN_EMAIL });
    return res.end(JSON.stringify({ ok: true, role: "admin", email: ADMIN_EMAIL }));
  }

  if (pathname === "/api/customer/login" && req.method === "POST") {
    const body = await readBody(req);
    if (!enforceRateLimit(req, res, loginRateLimiter, `customer:${body.email || ""}`)) return;
    const store = await loadStore();
    const user = store.users.find((item) => item.email.toLowerCase() === String(body.email || "").toLowerCase());
    const passwordCheck = user
      ? verifyPassword(String(body.password || ""), user.passwordHash)
      : { valid: false, needsRehash: false };
    if (!user || !passwordCheck.valid) {
      return bad(res, "Invalid email or password", 401);
    }
    if (user.status !== "active") return bad(res, "User disabled", 403);
    if (passwordCheck.needsRehash) {
      user.passwordHash = hashPassword(String(body.password || ""));
      await saveStore(store);
    }
    setSession(req, res, { role: "customer", userId: user.id, email: user.email });
    return res.end(JSON.stringify({ ok: true, role: "customer", email: user.email }));
  }

  if (pathname === "/api/public-config" && req.method === "GET") {
    const store = await loadStore();
    return ok(res, {
      appName: store.meta.appName || APP_NAME,
      publicBaseUrl: store.meta.publicBaseUrl || "",
      smtpEnabled: Boolean(store.meta.smtp?.enabled),
    });
  }

  if (pathname.startsWith("/api/public/media-uploads/")) {
    const rawName = decodeURIComponent(pathname.slice("/api/public/media-uploads/".length));
    return servePublicMediaUpload(req, res, rawName);
  }

  if (pathname === "/api/public/models/pricing" && req.method === "GET") {
    // 优先直接读 new-api 数据库(见 getPublicModelPricing 说明)
    const fromDb = await getPublicModelPricing();
    if (fromDb && Array.isArray(fromDb.models)) return ok(res, fromDb);
    const store = await loadStore();
    // 数据库不可用时回退到 new-api 原始接口
    try {
      const r = await fetch("http://new-api:3000/api/pricing");
      const j = await r.json();
      return ok(res, { models: appendPublicMediaPricing(Array.isArray(j.data) ? j.data : [], store) });
    } catch (e) {
      return ok(res, { models: appendPublicMediaPricing([], store) });
    }
  }

  if (pathname === "/api/customer/send-code" && req.method === "POST") {
    const body = await readBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    if (!enforceRateLimit(req, res, emailRateLimiter, `send-code:${email}`)) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, "邮箱格式不正确");
    const store = await loadStore();
    const s = store.meta.smtp || {};
    if (!s.enabled || !s.host || !s.user || !s.pass) return bad(res, "邮件服务未配置，请联系管理员");
    const nowMs = Date.now();
    const prev = verifyCodes.get(email);
    if (prev && nowMs - prev.lastSentAt < 60_000) return bad(res, "发送太频繁，请 60 秒后再试");
    const code = String(Math.floor(100000 + Math.random() * 900000));
    verifyCodes.set(email, { code, expiresAt: nowMs + 10 * 60_000, lastSentAt: nowMs, attempts: 0 });
    try {
      await sendMail(store, email, "【盈倍云】注册验证码",
        `<p>您的注册验证码是：<strong style="font-size:22px;letter-spacing:3px">${code}</strong></p><p>验证码 10 分钟内有效。如非本人操作请忽略本邮件。</p>`);
    } catch (e) {
      verifyCodes.delete(email);
      return bad(res, "验证码发送失败，请稍后重试或联系管理员");
    }
    return ok(res, { ok: true });
  }

  if (pathname === "/api/customer/register" && req.method === "POST") {
    const body = await readBody(req);
    const store = await loadStore();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!enforceRateLimit(req, res, registrationRateLimiter, `register:${email}`)) return;
    if (!email || !password) return bad(res, "Email and password are required");
    if (password.length < 8) return bad(res, "Password must be at least 8 characters");
    if (store.users.some((user) => user.email.toLowerCase() === email)) return bad(res, "Email already exists");
    if (store.meta.smtp?.enabled) {
      const code = String(body.code || "").trim();
      if (!code) return bad(res, "请填写验证码");
      const vrec = verifyCodes.get(email);
      if (!vrec || vrec.code !== code || vrec.expiresAt < Date.now()) {
        if (vrec) {
          vrec.attempts = (vrec.attempts || 0) + 1;
          if (vrec.attempts >= 5) verifyCodes.delete(email);
        }
        return bad(res, "验证码无效或已过期，请重新获取");
      }
    }
    const user = {
      id: id("user"),
      email,
      name: String(body.name || "").trim() || email.split("@")[0],
      role: "user",
      status: "active",
      balance: REGISTER_TRIAL_CREDITS,
      walletBalance: 0,
      packageCredits: REGISTER_TRIAL_CREDITS,
      usedCredits: 0,
      totalRecharge: 0,
      totalPurchase: 0,
      passwordHash: hashPassword(password),
      apiKeys: [],
      createdAt: now(),
    };
    await ensureGatewayUser(user);
    store.users.unshift(user);
    audit(store, "user", `用户注册 ${user.email}`);
    await saveStore(store);
    verifyCodes.delete(email);
    setSession(req, res, { role: "customer", userId: user.id, email: user.email });
    return res.end(JSON.stringify({ ok: true, role: "customer", email: user.email }));
  }

  if (pathname === "/api/customer/forgot-password" && req.method === "POST") {
    const body = await readBody(req);
    const store = await loadStore();
    const email = String(body.email || "").trim().toLowerCase();
    if (!enforceRateLimit(req, res, emailRateLimiter, `forgot:${email}`)) return;
    const genericResponse = { ok: true, message: "如果邮箱存在，重置指引已发送。" };
    const user = store.users.find((item) => item.email.toLowerCase() === email);
    if (!user) return ok(res, genericResponse);
    const smtp = store.meta.smtp || {};
    if (!smtp.enabled || !smtp.host || !smtp.user || !smtp.pass) return ok(res, genericResponse);
    const temporaryPassword = makePassword();
    const sent = await trySendMail(
      store,
      user.email,
      "【盈倍云】安全提醒：临时登录密码",
      `<p>您的临时登录密码是：<strong>${temporaryPassword}</strong></p><p>登录后请立即修改密码。如非本人操作，请联系管理员。</p>`,
    );
    if (sent) {
      user.passwordHash = hashPassword(temporaryPassword);
      for (const [sid, session] of sessions.entries()) {
        if (session.userId === user.id) sessions.delete(sid);
      }
      await saveSessions();
      audit(store, "security", `${user.email} 已通过邮件重置临时密码`);
      await saveStore(store);
    }
    return ok(res, genericResponse);
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    const cookieName = sessionCookieName(req);
    const sid = parseCookies(req)[cookieName];
    if (sid) sessions.delete(sid);
    saveSessions();
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    const secure = Boolean(req.socket?.encrypted) || forwardedProto === "https";
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "set-cookie": `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`,
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  // 易支付公开回调(无需登录):异步通知 + 同步跳转
  if (pathname === "/api/payment/epay/notify") {
    return epayNotify(req, res);
  }
  if (pathname === "/api/payment/epay/return") {
    return epayReturn(req, res);
  }

  // 支付宝官方直连回调(无需登录):异步通知 + 同步跳转
  if (pathname === "/api/payment/alipay/notify") {
    return alipayNotify(req, res);
  }
  if (pathname === "/api/payment/alipay/return") {
    return alipayReturn(req, res);
  }
  // 微信支付 V3 异步回调(无需登录,需 HTTPS notify_url)
  if (pathname === "/api/payment/wechat/notify" && req.method === "POST") {
    return wechatNotify(req, res);
  }

  // 当前登录态（角色无关，前端刷新探测用）
  if (pathname === "/api/me" && req.method === "GET") {
    const session = getSession(req);
    if (!session) return bad(res, "Unauthorized", 401);
    return ok(res, { role: session.role || "customer", email: session.email || "" });
  }

  const store = await loadStore();
  if (pathname === ARK_TASKS_PATH || pathname.startsWith(`${ARK_TASKS_PATH}/`)) {
    return arkCompatVideoApi(req, res, pathname, store);
  }
  if (pathname.startsWith(`${ASSET_API_PATH}/media/`)) {
    return assetMediaApi(req, res, store, decodeURIComponent(pathname.slice(`${ASSET_API_PATH}/media/`.length)));
  }
  if (pathname === ASSET_API_PATH) {
    return assetsApi(req, res, store);
  }
  if (pathname.startsWith("/api/customer/")) {
    return customerApi(req, res, pathname, store);
  }
  return adminApi(req, res, pathname, store);
}

// 计算 app.js + styles.css 的内容哈希作为资源版本号(首次访问算一次并缓存)
// 用于 index.html 里的 ?v= 注入:文件内容一变 → 版本号变 → 浏览器自动拉新,免硬刷新
let _assetVersion;
let _assetVersionMtimeKey = "";
async function getAssetVersion() {
  let mtimeKey = "";
  for (const f of ["app.js", "styles.css", "video-page.css", "video-studio.js"]) {
    try {
      const st = await stat(join(process.cwd(), "public", f));
      mtimeKey += `${f}:${st.mtimeMs}|`;
    } catch { /* ignore */ }
  }
  if (_assetVersion && mtimeKey && mtimeKey === _assetVersionMtimeKey) return _assetVersion;
  const h = createHash("sha1");
  for (const f of ["app.js", "styles.css", "video-page.css", "video-studio.js"]) {
    try {
      h.update(await readFile(join(process.cwd(), "public", f)));
    } catch {
      // 某个文件缺失时跳过,不影响启动
    }
  }
  _assetVersion = h.digest("hex").slice(0, 8) || String(Date.now());
  _assetVersionMtimeKey = mtimeKey;
  return _assetVersion;
}

async function staticFile(res, pathname) {
  const safePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolvedFile = resolve(PUBLIC_DIR, safePath);
  if (resolvedFile !== PUBLIC_DIR && !resolvedFile.startsWith(`${PUBLIC_DIR}${sep}`)) {
    return send(res, 404, "Not found");
  }
  const file = resolvedFile;
  try {
    const content = await readFile(file);
    let body = content;
    const isHtml = safePath === "index.html";
    if (isHtml) {
      const v = await getAssetVersion();
      body = content.toString("utf8").replace(/(app\.js|styles\.css|video-page\.css|video-studio\.js)\?v=[a-z0-9._-]*/gi, `$1?v=${v}`);
    }
    // HTML 用 no-store(禁止磁盘缓存,确保每次拿到最新版,避免后台改了配置/前端不更新);
    // JS/CSS 有 ?v=哈希 版本号控制,允许缓存加速。
    res.writeHead(200, {
      "cache-control": isHtml ? "no-store" : "no-cache, must-revalidate",
      "content-type": mime[extname(file)] || "application/octet-stream",
    });
    res.end(body);
  } catch {
    send(res, 404, "Not found");
  }
}

createServer(async (req, res) => {
  try {
    applySecurityHeaders(req, res);
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      return await api(req, res, url.pathname);
    }
    return await staticFile(res, url.pathname);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error("Unhandled portal request error", error);
    return bad(res, status >= 500 ? "Internal server error" : error.message, status);
  }
}).listen(PORT, () => {
  console.log(`${APP_NAME} portal listening on ${PORT}`);
});

const toolBillingReconcileTimer = setInterval(() => {
  serializeToolBilling(async () => {
    const store = await loadStore();
    try {
      await reconcileDisabledGatewayUsers(store);
    } catch (error) {
      console.error(`[gateway-access] periodic disabled-user reconciliation deferred: ${error.message}`);
    }
    try {
      await reconcileGatewayToolBillingMirror(store);
    } catch (error) {
      console.error(`[tool-billing] periodic reconciliation deferred: ${error.message}`);
    }
    try {
      await processPortalToolBillingOutbox(store);
    } catch (error) {
      console.error(`[tool-billing] periodic outbox processing deferred: ${error.message}`);
    }
    try {
      await processMediaBillingRecovery(store);
    } catch (error) {
      console.error(`[media-billing] periodic recovery deferred: ${error.message}`);
    }
    const walletRecovery = await recoverWalletPlanPurchases(store, {
      activeUserIds: activePlanPurchases,
      syncQuota: syncGatewayQuota,
      packageUsedCredits: (user) => buildPackageQuotaSummary(user).used,
      audit,
      saveStore,
      onError: (error, order) => {
        console.error(`[wallet-billing] periodic recovery deferred for ${order.id}: ${error.message}`);
      },
    });
    if (walletRecovery.recovered) {
      console.log(`[wallet-billing] periodic recovered ${walletRecovery.recovered} order(s)`);
    }
  }).catch((error) => {
    console.error(`[billing] periodic maintenance deferred: ${error.message}`);
  });
}, 60_000);
toolBillingReconcileTimer.unref();
