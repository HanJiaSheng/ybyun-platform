import { createHmac } from 'node:crypto';

const MAX_BILLING_ATTEMPTS = 3;
const RETRY_DELAY_MS = 50;

export class ToolBillingClientError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'ToolBillingClientError';
    this.status = status;
  }
}

function requiredText(value, name) {
  const text = String(value || '').trim();
  if (!text) {
    throw new ToolBillingClientError(`${name} is required`, 503);
  }
  return text;
}

function lifecyclePayload(action, input = {}) {
  const payload = {
    action,
    billingId: requiredText(input.billingId, 'billingId'),
    tool: requiredText(input.tool, 'tool'),
    units: Number(input.units || 1),
  };
  if (action === 'reserve') {
    payload.apiKey = requiredText(input.apiKey, 'customer API key');
  }
  return payload;
}

export function createToolBillingId({
  internalSecret,
  apiKey,
  requestId,
  round,
  toolCallId,
  tool,
} = {}) {
  const secret = requiredText(internalSecret, 'TOOL_BILLING_INTERNAL_SECRET');
  const customerKey = requiredText(apiKey, 'customer API key');
  const identity = JSON.stringify([
    String(requestId || ''),
    Number(round || 0),
    String(toolCallId || ''),
    String(tool || ''),
    customerKey,
  ]);
  const digest = createHmac('sha256', secret)
    .update(identity)
    .digest('hex')
    .slice(0, 40);
  return `tb_${digest}`;
}

export function createPortalToolBillingClient(config = {}, {
  fetchImpl = globalThis.fetch,
  sleepImpl = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
} = {}) {
  const billingUrl = String(config.toolBillingUrl || '').trim();
  const internalSecret = String(config.toolBillingInternalSecret || '').trim();
  const configuredTimeoutMs = Number(config.toolBillingTimeoutMs);
  const timeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
    ? configuredTimeoutMs
    : 5000;

  async function post(action, input) {
    if (!billingUrl || !internalSecret) {
      throw new ToolBillingClientError('Portal tool billing is not configured', 503);
    }
    const payload = lifecyclePayload(action, input);
    const body = JSON.stringify(payload);
    let response;
    for (let attempt = 1; attempt <= MAX_BILLING_ATTEMPTS; attempt += 1) {
      try {
        response = await fetchImpl(billingUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${internalSecret}`,
          },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (attempt < MAX_BILLING_ATTEMPTS) {
          await sleepImpl(RETRY_DELAY_MS * attempt);
          continue;
        }
        throw new ToolBillingClientError(`tool billing ${action} request failed`, 502);
      }
      if (response.ok) {
        break;
      }
      if (response.status >= 500 && response.status < 600 && attempt < MAX_BILLING_ATTEMPTS) {
        await sleepImpl(RETRY_DELAY_MS * attempt);
        continue;
      }
      const status = response.status >= 400 && response.status < 500 ? response.status : 502;
      throw new ToolBillingClientError(
        `tool billing ${action} failed with HTTP ${response.status}`,
        status,
      );
    }
    let responseBody;
    try {
      responseBody = await response.json();
    } catch {
      throw new ToolBillingClientError(`tool billing ${action} returned invalid JSON`, 502);
    }
    const charge = responseBody?.charge;
    if (!charge || !Number.isFinite(Number(charge.cost)) || !String(charge.status || '')) {
      throw new ToolBillingClientError(`tool billing ${action} returned an invalid charge`, 502);
    }
    return {
      cost: Math.max(0, Number(charge.cost)),
      status: String(charge.status),
    };
  }

  return {
    configured: Boolean(billingUrl && internalSecret),
    billingIdFor(input = {}) {
      return createToolBillingId({
        ...input,
        internalSecret,
      });
    },
    reserve(input) {
      return post('reserve', input);
    },
    settle(input) {
      return post('settle', input);
    },
    refund(input) {
      return post('refund', input);
    },
    review(input) {
      return post('review', input);
    },
  };
}
