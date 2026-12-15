export const SUPPORT_TICKET_CATEGORIES = Object.freeze([
  "platform",
  "account",
  "billing",
  "model",
  "file",
  "other",
]);

export const SUPPORT_KNOWLEDGE_CATEGORIES = Object.freeze([
  "getting_started",
  "models",
  "chat",
  "files",
  "agents",
  "account",
  "billing",
  "api",
  "troubleshooting",
  "human",
]);

export const SUPPORT_KNOWLEDGE_CATEGORY_LABELS = Object.freeze({
  getting_started: "平台入门",
  models: "Seedance 模型",
  chat: "视频任务",
  files: "参考素材与结果",
  agents: "素材与创作",
  account: "账户安全",
  billing: "充值与计费",
  api: "API 接入",
  troubleshooting: "故障排查",
  human: "人工客服",
});

export const SUPPORT_KNOWLEDGE_VISIBILITIES = Object.freeze(["customer", "internal"]);
export const SUPPORT_KNOWLEDGE_STATUSES = Object.freeze(["draft", "review", "published", "disabled"]);
export const SUPPORT_KNOWLEDGE_STATUS_LABELS = Object.freeze({
  draft: "草稿",
  review: "待审核",
  published: "已发布",
  disabled: "已停用",
});
export const SUPPORT_KNOWLEDGE_VISIBILITY_LABELS = Object.freeze({
  customer: "客服公开",
  internal: "仅后台内部",
});

export const SUPPORT_KNOWLEDGE_SEED_VERSION = 3;

