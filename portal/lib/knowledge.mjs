// 知识库 RAG 系统。
// 设计:
//   - 文档元数据存 store.json(store.knowledgeBases),轻量、复用现有存储
//   - 文档分块(chunk)+ 向量存 MySQL 表 agent_kb_vectors(向量以 JSON 存,JS 算余弦相似度)
//   - embedding 调用走 SiliconFlow API(BAAI/bge-m3,1024 维,中文最强开源 embedding)
//     SiliconFlow key 由 server.js 从 env 注入;无 key 时检索降级为关键词匹配
//
// 由 portal/server.js 导入。涉及:
//   - 知识库 CRUD(knowledgeBases)
//   - 文档摄入(text → 分块 → embedding → 存向量)
//   - 检索(query → embedding → 余弦 top-K → 返回相关块)

/** 默认分块参数 */
const CHUNK_SIZE = 500;      // 每块约 500 字(中文按字符,英文按词)
const CHUNK_OVERLAP = 80;    // 块间重叠 80 字,保证上下文连续
const TOP_K = 5;             // 检索返回最相关的 5 块
const EMBEDDING_MODEL = "BAAI/bge-m3";
const EMBEDDING_DIM = 1024;

/**
 * 规范化知识库对象。
 */
export function normalizeKnowledgeBase(kb = {}) {
  return {
    id: kb.id || ("kb_" + Math.random().toString(36).slice(2, 16)),
    name: String(kb.name || "未命名知识库").trim(),
    description: String(kb.description || "").trim(),
    status: kb.status || "active",          // active | archived
    documentCount: Number(kb.documentCount || 0),
    chunkCount: Number(kb.chunkCount || 0),
    createdAt: kb.createdAt || Date.now(),
    updatedAt: kb.updatedAt || Date.now(),
  };
}

export function normalizeKnowledgeBases(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeKnowledgeBase);
}

export function knowledgeBaseFromBody(body = {}, isUpdate = false) {
  const fields = {
    name: String(body.name || "").trim(),
    description: String(body.description || "").trim(),
    status: body.status || "active",
  };
  if (isUpdate) fields.updatedAt = Date.now();
  return fields;
}

/**
 * 文档分块:把长文本切成带重叠的块。
 * 按段落优先切(保留语义),段落过长再按字符切。
 * @param {string} text 原始文档文本
 * @returns {Array<{idx:number, content:string}>}
 */
export function chunkText(text) {
  const clean = String(text || "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  // 先按段落(空行分隔)切
  const paragraphs = clean.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buffer = "";
  let chunkIdx = 0;

  const flush = () => {
    if (buffer.trim()) {
      chunks.push({ idx: chunkIdx++, content: buffer.trim() });
      buffer = "";
    }
  };

  for (const para of paragraphs) {
    // 单段超长 → 按字符硬切
    if (para.length > CHUNK_SIZE * 2) {
      flush();
      for (let i = 0; i < para.length; i += CHUNK_SIZE - CHUNK_OVERLAP) {
        chunks.push({ idx: chunkIdx++, content: para.slice(i, i + CHUNK_SIZE) });
        if (i + CHUNK_SIZE >= para.length) break;
      }
      continue;
    }
    // 累积到接近 CHUNK_SIZE 就 flush
    if ((buffer + "\n\n" + para).length > CHUNK_SIZE) {
      flush();
      // 保留重叠:把上一个块的尾部带上
      if (chunks.length) {
        const prev = chunks[chunks.length - 1].content;
        buffer = prev.slice(-CHUNK_OVERLAP) + "\n\n" + para;
      } else {
        buffer = para;
      }
    } else {
      buffer = buffer ? buffer + "\n\n" + para : para;
    }
  }
  flush();
  return chunks;
}

/**
 * 调 embedding 接口,把文本数组转成向量数组。
 * @param {string[]} texts
 * @param {Object} opts { apiKey, baseUrl, model }
 * @returns {Promise<number[][]>} 向量数组(每个是 1024 维的 number[])
 */
export async function embedTexts(texts, opts = {}) {
  const apiKey = opts.apiKey;
  const baseUrl = (opts.baseUrl || "https://api.siliconflow.cn").replace(/\/+$/, "");
  const model = opts.model || EMBEDDING_MODEL;
  if (!apiKey) throw new Error("Embedding API key 未配置(需设置 SILICONFLOW_API_KEY)");
  if (!texts.length) return [];

  // bge-m3 单次最多 64 条,分批
  const BATCH = 32;
  const allVecs = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    const resp = await fetch(`${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: batch }),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(`Embedding 失败: ${body?.error?.message || body?.message || `HTTP ${resp.status}`}`);
    }
    const data = body?.data;
    if (!Array.isArray(data)) throw new Error("Embedding 返回格式异常");
    // OpenAI 格式:data 按 index 排序
    const sorted = [...data].sort((a, b) => a.index - b.index);
    for (const item of sorted) {
      if (Array.isArray(item.embedding)) allVecs.push(item.embedding);
    }
  }
  return allVecs;
}

/**
 * 余弦相似度(两个等长向量)。
 */
export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * 从候选块里找 top-K 最相关的。
 * @param {number[]} queryVec 查询向量
 * @param {Array<{chunk:object, vector:number[]}>} candidates 候选(块+向量)
 * @param {number} [k=5]
 * @returns {Array<{chunk:object, score:number}>}
 */
export function retrieveTopK(queryVec, candidates, k = TOP_K) {
  return candidates
    .map((c) => ({ chunk: c.chunk, score: cosineSimilarity(queryVec, c.vector) }))
    .filter((r) => r.score > 0.1)  // 过滤掉几乎不相关的
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * 关键词检索(无 embedding 时的降级方案)。
 * 简单的 TF 匹配:query 分词后在每个块里计数。
 */
export function keywordRetrieve(query, chunks, k = TOP_K) {
  const raw = String(query || "").toLowerCase();
  // 分词:先按标点/空格切,再把长 token 按 2-3 字滑窗拆(中文无空格分词的兜底)
  const tokens = raw.split(/[\s,，。、;；!！?？:：""''()（）]+/).filter(Boolean);
  const terms = new Set();
  for (const tok of tokens) {
    if (tok.length >= 2 && tok.length <= 4) terms.add(tok);
    // 长词滑窗拆 2-gram(提升中文召回)
    if (tok.length > 2) {
      for (let i = 0; i <= tok.length - 2; i++) terms.add(tok.slice(i, i + 2));
    }
  }
  if (!terms.size) return [];
  return chunks
    .map((chunk) => {
      const text = String(chunk.content || "").toLowerCase();
      let score = 0;
      for (const term of terms) {
        const matches = text.split(term).length - 1;
        score += matches;
      }
      return { chunk, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/**
 * 把检索到的块拼成 system prompt 上下文。
 */
export function buildRagContext(results) {
  if (!results.length) return "";
  const parts = results.map((r, i) => {
    const preview = String(r.chunk.content || "").slice(0, 800);
    return `【知识片段 ${i + 1}】(相关度 ${(r.score * 100).toFixed(0)}%)\n${preview}`;
  });
  return "以下是从知识库检索到的相关资料,请基于这些资料回答用户问题。如果资料中没有答案,请如实说明。\n\n" + parts.join("\n\n---\n\n");
}

export const KB_CONSTANTS = { CHUNK_SIZE, CHUNK_OVERLAP, TOP_K, EMBEDDING_MODEL, EMBEDDING_DIM };
