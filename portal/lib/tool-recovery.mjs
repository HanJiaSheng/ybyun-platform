const TERMINAL_ACTIONS = new Set(["settle", "refund", "review"]);
const RECOVERY_FIELDS = new Set([
  "id",
  "action",
  "billingId",
  "tool",
  "units",
  "attempts",
  "createdAt",
  "updatedAt",
  "nextAttemptAt",
  "lastError",
  "deadLetteredAt",
]);
const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_BASE_DELAY_MS = 5_000;
const DEFAULT_MAX_DELAY_MS = 15 * 60_000;

function requiredText(value, field) {
  const text = String(value || "").trim();
  if (!text) throw new TypeError(`${field} is required`);
  return text;
}

function normalizeUnits(value) {
  const units = Number(value ?? 1);
  if (!Number.isFinite(units) || units <= 0) {
    throw new TypeError("units must be a positive number");
  }
  return units;
}

function normalizeOutbox(store) {
  if (!store || typeof store !== "object") {
    throw new TypeError("store is required");
  }
  if (!Array.isArray(store.toolBillingOutbox)) store.toolBillingOutbox = [];
  return store.toolBillingOutbox;
}

function normalizedTimestamp(value, field = "now") {
  const timestamp = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new TypeError(`${field} must be a valid date`);
  return timestamp;
}

function normalizedPositiveInteger(value, fallback, field) {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new TypeError(`${field} must be a positive safe integer`);
  }
  return parsed;
}

function redactRecoveryError(error) {
  const details = [];
  const name = String(error?.name || "");
  const code = String(error?.code || "");
  const status = Number(error?.status);
  if (/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) && name !== "Error") details.push(name);
  if (/^[A-Z][A-Z0-9_.-]{0,63}$/.test(code)) details.push(code);
  if (Number.isInteger(status) && status >= 400 && status <= 599) details.push(`HTTP ${status}`);
  return details.length
    ? `Tool billing recovery failed (${details.join(", ")})`
    : "Tool billing recovery failed";
}

function scrubRecoveryCredentials(recovery) {
  if (!recovery || typeof recovery !== "object") return recovery;
  for (const field of Object.keys(recovery)) {
    if (!RECOVERY_FIELDS.has(field)) delete recovery[field];
  }
  if (recovery.lastError) {
    const existing = String(recovery.lastError);
    recovery.lastError = /^Tool billing recovery failed(?: \([A-Za-z0-9_, .-]{1,160}\))?$/.test(existing)
      ? existing
      : "Tool billing recovery failed";
  }
  return recovery;
}

function normalizeDeadLetters(store) {
  if (!Array.isArray(store.toolBillingDeadLetters)) store.toolBillingDeadLetters = [];
  store.toolBillingDeadLetters = store.toolBillingDeadLetters
    .filter((item) => item && typeof item === "object")
    .map(scrubRecoveryCredentials);
  return store.toolBillingDeadLetters;
}

export function sanitizeToolBillingRecoveryStore(store) {
  normalizeOutbox(store).forEach(scrubRecoveryCredentials);
  normalizeDeadLetters(store);
  return store;
}

/**
 * Only an explicit provider-side HTTP 4xx rejection proves that no billable
 * work was accepted. Transport errors and HTTP 5xx responses are ambiguous:
 * the provider may already have processed and charged the request.
 */
export function toolFailureBillingAction(error) {
  const status = Number(error?.status);
  return error?.providerOutcome === "rejected"
    && Number.isInteger(status)
    && status >= 400
    && status < 500
    ? "refund"
    : "review";
}

/**
 * Persist a credential-free terminal billing retry. The action + billing id
 * pair is the idempotency key; callers may safely enqueue the same retry more
 * than once.
 */