export const DEFAULT_SUPPORT_KNOWLEDGE = Object.freeze([
  {
    id: "support_kb_platform_intro",
    category: "getting_started",
    question: "盈倍云是什么平台？",
    keywords: ["盈倍云", "平台介绍", "视频平台", "Seedance", "能做什么", "主要功能"],
    answer: "盈倍云当前是 Seedance 视频生成与商业化平台，提供网页视频制作、3 个 Seedance 模型、API Key、任务与用量查询、余额充值和账户管理等能力。",
    priority: 100,
    quick: false,
  },
  {
    id: "support_kb_getting_started",
    category: "getting_started",
    question: "第一次使用盈倍云应该从哪里开始？",
    keywords: ["第一次使用", "新手", "怎么开始", "使用流程", "工作台", "视频生成"],
    answer: "登录后可先在“模型广场”了解 3 个 Seedance 模型，再进入“视频生成”，填写提示词并选择模型、分辨率、画面比例和时长；如需程序接入，可到账户中心创建 API Key。",
    priority: 98,
    quick: true,
  },
  {
    id: "support_kb_choose_model",
    category: "models",
    question: "如何选择 Seedance 模型？",
    keywords: ["选择模型", "切换模型", "哪个模型", "模型区别", "模型推荐", "画质增强"],
    answer: "进入“视频生成”后可直接切换模型。对成本更敏感时可先使用 doubao-seedance-2.0；画质优先可选择 doubao-seedance-2.0-adv；需要较新的画质增强版本可选择 doubao-seedance-2.5-adv。提交前页面会展示对应价格与参数。",
    priority: 96,
    quick: true,
  },
  {
    id: "support_kb_supported_models",
    category: "models",
    question: "平台支持哪些模型？",
    keywords: ["支持模型", "有哪些模型", "模型列表", "Seedance", "视频模型", "模型ID"],
    answer: "当前开放 3 个视频模型：doubao-seedance-2.0、doubao-seedance-2.0-adv 和 doubao-seedance-2.5-adv。网页端和 API 调用都应使用当前页面或文档中展示的完整模型 ID。",
    priority: 94,
    quick: false,
  },
  {
    id: "support_kb_upload_files",
    category: "files",
    question: "网页端支持上传哪些参考素材？",
    keywords: ["上传文件", "参考图", "文件格式", "支持什么素材", "png", "jpg", "jpeg", "webp"],
    answer: "网页视频制作当前支持上传 PNG、JPG/JPEG 和 WebP 参考图，单个文件不超过 10MB。参考图需能被模型正常识别；当前不支持真人照片，请使用虚拟形象或非真人素材。",
    priority: 92,
    quick: true,
  },
  {
    id: "support_kb_upload_failed",
    category: "troubleshooting",
    question: "文件上传失败怎么办？",
    keywords: ["上传失败", "上传不了", "参考图无法上传", "素材失败", "文件太大", "真人照片"],
    answer: "请确认参考图为 PNG、JPG/JPEG 或 WebP，且不超过 10MB。若提示包含真人或隐私信息，请更换为虚拟形象或非真人素材；仍无法上传时，可刷新页面重试，或联系人工客服并说明文件类型、大小和页面提示。",
    priority: 90,
    quick: false,
  },
  {
    id: "support_kb_download_result",
    category: "files",
    question: "视频生成完成后如何查看或下载？",
    keywords: ["下载视频", "查看视频", "生成结果", "任务结果", "保存视频"],
    answer: "视频任务完成后，结果会显示在视频任务记录中。打开结果即可预览或保存生成视频；如果任务仍显示处理中，请稍后刷新任务状态，不要重复提交同一任务。",
    priority: 88,
    quick: false,
  },
  {
    id: "support_kb_agents",
    category: "getting_started",
    question: "平台当前开放哪些主要功能？",
    keywords: ["主要功能", "功能入口", "工作台", "模型广场", "视频生成", "账户中心"],
    answer: "当前主要开放工作台、模型广场、视频生成、余额充值和账户中心。模型对话与智能体入口目前未对客户开放，请以页面实际显示的导航为准。",
    priority: 86,
    quick: false,
  },
  {
    id: "support_kb_recharge",
    category: "billing",
    question: "如何充值和购买套餐？",
    keywords: ["充值", "购买套餐", "余额不足", "怎么买", "付款", "套餐"],
    answer: "进入“余额充值”，选择充值金额或可用套餐并按页面提示完成支付。支付成功后额度会自动到账；若长时间未到账，请联系人工客服并提供订单时间和支付信息。",
    priority: 84,
    quick: true,
  },
  {
    id: "support_kb_usage",
    category: "billing",
    question: "如何查看余额、视频用量和扣费记录？",
    keywords: ["用量", "扣费", "余额", "视频费用", "消费记录", "调用记录"],
    answer: "进入“余额充值”或“账户中心”可查看账户余额、近 7 日消费趋势与用量明细；视频任务的模型、时间、状态和结算结果也会保留在任务记录中。",
    priority: 82,
    quick: false,
  },
  {
    id: "support_kb_invoice",
    category: "billing",
    question: "如何申请发票？",
    keywords: ["发票", "开票", "发票抬头", "税号", "电子发票"],
    answer: "进入“账户中心”的发票相关区域，选择可开票订单并填写发票抬头、税号和接收邮箱后提交。管理员审核并完成开票后，可在页面查看处理状态。",
    priority: 80,
    quick: false,
  },
  {
    id: "support_kb_api_key",
    category: "api",
    question: "如何创建和使用 API Key？",
    keywords: ["api key", "apikey", "密钥", "接口地址", "base url", "api接入"],
    answer: "进入“账户中心”的 API 密钥标签即可创建密钥。密钥只会完整展示一次，请立即妥善保存；调用地址和兼容说明可在工作台或文档页面查看。",
    priority: 78,
    quick: false,
  },
  {
    id: "support_kb_api_compatibility",
    category: "api",
    question: "Seedance API 使用什么调用方式？",
    keywords: ["Seedance API", "api格式", "异步任务", "创建任务", "查询任务"],
    answer: "Seedance 使用 /api/v3 视频任务接口：先提交创建任务请求，再使用返回的任务 ID 查询状态和结果。它不是 Chat Completions 对话接口，不能使用 messages 形式调用。",
    priority: 76,
    quick: false,
  },
  {
    id: "support_kb_model_error",
    category: "troubleshooting",
    question: "视频生成失败或长时间没有结果怎么办？",
    keywords: ["视频失败", "没有结果", "调用失败", "生成中断", "报错", "任务超时"],
    answer: "请先确认账户额度充足，并检查提示词、参考素材、分辨率、比例和时长是否符合所选模型要求。任务处理中请等待并刷新状态；持续失败时，请联系人工客服并提供模型名称、任务 ID、发生时间和页面提示。",
    priority: 74,
    quick: false,
  },
  {
    id: "support_kb_account_security",
    category: "account",
    question: "忘记密码或账户异常怎么办？",
    keywords: ["忘记密码", "密码错误", "无法登录", "账户异常", "账号安全"],
    answer: "可在登录页面使用“忘记密码”功能按提示重置。若仍无法登录，或发现异常调用与扣费，请尽快联系人工客服并提供注册邮箱和问题发生时间；请勿发送完整密码或 API Key。",
    priority: 72,
    quick: false,
  },
  {
    id: "support_kb_human",
    category: "human",
    question: "如何联系人工客服？",
    keywords: ["人工客服", "转人工", "提交工单", "没人解决", "无法解决", "联系客服"],
    answer: "点击客服窗口下方“联系人工客服”，填写问题类型和具体描述即可。系统会附带最近的客服对话摘要，帮助客服人员更快定位问题。",
    priority: 70,
    quick: false,
    handoff: true,
  },
  {
    id: "support_kb_docs_center",
    category: "getting_started",
    question: "在哪里查看盈倍云的完整使用文档？",
    keywords: ["文档中心", "使用文档", "开发文档", "帮助文档", "快速入门", "docs"],
    answer: "可从盈倍云首页顶部点击“文档”进入文档中心。文档中心包含产品简介、购买指南、Seedance 快速入门、视频任务 API、素材参数、错误处理、计费说明和常见问题，并支持搜索文档内容。",
    priority: 93,
    quick: true,
  },
  {
    id: "support_kb_balance_vs_tokens",
    category: "billing",
    question: "Seedance 视频如何计费？",
    keywords: ["视频计费", "价格", "扣费", "余额不足", "费用", "token"],
    answer: "不同 Seedance 模型及参数档位价格不同，提交任务前请以页面展示的价格为准。任务成功后按实际用量结算；失败任务会按平台结算规则释放或退回预留额度。",
    priority: 91,
    quick: true,
  },
  {
    id: "support_kb_api_base_urls",
    category: "api",
    question: "盈倍云 API 的 Base URL 应该怎样填写？",
    keywords: ["base url", "api地址", "接口地址", "3002", "api v3", "Seedance"],
    answer: "Seedance API 的 Base URL 为 http://YOUR_SERVER_IP:3002/api/v3。创建视频任务时在其后追加 /contents/generations/tasks；请不要继续使用旧服务器地址或旧的 /v1 对话接口。",
    priority: 89,
    quick: true,
  },
  {
    id: "support_kb_api_models",
    category: "api",
    question: "API 当前可以调用哪些模型 ID？",
    keywords: ["模型列表", "模型id", "模型不存在", "完整模型名", "Seedance 2.0", "Seedance 2.5"],
    answer: "当前可调用 doubao-seedance-2.0、doubao-seedance-2.0-adv 和 doubao-seedance-2.5-adv。model 必须填写完整 ID；如果后续模型发生变化，请以模型广场和最新文档为准。",
    priority: 87,
    quick: false,
  },
  {
    id: "support_kb_openai_first_call",
    category: "api",
    question: "如何通过 API 创建第一个 Seedance 视频任务？",
    keywords: ["第一次api调用", "创建视频", "authorization bearer", "首次请求", "generations tasks"],
    answer: "先在“账户中心 → API 密钥”创建并保存 Key，再向 http://YOUR_SERVER_IP:3002/api/v3/contents/generations/tasks 发送 POST 请求。Header 需要 Authorization: Bearer YOUR_API_KEY 和 Content-Type: application/json；请求体至少包含 model 与 text 类型的 content。",
    priority: 85,
    quick: false,
  },
  {
    id: "support_kb_anthropic_protocol",
    category: "api",
    question: "Seedance API 应该如何鉴权？",
    keywords: ["api鉴权", "authorization bearer", "api key", "401", "密钥"],
    answer: "在请求 Header 中设置 Authorization: Bearer YOUR_API_KEY。API Key 应从账户中心创建并保存在服务端环境变量中，不要写入浏览器代码、公开仓库或截图。",
    priority: 83,
    quick: false,
  },
  {
    id: "support_kb_key_lifecycle",
    category: "account",
    question: "API Key 应该如何安全管理、轮换或处理泄露？",
    keywords: ["密钥安全", "key泄露", "轮换密钥", "删除key", "模型白名单", "最小权限"],
    answer: "建议为生产、测试和个人调试分别创建 Key，并只授权实际需要的模型。完整 Key 仅在创建时显示一次，不要放在浏览器前端、公开仓库或聊天记录中。轮换时先创建并启用新 Key，确认服务正常后再删除旧 Key；发现泄露应立即删除旧 Key、检查用量记录并创建新 Key。",
    priority: 81,
    quick: false,
  },
  {
    id: "support_kb_api_parameters",
    category: "api",
    question: "Seedance 视频接口支持哪些常用参数？",
    keywords: ["请求参数", "content", "resolution", "ratio", "duration", "generate_audio"],
    answer: "常用参数包括 model、content、resolution、ratio、duration 和 generate_audio。content 至少包含 text 提示词，也可按模型能力添加参考素材；当前时长范围为 4–15 秒，具体可用组合以页面和文档为准。",
    priority: 79,
    quick: false,
  },
  {
    id: "support_kb_api_streaming",
    category: "api",
    question: "Seedance API 为什么创建后不能立即返回视频？",
    keywords: ["异步任务", "轮询", "任务状态", "processing", "task id", "等待结果"],
    answer: "视频生成是异步任务。创建接口会先返回任务 ID，客户端应间隔数秒查询任务状态，直到成功或失败后再读取结果；不要高频轮询，也不要因短时间未完成而重复提交。",
    priority: 77,
    quick: false,
  },
  {
    id: "support_kb_api_vision",
    category: "api",
    question: "如何通过 API 添加参考图片、视频或音频？",
    keywords: ["参考素材", "image_url", "video_url", "audio_url", "首帧", "尾帧"],
    answer: "在 content 数组中按文档添加 image_url、video_url 或 audio_url，并使用所需的素材角色。远程地址必须能被模型服务直接访问；素材库 ID 也必须属于当前账户。不同模型支持的素材类型不同，请以最新文档为准。",
    priority: 75,
    quick: false,
  },
  {
    id: "support_kb_api_errors",
    category: "troubleshooting",
    question: "API 返回 400、401、403、404、429 或 5xx 时怎么办？",
    keywords: ["400", "401", "403", "404", "429", "500", "502", "503", "api错误码"],
    answer: "400 请检查 JSON、模型 ID、content 与参数组合；401 检查 Bearer 格式和 Key；403 检查账户权限、额度或内容限制；404 检查 Base URL、任务 ID 或素材 ID；429 请降低并发并指数退避；500、502、503 可短暂退避后有限重试。",
    priority: 73,
    quick: false,
  },
  {
    id: "support_kb_api_clients",
    category: "api",
    question: "哪些客户端可以接入 Seedance API？",
    keywords: ["客户端接入", "http", "python", "nodejs", "curl", "postman", "sdk"],
    answer: "任何能发送 HTTPS JSON 请求的客户端都可以接入，例如 cURL、Postman、Python requests、Node.js fetch 或企业后端服务。请按文档实现 Bearer 鉴权、创建任务、状态查询和结果处理。",
    priority: 71,
    quick: false,
  },
  {
    id: "support_kb_api_web_search",
    category: "api",
    question: "怎样编写更有效的视频提示词？",
    keywords: ["提示词", "prompt", "视频描述", "镜头", "运镜", "画面效果"],
    answer: "建议明确主体、动作、场景、镜头运动、光线、风格和节奏，并避免互相冲突的要求。需要固定构图或角色时可添加合规参考素材；首次生成可先用较短时长验证方向，再逐步完善。",
    priority: 69,
    quick: false,
  },
  {
    id: "support_kb_api_production",
    category: "api",
    question: "生产环境接入 Seedance API 有哪些建议？",
    keywords: ["生产环境", "超时", "重试", "并发", "幂等", "轮询", "可观测性"],
    answer: "建议设置连接超时、任务超时、并发上限和队列；创建任务使用业务侧唯一请求标识防止重复提交；状态查询采用合理间隔；仅对 429 和 5xx 做有限指数退避；记录任务 ID、模型、耗时、状态和费用，但不要记录完整 Key 或敏感素材。",
    priority: 67,
    quick: false,
  },
]);

