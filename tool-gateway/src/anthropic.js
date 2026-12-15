// Anthropic Messages ↔ OpenAI Chat Completions 工具桥(Claude Code 用)。
// 设计:CC 自己驱动工具循环;本桥只做透传翻译——把 CC 的 /v1/messages + tools
// 翻译成后端 OpenAI /chat/completions + tools,再把 tool_calls 翻回 tool_use 块。
// 不跑任何"内部 agent 循环",工具全由 CC 端执行。
import { callChatModel } from './openai.js';

function systemToText(system) {
  if (!system) return '';
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return system.map((b) => (b && b.text) || '').join('\n');
  return '';
}

function blockToText(block) {
  if (typeof block === 'string') return block;
  if (!block || typeof block !== 'object') return '';
  if (block.type === 'text') return block.text || '';
  return '';
}

// Anthropic messages(含 tool_use / tool_result 块)→ OpenAI messages
function anthropicToOpenAiMessages(body = {}) {
  const out = [];
  const sys = systemToText(body.system);
  if (sys) out.push({ role: 'system', content: sys });

  for (const m of body.messages || []) {
    const blocks = Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }];

    if (m.role === 'user') {
      // 先把 tool_result 拆成 tool 消息,再把 text 合成 user 消息(顺序按原意保留)
      const textParts = [];
      for (const b of blocks) {
        if (b && b.type === 'tool_result') {
          const rc = Array.isArray(b.content)
            ? b.content.map((x) => blockToText(x)).filter(Boolean).join('\n')
            : typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
          out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: rc || '' });
        } else {
          const t = blockToText(b);
          if (t) textParts.push(t);
        }
      }
      if (textParts.length) out.push({ role: 'user', content: textParts.join('\n') });
    } else {
      // assistant:text + tool_use(→ tool_calls)
      const textParts = [];
      const toolCalls = [];
      for (const b of blocks) {
        if (b && b.type === 'tool_use') {
          toolCalls.push({
            id: b.id,
            type: 'function',
            function: { name: b.name, arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input || {}) },
          });
        } else {
          const t = blockToText(b);
          if (t) textParts.push(t);
        }
      }
      const msg = { role: 'assistant', content: textParts.join('\n') || null };
      if (toolCalls.length) msg.tool_calls = toolCalls;
      out.push(msg);
    }
  }
  return out;
}

function anthropicToOpenAiTools(tools) {
  if (!Array.isArray(tools) || !tools.length) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.input_schema || { type: 'object', properties: {} },
    },
  }));
}

function anthropicToOpenAiToolChoice(tc) {
  if (!tc) return undefined;
  if (tc.type === 'auto') return 'auto';
  if (tc.type === 'any') return 'required';
  if (tc.type === 'none') return 'none';
  if (tc.type === 'tool' && tc.name) return { type: 'function', function: { name: tc.name } };
  return undefined;
}

// 组装给后端的 OpenAI 请求
export function buildOpenAiRequest(body = {}, config) {
  const req = {
    model: config.modelName,
    messages: anthropicToOpenAiMessages(body),
    max_tokens: body.max_tokens || 4096,
    stream: false, // 桥内部一次性取完整结果,再以 SSE 形式喂给 CC(见 writeAnthropicStream)
    // GLM 默认深度思考会拖慢工具调用,关掉思考直接出 tool_call(CC 不需要 reasoning)
    chat_template_kwargs: body.chat_template_kwargs || { enable_thinking: false },
  };
  if (body.temperature !== undefined) req.temperature = body.temperature;
  if (body.top_p !== undefined) req.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length) req.stop = body.stop_sequences;
  const tools = anthropicToOpenAiTools(body.tools);
  if (tools) req.tools = tools;
  const tc = anthropicToOpenAiToolChoice(body.tool_choice);
  if (tc !== undefined) req.tool_choice = tc;
  return req;
}

// OpenAI 响应 → Anthropic message(支持 tool_calls → tool_use)
export function openAiToAnthropic(oai = {}, requestedModel) {
  const choice = oai.choices?.[0] || {};
  const msg = choice.message || {};
  const content = [];
  if (msg.content) content.push({ type: 'text', text: String(msg.content) });
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    for (const tc of msg.tool_calls) {
      let input = {};
      try {
        input = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        input = {};
      }
      content.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
    }
  }
  let stopReason = 'end_turn';
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) stopReason = 'tool_use';
  else if (choice.finish_reason === 'length') stopReason = 'max_tokens';
  else if (choice.finish_reason === 'stop_sequence') stopReason = 'stop_sequence';
  if (!content.length) content.push({ type: 'text', text: '' });
  return {
    id: `msg_${Date.now().toString(36)}`,
    type: 'message',
    role: 'assistant',
    model: requestedModel || oai.model || 'glm-5.2',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: Number(oai.usage?.prompt_tokens || 0),
      output_tokens: Number(oai.usage?.completion_tokens || 0),
    },
  };
}

// 跑一次:翻译→调后端→翻回 Anthropic(纯透传,无内部工具循环)
export async function runAnthropicMessages(config, body = {}, deps = {}) {
  const oaiReq = buildOpenAiRequest(body, config);
  const callModel = deps.callModel || callChatModel;
  const oaiResp = await callModel(config, oaiReq, { apiKey: deps.apiKey });
  return openAiToAnthropic(oaiResp, body.model || config.publicModelName);
}

// 把完整 message 以 Anthropic SSE 事件序列喂给客户端(text + tool_use 都发)。
// 非真·逐 token 流式(后端一次性返回),但事件格式合规,CC 能正常解析。
export function writeAnthropicStream(res, message) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  const emit = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  emit('message_start', {
    type: 'message_start',
    message: { ...message, content: [], stop_reason: null, stop_sequence: null },
  });
  message.content.forEach((block, i) => {
    if (block.type === 'tool_use') {
      emit('content_block_start', {
        type: 'content_block_start',
        index: i,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      });
      emit('content_block_delta', {
        type: 'content_block_delta',
        index: i,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input || {}) },
      });
    } else {
      emit('content_block_start', {
        type: 'content_block_start',
        index: i,
        content_block: { type: 'text', text: '' },
      });
      emit('content_block_delta', {
        type: 'content_block_delta',
        index: i,
        delta: { type: 'text_delta', text: block.text || '' },
      });
    }
    emit('content_block_stop', { type: 'content_block_stop', index: i });
  });
  emit('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: message.stop_reason, stop_sequence: null },
    usage: { output_tokens: message.usage.output_tokens },
  });
  emit('message_stop', { type: 'message_stop' });
  res.end();
}

export function estimateAnthropicTokens(body = {}) {
  const text = [
    systemToText(body.system),
    ...(body.messages || []).map((m) => (Array.isArray(m.content) ? m.content.map(blockToText).join('\n') : blockToText(m.content))),
  ]
    .filter(Boolean)
    .join('\n');
  return Math.max(1, Math.ceil(text.length / 4));
}
