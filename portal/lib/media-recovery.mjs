const RECOVERY_TASK_STATUSES = new Set([
  "reserved",
  "reserve_pending",
  "submitting",
  "provider_calling",
  "review_pending",
  "refund_pending",
  "submitted",
  "queued",
  "pending",
  "processing",
  "running",
]);

const RECOVERY_BILLING_STATUSES = new Set([
  "reserved",
  "reserve_pending",
  "review_pending",
  "refund_pending",
]);

const SUCCESS_TASK_STATUSES = new Set([
  "succeed",
  "succeeded",
  "completed",
]);

const FAILED_TASK_STATUSES = new Set([
  "failed",
  "cancelled",
  "canceled",
]);

function normalizedStatus(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizedHistoryLimit(value) {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new TypeError("historyLimit must be a non-negative safe integer");
  }
  return limit;
}

/**
 * A media task can be removed only when both the provider task and its billing
 * lifecycle are known to be terminal. Unknown/new statuses are retained so a
 * future release can still reconcile them without silently losing a charge.
 */
export function isTerminalMediaTask(task) {
  if (!task || typeof task !== "object") return false;
  const taskStatus = normalizedStatus(task.status);
  const billingStatus = normalizedStatus(task.billing?.status);

  if (RECOVERY_TASK_STATUSES.has(taskStatus) || RECOVERY_BILLING_STATUSES.has(billingStatus)) {
    return false;
  }
  const succeeded = SUCCESS_TASK_STATUSES.has(taskStatus);
  const failed = FAILED_TASK_STATUSES.has(taskStatus);
  if (!succeeded && !failed) return false;
  if (!billingStatus) return true;
  // Inconsistent terminal pairs (for example failed + settled) remain visible
  // for reconciliation instead of being discarded as ordinary history.
  return succeeded ? billingStatus === "settled" : billingStatus === "refunded";
}

/**
 * Keep every task that may still need debit, settlement, refund, provider
 * reconciliation, or manual review. Only the newest known-terminal history is
 * capped, while the input ordering is preserved.
 */
export function trimMediaTasks(tasks, { historyLimit = 1_000 } = {}) {
  const rows = Array.isArray(tasks) ? tasks : [];
  const limit = normalizedHistoryLimit(historyLimit);
  let retainedTerminal = 0;

  return rows.filter((task) => {
    // The task is also the durable idempotency tombstone. Removing it would let
    // a retried request call the provider again even though its quota operation
    // is already applied, so request-id records are retained independently of
    // the display-history cap.
    if (task?.clientRequestId && task?.requestFingerprint) return true;
    if (!isTerminalMediaTask(task)) return true;
    if (retainedTerminal >= limit) return false;
    retainedTerminal += 1;
    return true;
  });
}