function text(value, maxLength) {
  return String(value || "").trim().slice(0, maxLength);
}

function keywords(value) {
  const rows = Array.isArray(value) ? value : String(value || "").split(/[,，\n]/);
  return [...new Set(rows.map((item) => text(item, 40)).filter(Boolean))].slice(0, 20);
}

export function seedSupportKnowledgeBase(createdAt = new Date().toISOString()) {
  return DEFAULT_SUPPORT_KNOWLEDGE.map((entry) => ({
    ...entry,
    keywords: [...entry.keywords],
    status: "active",
    visibility: "customer",
    handoff: Boolean(entry.handoff),
    quick: Boolean(entry.quick),
    createdAt,
    updatedAt: createdAt,
  }));
}

export function normalizeSupportKnowledgeEntry(value = {}, { requireContent = false } = {}) {
  const question = text(value.question, 160);
  const answer = text(value.answer, 4000);
  if (requireContent && !question) {
    const error = new Error("请填写标准问题");
    error.status = 400;
    throw error;
  }
  if (requireContent && answer.length < 2) {
    const error = new Error("请填写完整答案");
    error.status = 400;
    throw error;
  }
  const category = SUPPORT_KNOWLEDGE_CATEGORIES.includes(value.category)
    ? value.category
    : "getting_started";
  const visibility = SUPPORT_KNOWLEDGE_VISIBILITIES.includes(value.visibility)
    ? value.visibility
    : "customer";
  return {
    id: text(value.id, 80),
    category,
    question,
    keywords: keywords(value.keywords),
    answer,
    status: SUPPORT_KNOWLEDGE_STATUSES.includes(value.status)
      ? value.status
      : value.status === "active" ? "published" : value.status === "inactive" ? "disabled" : "draft",
    visibility,
    priority: Math.max(0, Math.min(999, Math.trunc(Number(value.priority) || 0))),
    quick: visibility === "customer" && Boolean(value.quick),
    handoff: visibility === "customer" && Boolean(value.handoff),
    createdAt: text(value.createdAt, 40),
    updatedAt: text(value.updatedAt, 40),
  };
}

