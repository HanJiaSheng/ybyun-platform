import { extractFirstJsonObject } from './utils/json.js';

const TIME_PATTERNS = /(今天|现在|几点|几号|日期|星期|当前时间|今年|本月)/;
const REALTIME_PATTERNS = /(最新|实时|新闻|搜索|查一下|联网|网页|网址|url|URL)/;
const ARITHMETIC_PATTERN = /[-+*/%()]/;
const ARITHMETIC_EXTRACT = /[\d\s+\-*/%().]{3,}/;

function callId(prefix = 'call') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`;
}

function parseArguments(value) {
  if (!value) {
    return {};
  }
  if (typeof value === 'object') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function nativeToolCalls(modelMessage) {
  const toolCalls = modelMessage?.tool_calls || [];
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return [];
  }
  return toolCalls
    .filter((call) => call?.function?.name)
    .map((call) => ({
      id: call.id || callId('native'),
      name: call.function.name,
      arguments: parseArguments(call.function.arguments),
    }));
}

function jsonToolCalls(modelMessage) {
  const parsed = extractFirstJsonObject(modelMessage?.content || '');
  if (!parsed || parsed.action !== 'tool_call' || !parsed.tool) {
    return [];
  }
  return [{
    id: parsed.id || callId('json'),
    name: parsed.tool,
    arguments: parseArguments(parsed.arguments),
  }];
}

function ruleToolCalls(userText = '') {
  const text = String(userText);
  if (TIME_PATTERNS.test(text)) {
    return [{ id: callId('rule'), name: 'time_now', arguments: {} }];
  }
  if (REALTIME_PATTERNS.test(text)) {
    return [{ id: callId('rule'), name: 'web_search', arguments: { query: text, max_results: 5 } }];
  }
  if (/\d/.test(text) && ARITHMETIC_PATTERN.test(text)) {
    const expression = text.match(ARITHMETIC_EXTRACT)?.[0]?.trim();
    if (expression) {
      return [{ id: callId('rule'), name: 'calculator', arguments: { expression } }];
    }
  }
  return [];
}

export function planToolCalls({ modelMessage = {}, userText = '', allowRuleFallback = true } = {}) {
  const native = nativeToolCalls(modelMessage);
  if (native.length) {
    return { needsTools: true, calls: native, source: 'native' };
  }
  const json = jsonToolCalls(modelMessage);
  if (json.length) {
    return { needsTools: true, calls: json, source: 'json' };
  }
  if (allowRuleFallback) {
    const rule = ruleToolCalls(userText);
    if (rule.length) {
      return { needsTools: true, calls: rule, source: 'rule' };
    }
  }
  return { needsTools: false, calls: [], source: 'none' };
}
