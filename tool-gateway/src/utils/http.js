const EXPLICIT_REJECTION_HTTP_STATUSES = new Set([
  400,
  401,
  402,
  403,
  404,
  405,
  409,
  413,
  415,
  422,
  429,
]);

export function createProviderOutcomeError(outcome, {
  cause,
  status,
} = {}) {
  const rejected = outcome === 'rejected';
  const error = new Error(rejected
    ? 'provider explicitly rejected the request'
    : 'provider request outcome is unknown');
  error.name = 'ProviderHttpError';
  error.providerOutcome = rejected ? 'rejected' : 'unknown';
  if (Number.isInteger(Number(status))) {
    error.status = Number(status);
  }
  if (cause) {
    error.cause = cause;
  }
  return error;
}

export async function fetchJson(url, options = {}, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(url, options);
  } catch (cause) {
    throw createProviderOutcomeError('unknown', { cause });
  }
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    throw createProviderOutcomeError('unknown', { cause });
  }
  if (!response.ok) {
    const outcome = EXPLICIT_REJECTION_HTTP_STATUSES.has(Number(response.status))
      ? 'rejected'
      : 'unknown';
    throw createProviderOutcomeError(outcome, { status: response.status });
  }
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (cause) {
    throw createProviderOutcomeError('unknown', { cause });
  }
  return body;
}

export function stripHtml(html = '', maxChars = 12000) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}