export function normalizeSupportKnowledgeBase(value) {
  if (!Array.isArray(value)) return seedSupportKnowledgeBase();
  return value
    .map((entry) => normalizeSupportKnowledgeEntry(entry))
    .filter((entry) => entry.id && entry.question && entry.answer);
}

export function migrateSupportKnowledgeBase(value, fromVersion = 1, createdAt = new Date().toISOString()) {
  const normalized = normalizeSupportKnowledgeBase(value);
  if (Number(fromVersion) >= SUPPORT_KNOWLEDGE_SEED_VERSION) return normalized;
  const seeded = seedSupportKnowledgeBase(createdAt);
  const seededById = new Map(seeded.map((entry) => [entry.id, entry]));
  const migrated = normalized.map((entry) => {
    const replacement = seededById.get(entry.id);
    // 内置种子从未被后台编辑时，createdAt 与 updatedAt 相同；只替换这类
    // 条目，管理员已经维护过的答案、可见性和发布流程一律保留。
    const untouchedSeed = Boolean(entry.createdAt && entry.updatedAt && entry.createdAt === entry.updatedAt);
    if (!replacement || !untouchedSeed) return entry;
    return {
      ...replacement,
      status: entry.status,
      visibility: entry.visibility,
      createdAt: entry.createdAt,
      updatedAt: createdAt,
    };
  });
  const existingIds = new Set(migrated.map((entry) => entry.id));
  return migrated.concat(seeded.filter((entry) => !existingIds.has(entry.id)));
}

