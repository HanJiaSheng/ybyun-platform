import { stripHtml } from '../utils/http.js';
import { safeFetchText } from '../utils/safe-fetch.js';

export const webFetchTool = {
  name: 'web_fetch',
  description: 'Fetch a webpage and extract readable text.',
  riskLevel: 'L0',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      max_chars: { type: 'number' },
    },
    required: ['url'],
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
    return {
      url: fetched.url,
      text: stripHtml(fetched.text, maxChars),
    };
  },
};
