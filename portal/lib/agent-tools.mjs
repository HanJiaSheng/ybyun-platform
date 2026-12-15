// 智能体工具调用引擎(Agent Tool Loop)。
// 设计:把 tool-gateway 的工具能力(portal 不能直接 import,因为 portal 容器
// 构建上下文只有 ./portal)以自包含形式移植到 portal/lib,零新增依赖。
//
// 工作流(由 portal/server.js 的 chat 路由调用):
//   1. maybeRunAgentTools() 判断:智能体 + 启用工具 + 查询疑似需要工具 → 进循环
//   2. runAgentLoop() 调上游模型 → planToolCalls 判断是否要工具 →
//      executeToolCall 执行工具 → 工具结果回灌 → 再调模型 → 最多 4 轮
//   3. 命中工具时返回最终答案(含 tool_trace);没命中返回 null,落回原流式路径
//
// 移植自 tool-gateway/src/{tools/*, planner.js, policy.js, utils/json.js, openai.js},
// 按需精简,去掉 portal 用不到的 anthropic/registry/audit 分支。

// ============================================================
// 工具:time_now —— 返回当前时间(支持时区)
// ============================================================
import { toolFailureBillingAction } from "./tool-recovery.mjs";
import { safeFetchText } from "./safe-fetch.mjs";

const timeTool = {
  name: "time_now",
  description: "返回当前日期和时间(可指定时区,默认 Asia/Shanghai)。",
  riskLevel: "L0",
  parameters: {
    type: "object",
    properties: {
      timezone: { type: "string", description: "IANA 时区,如 Asia/Shanghai" },
    },
  },
  async execute(args = {}, context = {}) {
    const timezone = args.timezone || context.config?.timezone || "Asia/Shanghai";
    const now = new Date();
    return {
      iso: now.toISOString(),
      timezone,
      local: new Intl.DateTimeFormat("zh-CN", {
        timeZone: timezone,
        dateStyle: "full",
        timeStyle: "medium",
      }).format(now),
      unix_ms: now.getTime(),
    };
  },
};

// ============================================================
// 工具:calculator —— 安全算术表达式求值(只允许数字和 + - * / % ( ))
// ============================================================
const SAFE_EXPRESSION = /^[\d\s+\-*/%().]+$/;

function assertSafeExpression(expression) {
  if (typeof expression !== "string" || !expression.trim()) {
    throw new Error("calculator 需要表达式");
  }
  if (!SAFE_EXPRESSION.test(expression)) {
    throw new Error("calculator 表达式含不支持的字符");
  }
  if (/\/\s*0(?:\.0+)?(?:\D|$)/.test(expression)) {
    throw new Error("calculator 表达式除以零");
  }
}

const calculatorTool = {
  name: "calculator",
  description: "计算一个基础算术表达式(支持 + - * / % 和括号)。",
  riskLevel: "L0",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        description: "算术表达式,如 (3.14 + 2.5) * 2",
      },
    },
    required: ["expression"],
  },
  async execute(args = {}) {
    const { expression } = args;
    assertSafeExpression(expression);
    // 上面的正则只放行算术语法
    const value = Function(`"use strict"; return (${expression});`)();
    if (!Number.isFinite(value)) {
      throw new Error("calculator 结果非有限数");
    }
    return { expression, value };
  },
};

// ============================================================
// 工具:web_search —— 通过 qnaigc 联网搜索(从 context.config 取 key/url)
// ============================================================
function normalizeSearchItems(body, maxResults) {
  // 兼容多种响应结构:
  //   qnaigc:  { success, data: { query, results: [...] } }
  //   通用:    { data: [...] } / { items: [...] } / { results: [...] }
  const dataField = body?.data;
  const rawItems = Array.isArray(dataField)
    ? dataField
    : (dataField?.results || dataField?.items || body?.items || body?.results || []);
  return rawItems.slice(0, maxResults).map((item) => ({
    title: item.title || item.name || "",
    url: item.url || item.link || "",
    snippet: item.snippet || item.summary || item.content || "",
    published_at: item.published_at || item.date || null,
  }));
}