export function publicSupportKnowledgeEntry(entry) {
  const normalized = normalizeSupportKnowledgeEntry(entry);
  return {
    id: normalized.id,
    category: normalized.category,
    question: normalized.question,
    keywords: normalized.keywords,
    answer: normalized.answer,
    priority: normalized.priority,
    quick: normalized.quick,
    handoff: normalized.handoff,
  };
}

export function normalizeSupportUnmatchedQuestion(value = {}) {
  const question = text(value.question, 1000);
  return {
    id: text(value.id, 100),
    question,
    normalized: text(value.normalized, 1000),
    count: Math.max(1, Math.min(100000, Math.trunc(Number(value.count) || 1))),
    firstAskedAt: text(value.firstAskedAt, 40),
    lastAskedAt: text(value.lastAskedAt, 40),
    status: value.status === "converted" ? "converted" : "open",
    knowledgeId: text(value.knowledgeId, 100),
  };
}

export function normalizeSupportTicketAdminInput(value = {}) {
  const status = ["open", "in_progress", "waiting_user", "resolved", "closed"].includes(value.status)
    ? value.status : "open";
  return {
    status,
    priority: ["low", "normal", "high", "urgent"].includes(value.priority) ? value.priority : "normal",
    assignee: text(value.assignee, 120),
    adminNote: text(value.adminNote, 3000),
    resolution: text(value.resolution, 3000),
  };
}

