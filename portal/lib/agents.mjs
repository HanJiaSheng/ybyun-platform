// 智能体管理(Agent Hub)的核心数据结构和辅助函数。
// 设计参照 lib/invoice.mjs / lib/alipay.mjs:集中放业务逻辑,不塞进 server.js。
// 由 portal/server.js 导入。涉及:智能体数据规范化、CRUD 辅助、system prompt 构建。
//
// 智能体数据结构(存在 store.agents[]):
// {
//   id, name, avatar(emoji 或颜色), description,
//   systemPrompt,            // system 消息(角色设定/行为约束)
//   welcomeMessage,          // 开场白(进入对话时自动发一条)
//   model,                   // 指定模型(如 "GLM-5.2");空则用用户选择的模型
//   temperature, topP, maxTokens,  // 模型参数覆盖
//   category,                // 分类(如 "办公/编程/写作/教育")
//   status,                  // "draft" | "published" | "offline"
//   enableTools,             // 是否启用工具调用(联网搜索/网页读取/计算器/时间)
//   usageCount,              // 使用次数(用户每次对话 +1)
//   knowledgeBaseId,         // 绑定的知识库 ID(阶段 2 RAG 用,现在保留字段)
//   createdAt, updatedAt
// }

/** 默认智能体分类 */
export const AGENT_CATEGORIES = ["办公效率", "编程开发", "文案写作", "学习教育", "数据分析", "客服支持", "其他"];

/** 预置智能体(首次初始化时填充,让平台开箱即有几个可用智能体) */
export const PRESET_AGENTS = [
  {
    name: "代码助手",
    avatar: "💻",
    description: "精通多种编程语言，帮你写代码、调 Bug、做代码审查。",
    systemPrompt: "你是一位资深的编程助手。用户会问你编程问题，请给出准确、简洁的代码示例和解释。代码块请标注语言，复杂问题先给思路再给代码。",
    welcomeMessage: "你好！我是代码助手，有什么编程问题尽管问我 🚀",
    model: "z-ai/glm-5.2",
    category: "编程开发",
    temperature: 0.3,
  },
  {
    name: "文案写手",
    avatar: "✍️",
    description: "营销文案、产品介绍、公文写作，各种文字创作信手拈来。",
    systemPrompt: "你是一位专业的文案写手。根据用户的需求创作文案，风格灵活切换（正式/活泼/文艺）。注意排版清晰、重点突出。",
    welcomeMessage: "你好！需要写什么文案？告诉我主题和风格，我来帮你 ✨",
    model: "doubao-seed-1.6-flash",
    category: "文案写作",
    temperature: 0.7,
  },
  {
    name: "翻译专家",
    avatar: "🌐",
    description: "中英日韩多语言互译，支持专业术语和口语化翻译。",
    systemPrompt: "你是一位精通多国语言的翻译专家。用户给你文本，请翻译成目标语言。翻译要准确自然，专业术语保留原文括注。",
    welcomeMessage: "你好！把要翻译的内容发给我，告诉我目标语言 🌍",
    model: "doubao-seed-1.6-thinking",
    category: "办公效率",
    temperature: 0.2,
  },
];

/**
 * 规范化单个智能体对象(补默认字段)。
 * @param {Object} a 原始对象
 * @returns {Object} 规范化后的智能体
 */
export function normalizeAgent(a = {}) {
  return {
    id: a.id || ("agent_" + Math.random().toString(36).slice(2, 16)),
    name: String(a.name || "未命名智能体").trim(),
    avatar: String(a.avatar || "🤖").trim(),
    description: String(a.description || "").trim(),
    systemPrompt: String(a.systemPrompt || "").trim(),
    welcomeMessage: String(a.welcomeMessage || "").trim(),
    model: String(a.model || "").trim(),
    temperature: a.temperature !== undefined ? Number(a.temperature) : undefined,
    topP: a.topP !== undefined ? Number(a.topP) : undefined,
    maxTokens: a.maxTokens !== undefined ? Number(a.maxTokens) : undefined,
    category: a.category || "其他",
    status: a.status || "draft",
    enableTools: a.enableTools !== undefined ? Boolean(a.enableTools) : true,
    usageCount: Number(a.usageCount || 0),
    knowledgeBaseId: a.knowledgeBaseId || null,
    createdAt: a.createdAt || Date.now(),
    updatedAt: a.updatedAt || Date.now(),
  };
}

/**
 * 规范化 store.agents 数组(补默认值 + 首次初始化预置智能体)。
 * 由 normalizeStore 调用。
 * @param {Array} agents 原始数组
 * @returns {Array} 规范化后的数组
 */
export function normalizeAgents(agents) {
  if (!Array.isArray(agents)) {
    // 首次初始化:填充预置智能体(全部 published)
    return PRESET_AGENTS.map((a) => normalizeAgent({ ...a, status: "published" }));
  }
  return agents.map(normalizeAgent);
}

/**
 * 从请求 body 构建智能体对象(用于创建/更新)。
 * 只取白名单字段,忽略 id/usageCount/createdAt(这些服务端管理)。
 * @param {Object} body 请求 body
 * @param {boolean} isUpdate 是否更新(更新时 updatedAt 刷新)
 * @returns {Object} 干净的智能体字段
 */
export function agentFromBody(body = {}, isUpdate = false) {
  const fields = {
    name: String(body.name || "").trim(),
    avatar: String(body.avatar || "🤖").trim(),
    description: String(body.description || "").trim(),
    systemPrompt: String(body.systemPrompt || "").trim(),
    welcomeMessage: String(body.welcomeMessage || "").trim(),
    model: String(body.model || "").trim(),
    category: body.category || "其他",
    status: body.status || "draft",
    enableTools: body.enableTools !== undefined ? Boolean(body.enableTools) : true,
    knowledgeBaseId: body.knowledgeBaseId || null,
  };
  // 可选的模型参数(只在接受到值时设置)
  if (body.temperature !== undefined && body.temperature !== "") fields.temperature = Number(body.temperature);
  if (body.topP !== undefined && body.topP !== "") fields.topP = Number(body.topP);
  if (body.maxTokens !== undefined && body.maxTokens !== "") fields.maxTokens = Number(body.maxTokens);
  if (isUpdate) fields.updatedAt = Date.now();
  return fields;
}

/**
 * 构建对话时注入的 system prompt。
 * 如果智能体有 systemPrompt,把它放在最前面(作为角色设定);
 * 其余的 sysParts(时间/搜索结果)在后面追加。
 *
 * @param {Object} agent 智能体对象
 * @param {string[]} extraParts 其他 system 片段(时间/搜索)
 * @returns {string} 完整 system 消息内容
 */
export function buildAgentSystemMessage(agent, extraParts = []) {
  const parts = [];
  if (agent?.systemPrompt) parts.push(agent.systemPrompt);
  for (const p of extraParts) {
    if (p) parts.push(p);
  }
  return parts.join("\n\n");
}

/**
 * 对外公开的智能体信息(脱敏:去掉 systemPrompt 等内部字段)。
 * 给用户端 /api/customer/agents 返回时用。
 * @param {Object} agent 完整智能体
 * @returns {Object} 公开信息
 */
export function publicAgent(agent) {
  const { systemPrompt, ...safe } = agent;
  return {
    ...safe,
    hasSystemPrompt: Boolean(systemPrompt),
  };
}
