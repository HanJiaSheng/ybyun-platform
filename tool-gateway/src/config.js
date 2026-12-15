export function loadConfig(overrides = {}) {
  return {
    port: Number(process.env.PORT || 3010),
    modelBaseUrl: process.env.MODEL_BASE_URL || 'http://new-api:3000/v1',
    modelName: process.env.MODEL_NAME || '',
    publicModelName: process.env.PUBLIC_MODEL_NAME || '',
    modelApiKey: process.env.MODEL_API_KEY || '',
    apiKey: process.env.TOOL_GATEWAY_API_KEY || '',
    adminApiKey: process.env.TOOL_GATEWAY_ADMIN_API_KEY || '',
    upstreamAuthMode: process.env.TOOL_GATEWAY_UPSTREAM_AUTH_MODE || 'new-api-passthrough',
    allowDirectModel: process.env.TOOL_GATEWAY_ALLOW_DIRECT_MODEL === 'true',
    allowAnonymous: process.env.TOOL_GATEWAY_ALLOW_ANONYMOUS === 'true',
    bodySizeLimit: process.env.BODY_SIZE_LIMIT || '25mb',
    auditLogPath: process.env.AUDIT_LOG_PATH || '/app/data/tool-gateway-audit.jsonl',
    timezone: process.env.TZ || 'Asia/Shanghai',
    maxToolRounds: Number(process.env.MAX_TOOL_ROUNDS || 4),
    maxParallelTools: Number(process.env.MAX_PARALLEL_TOOLS || 4),
    maxToolResultChars: Number(process.env.MAX_TOOL_RESULT_CHARS || 12000),
    qnaigcKey: process.env.QNAIGC_KEY || '',
    qnaigcSearchUrl: process.env.QNAIGC_SEARCH_URL || 'https://api.qnaigc.com/v1/search/web',
    qnaigcTimeoutMs: Number(process.env.QNAIGC_TIMEOUT_MS || 15000),
    toolBillingUrl: process.env.TOOL_BILLING_URL || 'http://portal:3002/api/internal/tool-billing',
    toolBillingInternalSecret: process.env.TOOL_BILLING_INTERNAL_SECRET || '',
    toolBillingTimeoutMs: Number(process.env.TOOL_BILLING_TIMEOUT_MS || 5000),
    toolBillingOutboxPath: process.env.TOOL_BILLING_OUTBOX_PATH
      || '/app/data/tool-billing-outbox.json',
    toolBillingOutboxRetryMs: Number(process.env.TOOL_BILLING_OUTBOX_RETRY_MS || 5000),
    toolBillingOutboxBatchSize: Number(process.env.TOOL_BILLING_OUTBOX_BATCH_SIZE || 25),
    toolBillingOutboxDeadLetterPath: process.env.TOOL_BILLING_OUTBOX_DEAD_LETTER_PATH || '',
    ...overrides,
  };
}

export function assertBillingGatewayConfig(config) {
  if (!config.allowDirectModel) {
    if (config.upstreamAuthMode !== 'new-api-passthrough') {
      throw new Error('tool-gateway must use new-api-passthrough billing mode');
    }
    let upstream;
    try {
      upstream = new URL(config.modelBaseUrl);
    } catch {
      throw new Error('tool-gateway MODEL_BASE_URL is invalid');
    }
    const internalNewApi = upstream.hostname === 'new-api'
      || upstream.hostname === 'my-model-hub-new-api'
      || (['127.0.0.1', 'localhost'].includes(upstream.hostname) && upstream.port === '3001');
    if (!internalNewApi) {
      throw new Error('tool-gateway MODEL_BASE_URL must point to New API; direct model access is not billable');
    }
  }
  if (config.qnaigcKey && !config.toolBillingInternalSecret) {
    throw new Error('TOOL_BILLING_INTERNAL_SECRET is required when Qiniu web search is enabled');
  }
  if (config.qnaigcKey) {
    let billingUrl;
    try {
      billingUrl = new URL(config.toolBillingUrl);
    } catch {
      throw new Error('TOOL_BILLING_URL is invalid');
    }
    const internalPortal = ['portal', 'my-model-hub-portal'].includes(billingUrl.hostname)
      || (['127.0.0.1', 'localhost'].includes(billingUrl.hostname) && billingUrl.port === '3002');
    if (!internalPortal) {
      throw new Error('TOOL_BILLING_URL must point to the internal Portal billing endpoint');
    }
  }
}