function supportNumber(value) {
  return Math.max(0, Number(value) || 0);
}

function supportDate(value) {
  const stamp = Date.parse(value || "");
  if (!Number.isFinite(stamp)) return "暂无";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(stamp));
}

function supportAmount(value, maximumFractionDigits = 2) {
  return supportNumber(value).toLocaleString("zh-CN", { maximumFractionDigits });
}

export function maskSupportEmail(value) {
  const email = text(value, 160);
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return local ? `${local.slice(0, 1)}***` : "未设置";
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function buildSupportAccountSnapshot(user = {}, { usage = [], orders = [], invoices = [] } = {}) {
  const ownUsage = Array.isArray(usage) ? usage.filter((item) => !item.userId || item.userId === user.id) : [];
  const ownOrders = Array.isArray(orders) ? orders.filter((item) => !item.userId || item.userId === user.id) : [];
  const ownInvoices = Array.isArray(invoices) ? invoices.filter((item) => !item.userId || item.userId === user.id) : [];
  const sortedUsage = [...ownUsage].sort((left, right) => Date.parse(right.createdAt || 0) - Date.parse(left.createdAt || 0));
  const sortedOrders = [...ownOrders].sort((left, right) => Date.parse(right.createdAt || 0) - Date.parse(left.createdAt || 0));
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentUsage = sortedUsage.filter((item) => Date.parse(item.createdAt || 0) >= thirtyDaysAgo);
  const activeKeys = Array.isArray(user.apiKeys)
    ? user.apiKeys.filter((key) => key.status === "active")
    : [];
  const lastOrder = sortedOrders[0];
  const lastPaidOrder = sortedOrders.find((order) => order.status === "paid" || order.status === "completed");
  return {
    profile: {
      name: text(user.name, 80) || "用户",
      email: maskSupportEmail(user.email),
      status: user.status === "active" ? "正常" : "受限",
      createdAt: text(user.createdAt, 40),
    },
    balance: {
      wallet: supportNumber(user.walletBalance),
      packageTotal: supportNumber(user.packageCredits),
      usedTokens: supportNumber(user.usedCredits),
      remainingTokens: supportNumber(user.balance ?? user.packageRemaining),
      lastPaidPlan: text(lastPaidOrder?.planName || lastPaidOrder?.name || lastPaidOrder?.type, 120),
    },
    usage: {
      totalCalls: sortedUsage.length,
      totalTokens: sortedUsage.reduce((sum, item) => sum + supportNumber(item.cost), 0),
      recentCalls: recentUsage.length,
      recentTokens: recentUsage.reduce((sum, item) => sum + supportNumber(item.cost), 0),
      lastUsedAt: text(sortedUsage[0]?.createdAt, 40),
      lastModel: text(sortedUsage[0]?.model, 160),
    },
    orders: {
      total: sortedOrders.length,
      paid: sortedOrders.filter((order) => order.status === "paid" || order.status === "completed").length,
      pending: sortedOrders.filter((order) => order.status === "pending").length,
      last: lastOrder ? {
        name: text(lastOrder.planName || lastOrder.name || lastOrder.type, 120) || "订单",
        status: text(lastOrder.status, 40) || "未知",
        amount: supportNumber(lastOrder.amount),
        createdAt: text(lastOrder.createdAt, 40),
      } : null,
    },
    apiKeys: {
      total: Array.isArray(user.apiKeys) ? user.apiKeys.length : 0,
      active: activeKeys.length,
    },
    invoices: {
      total: ownInvoices.length,
      pending: ownInvoices.filter((invoice) => invoice.status === "pending").length,
      approved: ownInvoices.filter((invoice) => ["approved", "issued", "completed"].includes(invoice.status)).length,
    },
  };
}

export function supportAccountQueryType(value) {
  const query = String(value || "").toLowerCase().replace(/[\s，。？！、,.?!:：；;]/g, "");
  if (!query) return "";
  if (/我的?(api(key)?|apikey|密钥)|我有几个(api)?key|密钥(数量|状态)/i.test(query)) return "apiKeys";
  if (/我的?(发票|开票)|发票(申请)?状态/.test(query)) return "invoices";
  if (/我的?(订单|购买记录|充值记录)|订单状态|最近(购买|订单)/.test(query)) return "orders";
  if (/我的?(用量|消耗|调用记录)|用了多少(token|额度)|调用(次数|记录)|最近使用/.test(query)) return "usage";
  if (/我的?(余额|套餐余量|token|额度)|还剩多少(token|额度)|剩余(token|额度)|余额还有多少/.test(query)) return "balance";
  if (/我的?(账户|账号|个人)(信息|资料|情况)?|查询(我的)?(账户|账号)|账号是什么/.test(query)) return "profile";
  return "";
}

export function answerSupportAccountQuestion(question, snapshot) {
  const type = supportAccountQueryType(question);
  if (!type || !snapshot) return null;
  const { profile, balance, usage, orders, apiKeys, invoices } = snapshot;
  if (type === "balance") {
    const plan = balance.lastPaidPlan ? `；最近购买的套餐为“${balance.lastPaidPlan}”` : "";
    return {
      id: "account_balance",
      answer: `你当前的账户余额为 ¥${supportAmount(balance.wallet)}，Token 套餐总额度为 ${supportAmount(balance.packageTotal, 0)}，已使用 ${supportAmount(balance.usedTokens, 0)}，剩余 ${supportAmount(balance.remainingTokens, 0)} Token${plan}。数据已按当前登录账户实时查询。`,
    };
  }
  if (type === "usage") {
    const latest = usage.lastUsedAt
      ? `最近一次调用时间为 ${supportDate(usage.lastUsedAt)}${usage.lastModel ? `，模型为 ${usage.lastModel}` : ""}。`
      : "目前还没有模型调用记录。";
    return {
      id: "account_usage",
      answer: `你的账户累计调用 ${supportAmount(usage.totalCalls, 0)} 次，共消耗 ${supportAmount(usage.totalTokens, 0)} Token；最近 30 天调用 ${supportAmount(usage.recentCalls, 0)} 次，消耗 ${supportAmount(usage.recentTokens, 0)} Token。${latest}`,
    };
  }
  if (type === "orders") {
    const latest = orders.last
      ? `最近一笔是“${orders.last.name}”，金额 ¥${supportAmount(orders.last.amount)}，状态为 ${orders.last.status}，创建于 ${supportDate(orders.last.createdAt)}。`
      : "目前没有订单记录。";
    return {
      id: "account_orders",
      answer: `你共有 ${supportAmount(orders.total, 0)} 笔订单，其中已支付 ${supportAmount(orders.paid, 0)} 笔、待支付 ${supportAmount(orders.pending, 0)} 笔。${latest}`,
    };
  }
  if (type === "apiKeys") {
    return {
      id: "account_api_keys",
      answer: `你的账户共创建了 ${supportAmount(apiKeys.total, 0)} 个 API Key，其中 ${supportAmount(apiKeys.active, 0)} 个处于启用状态。为保护账户安全，智能客服不会展示完整密钥；如需管理或重新创建，请进入“账户中心 → API 密钥”。`,
    };
  }
  if (type === "invoices") {
    return {
      id: "account_invoices",
      answer: `你的账户共有 ${supportAmount(invoices.total, 0)} 条发票申请，其中待处理 ${supportAmount(invoices.pending, 0)} 条、已通过或已开具 ${supportAmount(invoices.approved, 0)} 条。详细抬头和处理记录请到账户中心查看。`,
    };
  }
  return {
    id: "account_profile",
    answer: `当前登录账户：${profile.name}，邮箱 ${profile.email}，账户状态为${profile.status}，注册时间为 ${supportDate(profile.createdAt)}。出于安全考虑，智能客服不会读取或展示密码、完整 API Key 等敏感信息。`,
  };
}

export function normalizeSupportTranscript(value) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-12)
    .map((item) => ({
      role: item?.role === "user" ? "user" : "assistant",
      text: text(item?.text, 2000),
    }))
    .filter((item) => item.text);
}

export function normalizeSupportTicketInput(body = {}) {
  const category = SUPPORT_TICKET_CATEGORIES.includes(body.category) ? body.category : "other";
  const message = text(body.message, 3000);
  if (message.length < 5) {
    const error = new Error("请至少填写 5 个字的问题描述");
    error.status = 400;
    throw error;
  }
  return {
    category,
    message,
    transcript: normalizeSupportTranscript(body.transcript),
  };
}

export function normalizeSupportFeedbackInput(body = {}) {
  const rating = body.rating === "up" || body.rating === "down" ? body.rating : "";
  if (!rating) {
    const error = new Error("无效的评价");
    error.status = 400;
    throw error;
  }
  const faqId = text(body.faqId, 80);
  const sensitive = faqId.startsWith("account_");
  return {
    rating,
    faqId,
    question: sensitive ? "" : text(body.question, 1000),
    answer: sensitive ? "" : text(body.answer, 2000),
    sensitive,
  };
}