export function enqueueToolBillingRecovery(store, input = {}, { now = new Date().toISOString() } = {}) {
  sanitizeToolBillingRecoveryStore(store);
  const action = requiredText(input.action, "action");
  if (!TERMINAL_ACTIONS.has(action)) {
    throw new TypeError(`unsupported recovery action: ${action}`);
  }
  const billingId = requiredText(input.billingId, "billingId");
  const tool = requiredText(input.tool, "tool");
  const units = normalizeUnits(input.units);
  const timestamp = new Date(normalizedTimestamp(now)).toISOString();
  const id = `${action}:${billingId}`;
  const outbox = normalizeOutbox(store);
  const existing = outbox.find((item) => item?.id === id);
  if (existing) return scrubRecoveryCredentials(existing);

  const item = {
    id,
    action,
    billingId,
    tool,
    units,
    attempts: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  outbox.push(item);
  return item;
}

export function removeToolBillingRecovery(store, recovery) {
  const outbox = normalizeOutbox(store);
  const id = typeof recovery === "string" ? recovery : recovery?.id;
  if (!id) return false;
  const index = outbox.findIndex((item) => item?.id === id);
  if (index < 0) return false;
  outbox.splice(index, 1);
  return true;
}

/**
 * Select retries from the whole outbox before applying the batch limit. This
 * prevents the first page of backed-off failures from starving later due work.
 * Returned entries are the live objects so callers can update them atomically
 * with the store snapshot.
 */
export function selectDueToolBillingRecoveries(
  store,
  { now = new Date().toISOString(), limit = 100 } = {},
) {
  sanitizeToolBillingRecoveryStore(store);
  const nowMs = normalizedTimestamp(now);
  const batchLimit = normalizedPositiveInteger(limit, 100, "limit");
  return normalizeOutbox(store)
    .map(scrubRecoveryCredentials)
    .filter((recovery) => {
      if (!recovery || typeof recovery !== "object") return false;
      if (!recovery.nextAttemptAt) return true;
      const nextAttemptMs = Date.parse(recovery.nextAttemptAt);
      return !Number.isFinite(nextAttemptMs) || nextAttemptMs <= nowMs;
    })
    .slice(0, batchLimit);
}

/**
 * Record a failed terminal action without persisting credentials. Retries use
 * capped exponential backoff. Once the attempt budget is exhausted, the entry
 * is removed from the active outbox and copied into a durable dead-letter list
 * for operator review.
 */
export function deferToolBillingRecovery(
  store,
  recovery,
  error,
  {
    now = new Date().toISOString(),
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
  } = {},
) {
  sanitizeToolBillingRecoveryStore(store);
  const outbox = normalizeOutbox(store);
  const id = requiredText(typeof recovery === "string" ? recovery : recovery?.id, "recovery.id");
  const current = outbox.find((item) => item?.id === id);
  if (!current) throw new TypeError(`recovery is not in the outbox: ${id}`);

  scrubRecoveryCredentials(current);
  const timestampMs = normalizedTimestamp(now);
  const attemptLimit = normalizedPositiveInteger(maxAttempts, DEFAULT_MAX_ATTEMPTS, "maxAttempts");
  const initialDelay = normalizedPositiveInteger(baseDelayMs, DEFAULT_BASE_DELAY_MS, "baseDelayMs");
  const delayCap = normalizedPositiveInteger(maxDelayMs, DEFAULT_MAX_DELAY_MS, "maxDelayMs");
  current.attempts = Math.max(0, Number.isSafeInteger(Number(current.attempts))
    ? Number(current.attempts)
    : 0) + 1;
  current.lastError = redactRecoveryError(error);
  current.updatedAt = new Date(timestampMs).toISOString();

  if (current.attempts >= attemptLimit) {
    delete current.nextAttemptAt;
    const deadLetter = {
      ...current,
      deadLetteredAt: current.updatedAt,
    };
    removeToolBillingRecovery(store, current);
    normalizeDeadLetters(store).push(deadLetter);
    return { status: "dead_letter", recovery: deadLetter };
  }

  const exponentialDelay = initialDelay * (2 ** (current.attempts - 1));
  const delayMs = Math.min(delayCap, Number.isFinite(exponentialDelay) ? exponentialDelay : delayCap);
  current.nextAttemptAt = new Date(timestampMs + delayMs).toISOString();
  return { status: "deferred", recovery: current };
}
