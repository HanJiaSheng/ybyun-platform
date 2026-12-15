export const ARTIFACT_STORE_LIMITS = Object.freeze({
  perUserLimit: 50,
  totalLimit: 1_000,
  totalContentChars: 20_000_000,
  maxContentChars: 120_000,
});

const SUPPORTED_TYPES = new Set(["docx", "xlsx", "pptx"]);

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function limits(options = {}) {
  return {
    perUserLimit: positiveInteger(options.perUserLimit, ARTIFACT_STORE_LIMITS.perUserLimit),
    totalLimit: positiveInteger(options.totalLimit, ARTIFACT_STORE_LIMITS.totalLimit),
    totalContentChars: positiveInteger(options.totalContentChars, ARTIFACT_STORE_LIMITS.totalContentChars),
    maxContentChars: positiveInteger(options.maxContentChars, ARTIFACT_STORE_LIMITS.maxContentChars),
  };
}

function normalizeArtifact(value, maxContentChars) {
  if (!value || typeof value !== "object") return null;
  const id = String(value.id || "").trim().slice(0, 128);
  const userId = String(value.userId || "").trim().slice(0, 128);
  const type = String(value.type || "").trim().toLowerCase();
  const content = typeof value.content === "string" ? value.content : "";
  if (!id || !userId || !SUPPORTED_TYPES.has(type) || !content || content.length > maxContentChars) return null;
  return {
    ...value,
    id,
    userId,
    type,
    title: String(value.title || "AI生成内容").trim().slice(0, 80) || "AI生成内容",
    content,
    createdAt: String(value.createdAt || ""),
  };
}

function artifactStoreError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeUserArtifacts(value, options = {}) {
  const config = limits(options);
  const input = Array.isArray(value) ? value : [];
  const newestFirst = [];
  const perUser = new Map();
  let contentChars = 0;

  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = normalizeArtifact(input[index], config.maxContentChars);
    if (!item) continue;
    const userCount = perUser.get(item.userId) || 0;
    if (userCount >= config.perUserLimit) continue;
    if (newestFirst.length >= config.totalLimit) continue;
    if (contentChars + item.content.length > config.totalContentChars) continue;
    newestFirst.push(item);
    perUser.set(item.userId, userCount + 1);
    contentChars += item.content.length;
  }

  return newestFirst.reverse();
}

export function appendUserArtifact(value, artifact, options = {}) {
  const config = limits(options);
  const existing = normalizeUserArtifacts(value, config);
  const next = normalizeArtifact(artifact, config.maxContentChars);
  if (!next) throw artifactStoreError("Artifact storage received an invalid record", 400);

  const own = existing.filter((item) => item.userId === next.userId);
  const removeId = own.length >= config.perUserLimit ? own[0]?.id : null;
  const retained = removeId
    ? existing.filter((item) => !(item.userId === next.userId && item.id === removeId))
    : existing;
  const contentChars = retained.reduce((sum, item) => sum + item.content.length, 0) + next.content.length;
  if (retained.length + 1 > config.totalLimit || contentChars > config.totalContentChars) {
    throw artifactStoreError("Artifact storage capacity reached", 507);
  }
  return [...retained, next];
}
