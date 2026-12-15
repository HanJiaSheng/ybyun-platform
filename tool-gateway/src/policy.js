export class ToolPolicyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ToolPolicyError';
    this.status = status;
  }
}

export function validateToolCall(registry, toolName, args = {}) {
  const tool = registry.get(toolName);
  if (!tool) {
    throw new ToolPolicyError(`unknown tool: ${toolName}`, 404);
  }
  const schema = tool.parameters || {};
  for (const required of schema.required || []) {
    if (!Object.hasOwn(args, required)) {
      throw new ToolPolicyError(`missing required argument: ${required}`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties?.[key];
    if (!property) {
      continue;
    }
    if (property.type && typeof value !== property.type) {
      throw new ToolPolicyError(`argument ${key} must be ${property.type}`);
    }
  }
  if (tool.requiresConfirmation) {
    throw new ToolPolicyError(`tool requires confirmation: ${toolName}`, 403);
  }
  return tool;
}

function asPolicyError(error, fallbackMessage, fallbackStatus = 502) {
  if (error instanceof ToolPolicyError) {
    return error;
  }
  const wrapped = new ToolPolicyError(
    error?.message || fallbackMessage,
    Number(error?.status || fallbackStatus),
  );
  wrapped.cause = error;
  return wrapped;
}

function fixedPerCallBilling(tool) {
  if (tool?.billing?.mode !== 'fixed' || tool?.billing?.unit !== 'call') {
    return null;
  }
  return {
    tool: tool.name,
    units: 1,
  };
}

function resolveBillingId(tool, context) {
  if (context.billingId) {
    return String(context.billingId);
  }
  if (typeof context.billingClient?.billingIdFor !== 'function') {
    throw new ToolPolicyError('billable tool requires a stable billing id', 503);
  }
  return context.billingClient.billingIdFor({
    requestId: context.billingRequestId,
    round: context.billingRound,
    toolCallId: context.toolCallId,
    tool: tool.name,
    apiKey: context.apiKey,
  });
}

function terminalBillingPayload(payload) {
  return {
    billingId: payload.billingId,
    tool: payload.tool,
    units: payload.units,
  };
}

function billingOutbox(context) {
  return context.billingOutbox || context.billingClient?.outbox;
}

async function deferTerminalAction(context, action, payload, lifecycleError) {
  const outbox = billingOutbox(context);
  if (!outbox || typeof outbox.enqueue !== 'function') {
    throw lifecycleError;
  }
  await outbox.enqueue({
    action,
    ...terminalBillingPayload(payload),
  });
}

export async function executeToolCall(registry, toolName, args, context = {}) {
  const tool = validateToolCall(registry, toolName, args);
  if (typeof tool.isAvailable === 'function' && !tool.isAvailable(context)) {
    throw new ToolPolicyError(`tool provider is not configured: ${toolName}`, 503);
  }
  const fixedBilling = fixedPerCallBilling(tool);
  let billingPayload = null;
  if (fixedBilling) {
    if (!context.apiKey) {
      throw new ToolPolicyError('billable tool requires a customer API key', 403);
    }
    if (!context.billingClient) {
      throw new ToolPolicyError('Portal tool billing client is not configured', 503);
    }
    billingPayload = {
      billingId: resolveBillingId(tool, context),
      ...fixedBilling,
      apiKey: context.apiKey,
    };
    try {
      await context.billingClient.reserve(billingPayload);
    } catch (error) {
      throw asPolicyError(error, `tool billing reserve failed: ${toolName}`);
    }
  }

  const start = performance.now();
  let result;
  try {
    result = await tool.execute(args, context);
  } catch (error) {
    if (billingPayload) {
      const terminalPayload = terminalBillingPayload(billingPayload);
      const action = error?.providerOutcome === 'rejected' ? 'refund' : 'review';
      try {
        await context.billingClient[action](terminalPayload);
      } catch (lifecycleError) {
        try {
          await deferTerminalAction(context, action, terminalPayload, lifecycleError);
        } catch (outboxError) {
          throw asPolicyError(
            outboxError,
            `tool failed and billing ${action} could not be persisted: ${toolName}`,
          );
        }
      }
    }
    throw asPolicyError(error, `tool failed: ${toolName}`, 400);
  }

  if (billingPayload) {
    const terminalPayload = terminalBillingPayload(billingPayload);
    try {
      await context.billingClient.settle(terminalPayload);
    } catch (error) {
      // The provider has already completed the paid operation. Keep the
      // reservation intact for an idempotent settlement retry; never refund it.
      try {
        await deferTerminalAction(context, 'settle', terminalPayload, error);
      } catch (outboxError) {
        throw asPolicyError(
          outboxError,
          `tool billing settlement could not be persisted: ${toolName}`,
        );
      }
    }
  }

  return {
    tool_call_id: context.toolCallId
      || `call_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 8)}`,
    tool: tool.name,
    status: 'ok',
    duration_ms: Math.round(performance.now() - start),
    result,
    risk_level: tool.riskLevel,
  };
}