const webSearchTool = {
  name: "web_search",
  description: "通过联网搜索引擎查询最新网页信息(新闻、时事、实时数据)。",
  riskLevel: "L0",
  billing: { provider: "qiniu", units: 1, unit: "request" },
  isAvailable(context = {}) {
    return Boolean(context.config?.qnaigcKey && context.config?.qnaigcSearchUrl);
  },
  parameters: {
    type: "object",
    properties: {
      query: { type: "string" },
      max_results: { type: "number" },
    },
    required: ["query"],
  },
  async execute(args = {}, context = {}) {
    const { query, max_results: maxResults = 5 } = args;
    const { config = {} } = context;
    if (!config.qnaigcKey) {
      return { disabled: true, message: "web_search 未配置搜索服务", query, items: [] };
    }
    const response = await (context.fetchImpl || globalThis.fetch)(config.qnaigcSearchUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.qnaigcKey}`,
      },
      body: JSON.stringify({ query, max_results: maxResults }),
    });
    const text = await response.text();
    let body;
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
    if (!response.ok) {
      const error = new Error(body?.error?.message || `web_search HTTP ${response.status}`);
      error.status = response.status;
      error.providerOutcome = response.status >= 400 && response.status < 500 ? "rejected" : "unknown";
      throw error;
    }
    return { query, items: normalizeSearchItems(body, maxResults) };
  },
};

// ============================================================
// 工具:web_fetch —— 抓取网页并提取正文
// ============================================================
function stripHtml(html = "", maxChars = 12000) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

const webFetchTool = {
  name: "web_fetch",
  description: "抓取一个网页并提取正文文本(用于读取搜索结果中的具体页面)。",
  riskLevel: "L0",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string" },
      max_chars: { type: "number" },
    },
    required: ["url"],
  },
  async execute(args = {}, context = {}) {
    const maxChars = Math.min(Number(args.max_chars || 12000), 30000);
    const fetched = await safeFetchText(args.url, {
      fetchImpl: context.fetchImpl,
      lookupImpl: context.lookupImpl,
      requestImpl: context.requestImpl,
      timeoutMs: context.config?.webFetchTimeoutMs,
      maxBytes: context.config?.webFetchMaxBytes,
      maxRedirects: context.config?.webFetchMaxRedirects,
    });
    return { url: fetched.url, text: stripHtml(fetched.text, maxChars) };
  },
};

const BUILTIN_TOOLS = [timeTool, calculatorTool, webSearchTool, webFetchTool];

export function getToolRegistry() {
  const tools = new Map();
  for (const tool of BUILTIN_TOOLS) tools.set(tool.name, tool);
  return tools;
}

// ============================================================
// 工具调用策略(policy):校验参数 + 执行
// ============================================================
export class ToolPolicyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ToolPolicyError";
    this.status = status;
  }
}

function validateToolCall(registry, toolName, args = {}) {
  const tool = registry.get(toolName);
  if (!tool) throw new ToolPolicyError(`未知工具: ${toolName}`, 404);
  const schema = tool.parameters || {};
  for (const required of schema.required || []) {
    if (!Object.hasOwn(args, required)) {
      throw new ToolPolicyError(`缺少必填参数: ${required}`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties?.[key];
    if (!property) continue;
    if (property.type && typeof value !== property.type) {
      throw new ToolPolicyError(`参数 ${key} 类型应为 ${property.type}`);
    }
  }
  if (tool.requiresConfirmation) {
    throw new ToolPolicyError(`工具需要确认: ${toolName}`, 403);
  }
  return tool;
}

export async function executeToolCall(registry, toolName, args, context = {}) {
  const tool = validateToolCall(registry, toolName, args);
  if (typeof tool.isAvailable === "function" && !tool.isAvailable(context)) {
    throw new ToolPolicyError(`工具服务未配置: ${toolName}`, 503);
  }
  const start = Date.now();
  const toolCallId = `call_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
  const billingId = `${String(context.billingScope || "portal-agent")}:${toolCallId}`;
  let reserved = false;
  let billing = null;
  if (tool.billing && typeof context.billTool === "function") {
    const response = await context.billTool({
      action: "reserve",
      billingId,
      tool: tool.name,
      units: Number(tool.billing.units || 1),
      conversationModel: context.conversationModel,
    });
    billing = response?.charge || response || null;
    reserved = true;
  }
  let result;
  try {
    result = await tool.execute(args, context);
  } catch (error) {
    if (reserved) {
      const action = toolFailureBillingAction(error);
      try {
        await context.billTool({
          action,
          billingId,
          tool: tool.name,
          units: Number(tool.billing.units || 1),
        });
      } catch (terminalError) {
        console.error(`[agent-tools] tool ${action} pending ${billingId}: ${terminalError.message}`);
      }
    }
    const wrapped = new ToolPolicyError(
      error.message || `工具失败: ${toolName}`,
      Number.isInteger(Number(error?.status)) ? Number(error.status) : 502,
    );
    wrapped.providerOutcome = error?.providerOutcome || "unknown";
    throw wrapped;
  }
  // The provider request succeeded. Never refund a settlement transport error:
  // Qiniu has already incurred and recorded the tool cost.
  if (reserved) {
    const response = await context.billTool({
      action: "settle",
      billingId,
      tool: tool.name,
      units: Number(tool.billing.units || 1),
    });
    billing = response?.charge || response || billing;
  }
  return {
    tool_call_id: toolCallId,
    tool: tool.name,
    status: "ok",
    duration_ms: Date.now() - start,
    result,
    risk_level: tool.riskLevel,
    ...(billing ? { billing } : {}),
  };
}

// ============================================================
// JSON 提取(从模型输出里抠出第一个完整 JSON 对象,兼容 ```json 包裹)
// ============================================================
export function extractFirstJsonObject(text = "") {
  const cleaned = String(text).replace(/```json/gi, "```").replace(/```/g, "");
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (escaped) { escaped = false; continue; }
    if (ch === "\\") { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

// ============================================================
// Planner:从模型响应里判断是否需要工具调用(三档优先级)
//   1. native:模型返回标准 OpenAI tool_calls
//   2. json:模型在 content 里输出了 {"action":"tool_call",...}
//   3. rule:基于用户 query 关键词的规则兜底(只在第 0 轮)
// ============================================================
const TIME_PATTERNS = /(今天|现在|几点|几号|日期|星期|当前时间|今年|本月|current|date|time)/i;
const REALTIME_PATTERNS = /(最新|实时|新闻|搜索|查一下|查查|联网|网页|网址|搜一下|搜搜|recent|latest|news|search)/i;
// 算术:符号 + 中文运算词(乘以/加上/减去/除以 等)
const ARITHMETIC_PATTERN = /[-+*/%()×÷]|(乘以|加上|加|减去|减|除以|除|等于|等于多少|算一下|计算)/;
const ARITHMETIC_EXTRACT = /[\d\s+\-*/%().×÷]{3,}/;

function callId(prefix = "call") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
}

function parseArgs(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function nativeToolCalls(modelMessage) {
  const toolCalls = modelMessage?.tool_calls || [];
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return [];
  return toolCalls
    .filter((c) => c?.function?.name)
    .map((c) => ({
      id: c.id || callId("native"),
      name: c.function.name,
      arguments: parseArgs(c.function.arguments),
    }));
}

function jsonToolCalls(modelMessage) {
  const parsed = extractFirstJsonObject(modelMessage?.content || "");
  if (!parsed || parsed.action !== "tool_call" || !parsed.tool) return [];
  return [{ id: parsed.id || callId("json"), name: parsed.tool, arguments: parseArgs(parsed.arguments) }];
}

function ruleToolCalls(userText = "") {
  const text = String(userText);
  if (TIME_PATTERNS.test(text)) {
    return [{ id: callId("rule"), name: "time_now", arguments: {} }];
  }
  if (REALTIME_PATTERNS.test(text)) {
    return [{ id: callId("rule"), name: "web_search", arguments: { query: text, max_results: 5 } }];
  }
  if (/\d/.test(text) && ARITHMETIC_PATTERN.test(text)) {
    // 中文运算词 → ASCII 符号,方便 calculator 直接求值
    const normalized = text
      .replace(/乘以|×/g, "*")
      .replace(/除以|÷/g, "/")
      .replace(/加上|加/g, "+")
      .replace(/减去|减/g, "-")
      .replace(/等于多少|等于|算一下|计算|多少|[?？]/g, "");
    const expression = normalized.match(ARITHMETIC_EXTRACT)?.[0]?.trim();
    if (expression && /[-+*/%]/.test(expression)) {
      return [{ id: callId("rule"), name: "calculator", arguments: { expression } }];
    }
  }
  return [];
}

export function planToolCalls({ modelMessage = {}, userText = "", allowRuleFallback = true } = {}) {
  const native = nativeToolCalls(modelMessage);
  if (native.length) return { needsTools: true, calls: native, source: "native" };
  const json = jsonToolCalls(modelMessage);
  if (json.length) return { needsTools: true, calls: json, source: "json" };
  if (allowRuleFallback) {
    const rule = ruleToolCalls(userText);
    if (rule.length) return { needsTools: true, calls: rule, source: "rule" };
  }
  return { needsTools: false, calls: [], source: "none" };
}

/**
 * 轻量预判:用户查询是否"可能需要工具"。用于决定要不要进 agent loop。
 * 比 planner 的 ruleToolCalls 更宽松一点(宁可进循环让模型自己决定),
 * 但纯问候/闲聊不进(避免无谓的多轮调用)。
 */
export function queryMightNeedTools(userText = "") {
  const q = String(userText || "").trim();
  if (q.length < 2) return false;
  const greetings = /^(你好|您好|嗨|哈喽|hi|hello|hey|在吗|在不在|谢谢|感谢|thanks|再见|晚安|早安|你是谁|你叫什么|介绍一下|自我介绍|能做什么|有什么功能)[啊吗呢!！。.~~]*$/i;
  if (greetings.test(q)) return false;
  return TIME_PATTERNS.test(q) || REALTIME_PATTERNS.test(q) || (/\d/.test(q) && ARITHMETIC_PATTERN.test(q));
}

// ============================================================
// 模型调用:参数化(不写死 model / 不写死 upstream url)
// ============================================================
async function callChatModel({ url, apiKey, payload }) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!response.ok) {
    const msg = body?.error?.message || `模型上游 HTTP ${response.status}`;
    const err = new Error(msg);
    err.status = response.status;
    err.upstreamBody = body;
    throw err;
  }
  return body;
}

function toolInstruction(timezone = "Asia/Shanghai") {
  return {
    role: "system",
    content: [
      `当前时区: ${timezone}`,
      "你可以请求工具,但不能假装已经调用过工具,除非工具结果已提供。",
      "如果需要工具,优先使用 OpenAI tool_calls;如果不支持,只输出 JSON:",
      '{"action":"tool_call","tool":"工具名","arguments":{}}',
      "可用工具:",
      "  time_now: 查当前日期时间",
      "  web_search: 联网搜索(query)",
      "  web_fetch: 读取网页正文(url)",
      "  calculator: 算术计算(expression)",
    ].join("\n"),
  };
}

function truncateResult(value, limit) {
  const text = JSON.stringify(value);
  return text.length <= limit ? text : `${text.slice(0, limit)}...<truncated>`;
}

// ============================================================
// 核心:Agent 工具调用循环
// ============================================================
/**
 * 运行智能体工具调用循环。
 * @param {Object} opts
 * @param {string} opts.model 模型名(透传给上游)
 * @param {Array} opts.messages 用户消息历史(不含 system)
 * @param {Object} opts.agent 智能体对象(取 systemPrompt/timezone)
 * @param {string} opts.userQuery 最新用户文本(用于 rule 兜底)
 * @param {Object} opts.upstream { url, apiKey } 上游 chat/completions 地址
 * @param {Object} opts.toolConfig { qnaigcKey, qnaigcSearchUrl } 工具配置
 * @param {string[]} opts.extraSysParts 额外 system 片段(时间/任务模式等)
 * @param {number} [opts.maxRounds=4] 最大工具调用轮次
 * @param {number} [opts.maxToolResultChars=12000] 单个工具结果截断长度
 * @returns {Promise<Object|null>} 返回最终 OpenAI 兼容响应(含 tool_trace);上游错误时抛出
 */
export async function runAgentLoop({
  model,
  conversationModel = model,
  messages,
  agent,
  userQuery,
  upstream,
  toolConfig,
  billTool,
  billingScope = "portal-agent",
  extraSysParts = [],
  maxRounds = 4,
  maxToolResultChars = 12000,
}) {
  const registry = getToolRegistry();
  const timezone = toolConfig?.timezone || "Asia/Shanghai";
  const sysParts = [];
  if (agent?.systemPrompt) sysParts.push(agent.systemPrompt);
  for (const p of extraSysParts) if (p) sysParts.push(p);

  // agent loop 内部完全自管 system 消息:角色 prompt + 工具说明 + 额外片段
  const baseMessages = [
    { role: "system", content: sysParts.join("\n\n") },
    toolInstruction(timezone),
    ...messages,
  ];

  const toolTrace = [];
  const usages = [];
  const basePayload = (extra) => ({
    model,
    messages: extra ? baseMessages : [...baseMessages],
    stream: false,
    ...(agent?.temperature !== undefined ? { temperature: Number(agent.temperature) } : {}),
    ...(agent?.topP !== undefined ? { top_p: Number(agent.topP) } : {}),
    ...(agent?.maxTokens ? { max_tokens: Number(agent.maxTokens) } : {}),
  });

  let response = await callChatModel({
    url: upstream.url,
    apiKey: upstream.apiKey,
    payload: basePayload(false),
  });
  usages.push(response.usage);
  let modelMessage = response.choices?.[0]?.message || { role: "assistant", content: "" };

  const ctx = {
    config: { ...toolConfig, timezone },
    billTool,
    billingScope,
    conversationModel,
  };
  // 防死循环:记录上一轮的工具调用签名(工具名+参数),若连续两轮完全相同则跳出
  let lastCallSignature = "";

  for (let round = 0; round < maxRounds; round += 1) {
    const plan = planToolCalls({ modelMessage, userText: userQuery, allowRuleFallback: round === 0 });
    if (!plan.needsTools) {
      return finalizeResponse(model, modelMessage, usages, toolTrace, round, plan.source);
    }

    // 死循环检测:本轮所有调用的签名,与上一轮完全相同 → 模型卡住了,强制返回当前 message
    const currentSig = plan.calls.map((c) => `${c.name}:${JSON.stringify(c.arguments)}`).sort().join("|");
    if (currentSig && currentSig === lastCallSignature && round > 0) {
      console.log(`[agent-tools] 检测到工具调用死循环(round=${round + 1}),强制结束`);
      return finalizeResponse(model, modelMessage, usages, toolTrace, round, "loop_break");
    }
    lastCallSignature = currentSig;

    // 把模型这次的输出(可能含 tool_call 意图)加进历史,再追加工具结果
    baseMessages.push(modelMessage);

    for (const call of plan.calls.slice(0, 4)) {
      let result;
      try {
        result = await executeToolCall(registry, call.name, call.arguments, ctx);
      } catch (err) {
        result = {
          tool_call_id: call.id || callId("err"),
          tool: call.name,
          status: "error",
          duration_ms: 0,
          result: { error: err.message || "工具执行失败" },
          risk_level: "L0",
        };
      }
      toolTrace.push({
        round: round + 1,
        tool_call_id: result.tool_call_id,
        tool: result.tool,
        arguments: call.arguments,
        status: result.status,
        duration_ms: result.duration_ms,
        risk_level: result.risk_level,
        source: plan.source,
        ...(result.billing ? { billing: result.billing } : {}),
      });
      baseMessages.push({
        role: "tool",
        tool_call_id: result.tool_call_id,
        name: result.tool,
        content: truncateResult(result.result, maxToolResultChars),
      });
    }

    // 再调一次模型,让它消化工具结果并继续
    response = await callChatModel({
      url: upstream.url,
      apiKey: upstream.apiKey,
      payload: basePayload(true),
    });
    usages.push(response.usage);
    modelMessage = response.choices?.[0]?.message || { role: "assistant", content: "" };
  }

  // 达到轮次上限:返回最后的模型输出 + 提示
  return finalizeResponse(
    model,
    { role: "assistant", content: "（工具调用已达上限,基于已有信息回答。）\n\n" + (modelMessage.content || "") },
    usages,
    toolTrace,
    maxRounds,
    "capped"
  );
}

function usageNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

/**
 * Sum all model rounds in an agent/tool loop without double-counting thinking.
 * OpenAI-compatible usage includes reasoning in completion_tokens; the nested
 * detail is retained only as an auditable breakdown.
 */
export function aggregateModelUsage(usages = []) {
  const total = {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    prompt_tokens_details: { cached_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 0 },
  };
  for (const usage of Array.isArray(usages) ? usages : []) {
    const promptTokens = usageNumber(usage?.prompt_tokens);
    const completionTokens = usageNumber(usage?.completion_tokens);
    const reportedTotal = usageNumber(usage?.total_tokens);
    total.prompt_tokens += promptTokens;
    total.completion_tokens += completionTokens;
    total.total_tokens += reportedTotal || promptTokens + completionTokens;
    total.prompt_tokens_details.cached_tokens += usageNumber(
      usage?.prompt_tokens_details?.cached_tokens ?? usage?.cache_tokens,
    );
    total.completion_tokens_details.reasoning_tokens += usageNumber(
      usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens,
    );
  }
  return total;
}

function finalizeResponse(model, message, usages, toolTrace, rounds, source) {
  const total = aggregateModelUsage(usages);
  return {
    id: `chatcmpl_agent_${Date.now().toString(36)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: "stop" }],
    usage: total,
    tool_trace: toolTrace,
    _agent_meta: { rounds, source, hit_tools: Boolean(toolTrace.length) },
  };
}

// ============================================================
// 入口:决定是否走 agent loop,命中则返回结果,否则返回 null
// ============================================================
/**
 * 智能体工具调用入口。portal chat 路由调用:
 *   const r = await maybeRunAgentTools({...});
 *   if (r) { 返回给前端; }
 *   else { 走原流式路径; }
 *
 * 触发条件:agent 启用工具 + 查询疑似需要工具。两者满足才进循环,
 * 否则返回 null,让 portal 走原 SSE 流式路径(保留打字效果)。
 *
 * @param {Object} opts
 * @param {Object} opts.agent 智能体(已校验 enableTools)
 * @param {string} opts.userQuery 最新用户文本
 * @param {Object} opts.upstream { url, apiKey }
 * @param {Object} opts.toolConfig { qnaigcKey, qnaigcSearchUrl, timezone }
 * @param {Array} opts.messages 用户消息历史
 * @param {string} opts.model 模型名
 * @param {string[]} [opts.extraSysParts] 额外 system 片段
 * @returns {Promise<Object|null>}
 */
export async function maybeRunAgentTools(opts) {
  const { agent, userQuery } = opts;
  if (!agent || agent.enableTools === false) return null;
  if (!queryMightNeedTools(userQuery)) {
    // 查询不需要工具:返回 null,走原流式路径
    return null;
  }
  try {
    const result = await runAgentLoop(opts);
    // 如果循环跑完一轮但模型没调任何工具(纯 rule 兜底但实际没命中),
    // 也让位给原流式路径,体验更好。
    if (result?._agent_meta && !result._agent_meta.hit_tools) {
      return null;
    }
    return result;
  } catch (err) {
    console.log(`[agent-tools] 工具循环失败,降级走原路径: ${err.message}`);
    return null;
  }
}
