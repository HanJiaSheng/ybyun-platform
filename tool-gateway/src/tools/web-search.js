import { createProviderOutcomeError, fetchJson } from '../utils/http.js';

const EXPLICIT_REJECTION_CODES = new Set([
  'badrequest',
  'forbidden',
  'invalidauthentication',
  'invalidargument',
  'invalidparameter',
  'notfound',
  'ratelimitexceeded',
  'toomanyrequests',
  'unauthorized',
]);

function normalizedProviderCode(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function applicationFailureOutcome(body) {
  const numericCode = Number(body?.code);
  if ([400, 401, 402, 403, 404, 405, 409, 413, 415, 422, 429].includes(numericCode)) {
    return 'rejected';
  }
  return EXPLICIT_REJECTION_CODES.has(normalizedProviderCode(body?.code))
    ? 'rejected'
    : 'unknown';
}

function resultCollection(body) {
  const dataField = body?.data;
  if (Array.isArray(dataField)) {
    return dataField;
  }
  if (Array.isArray(dataField?.results)) {
    return dataField.results;
  }
  if (Array.isArray(dataField?.items)) {
    return dataField.items;
  }
  if (Array.isArray(body?.items)) {
    return body.items;
  }
  if (Array.isArray(body?.results)) {
    return body.results;
  }
  return null;
}

function normalizeItems(body, maxResults) {
  // 兼容多种响应结构:
  //   qnaigc: { success, data: { query, results: [...] } }
  //   通用: { data: [...] } / { items: [...] } / { results: [...] }
  if (body?.success === false) {
    throw createProviderOutcomeError(applicationFailureOutcome(body));
  }
  const rawItems = resultCollection(body);
  if (!rawItems) {
    throw createProviderOutcomeError('unknown');
  }
  return rawItems.slice(0, maxResults).map((item) => ({
    title: item.title || item.name || '',
    url: item.url || item.link || '',
    snippet: item.snippet || item.summary || item.content || '',
    published_at: item.published_at || item.date || null,
  }));
}

export const webSearchTool = {
  name: 'web_search',
  description: 'Search current web information through the configured provider.',
  riskLevel: 'L0',
  requiresConfirmation: false,
  billing: {
    mode: 'fixed',
    unit: 'call',
    units: 1,
  },
  isAvailable(context = {}) {
    return Boolean(context.config?.qnaigcKey);
  },
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      max_results: { type: 'number' },
    },
    required: ['query'],
  },
  async execute(args = {}, context = {}) {
    const { query, max_results: maxResults = 5 } = args;
    const { config = {}, fetchImpl } = context;
    if (!config.qnaigcKey) {
      return {
        disabled: true,
        message: 'web_search provider is not configured',
        query,
        items: [],
      };
    }
    const configuredTimeoutMs = Number(config.qnaigcTimeoutMs);
    const timeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
      ? configuredTimeoutMs
      : 15000;
    const body = await fetchJson(config.qnaigcSearchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.qnaigcKey}`,
      },
      body: JSON.stringify({ query, max_results: maxResults }),
      signal: AbortSignal.timeout(timeoutMs),
    }, fetchImpl || globalThis.fetch);
    return {
      query,
      items: normalizeItems(body, maxResults),
    };
  },
};
