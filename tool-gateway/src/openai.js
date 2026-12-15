export class ModelClientError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'ModelClientError';
    this.status = status;
  }
}

export async function callChatModel(config, payload, options = {}, fetchImpl = globalThis.fetch) {
  const url = `${config.modelBaseUrl.replace(/\/$/, '')}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = options.apiKey || config.modelApiKey;
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    throw new ModelClientError(
      body?.error?.message || `model backend returned HTTP ${response.status}`,
      response.status,
    );
  }
  return body;
}
