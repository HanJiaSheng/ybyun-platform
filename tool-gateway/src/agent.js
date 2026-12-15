import { callChatModel } from './openai.js';
import { executeToolCall } from './policy.js';
import { planToolCalls } from './planner.js';
import { getToolRegistry, listToolDefinitions } from './registry.js';

function latestUserText(messages = []) {
  const userMessage = [...messages].reverse().find((message) => message.role === 'user');
  return typeof userMessage?.content === 'string' ? userMessage.content : '';
}

function toolInstruction(config, registry) {
  const toolNames = listToolDefinitions(registry)
    .map((tool) => `${tool.name}: ${tool.description}`)
    .join('\n');
  return {
    role: 'system',
    content: [
      `当前时区: ${config.timezone || 'Asia/Shanghai'}`,
      '你可以请求工具，但不能声称已经调用工具，除非工具结果已提供。',
      '如果需要工具，请优先使用 OpenAI tool_calls；如果不能使用，请只输出 JSON:',
      '{"action":"tool_call","tool":"工具名","arguments":{}}',
      '可用工具:',
      toolNames,
    ].join('\n'),
  };
}

function usageNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

/**
 * Aggregate every model round used by a tool loop.
 *
 * OpenAI-compatible providers include reasoning tokens in completion_tokens.
 * Keep the reasoning breakdown for auditability, but never add it to
 * completion_tokens a second time. Tool-call arguments are part of the model
 * output; tool results/history are counted in the following round's prompt.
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

function truncateResult(value, limit) {
  const text = JSON.stringify(value);
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit)}...<truncated>`;
}

function openAiResponse(config, message, usage, toolTrace, includeTrace) {
  const body = {
    id: `chatcmpl_${Date.now().toString(36)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: config.publicModelName,
    choices: [{
      index: 0,
      message,
      finish_reason: 'stop',
    }],
    usage,
  };
  if (includeTrace) {
    body.tool_trace = toolTrace;
  }
  return body;
}

export async function runChatCompletion(config, requestBody, deps = {}) {
  const registry = deps.registry || getToolRegistry();
  const callModel = deps.callModel || callChatModel;
  const messages = [...(requestBody.messages || [])];
  const includeTrace = Boolean(requestBody.tool_trace);
  const toolTrace = [];
  const usages = [];
  const userText = latestUserText(messages);

  const basePayload = {
    ...requestBody,
    model: config.modelName,
    messages: [toolInstruction(config, registry), ...messages],
  };

  let response = await callModel(config, basePayload, { apiKey: deps.apiKey });
  usages.push(response.usage);
  let modelMessage = response.choices?.[0]?.message || { role: 'assistant', content: '' };

  for (let round = 0; round < config.maxToolRounds; round += 1) {
    const plan = planToolCalls({ modelMessage, userText, allowRuleFallback: round === 0 });
    if (!plan.needsTools) {
      return openAiResponse(config, modelMessage, aggregateModelUsage(usages), toolTrace, includeTrace);
    }

    for (const call of plan.calls.slice(0, config.maxParallelTools || 4)) {
      const result = await executeToolCall(registry, call.name, call.arguments, {
        config,
        billingClient: deps.billingClient,
        billingRequestId: deps.billingRequestId,
        billingRound: round + 1,
        toolCallId: call.id,
        apiKey: deps.apiKey,
      });
      toolTrace.push({
        round: round + 1,
        tool_call_id: result.tool_call_id,
        tool: result.tool,
        arguments: call.arguments,
        status: result.status,
        duration_ms: result.duration_ms,
        risk_level: result.risk_level,
        source: plan.source,
      });
      messages.push({
        role: 'tool',
        tool_call_id: result.tool_call_id,
        name: result.tool,
        content: truncateResult(result.result, config.maxToolResultChars || 12000),
      });
    }

    response = await callModel(config, {
      ...requestBody,
      model: config.modelName,
      messages: [toolInstruction(config, registry), ...messages],
    }, { apiKey: deps.apiKey });
    usages.push(response.usage);
    modelMessage = response.choices?.[0]?.message || { role: 'assistant', content: '' };
  }

  return openAiResponse(
    config,
    { role: 'assistant', content: '工具调用轮次已达到上限，无法继续自动执行。请缩小问题范围后重试。' },
    aggregateModelUsage(usages),
    toolTrace,
    includeTrace,
  );
}
