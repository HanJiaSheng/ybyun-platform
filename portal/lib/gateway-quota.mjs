import { randomUUID } from "node:crypto";

export class GatewayQuotaError extends Error {
  constructor(message, status = 500, code = "GATEWAY_QUOTA_ERROR") {
    super(message);
    this.name = "GatewayQuotaError";
    this.status = status;
    this.code = code;
  }
}

function positiveInteger(value, name) {
  const normalized = Math.ceil(Number(value));
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new GatewayQuotaError(`${name} must be a positive integer`, 400, "INVALID_QUOTA_INPUT");
  }
  return normalized;
}

function nonNegativeNumber(value) {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? Math.max(0, normalized) : 0;
}

const TOOL_LEDGER_TABLE = "portal_tool_charges";
const TOOL_LEDGER_COLUMNS = "billing_id, operation_nonce, portal_user_id, portal_key_id, user_email, gateway_user_id, gateway_token_id, tool, amount, quote_json, pricing_source, token_quota_debited, status, created_at, reserved_at, settled_at, refunded_at, updated_at";
const ledgerSchemaReady = new WeakMap();
const QUOTA_OPERATION_TABLE = "portal_quota_operations";
const QUOTA_OPERATION_COLUMNS = "operation_id, kind, gateway_user_id, amount, related_operation_id, status, created_at, applied_at, updated_at";
const quotaOperationSchemaReady = new WeakMap();
const TOOL_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS portal_tool_charges (
  billing_id VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  operation_nonce VARCHAR(64) NOT NULL,
  portal_user_id VARCHAR(128) NOT NULL,
  portal_key_id VARCHAR(128) NOT NULL,
  user_email VARCHAR(320) NOT NULL DEFAULT '',
  gateway_user_id BIGINT NOT NULL,
  gateway_token_id BIGINT NOT NULL,
  tool VARCHAR(64) NOT NULL,
  amount BIGINT NOT NULL,
  quote_json JSON NOT NULL,
  pricing_source VARCHAR(160) NOT NULL DEFAULT '',
  token_quota_debited TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL,
  created_at BIGINT NOT NULL,
  reserved_at BIGINT NULL,
  settled_at BIGINT NULL,
  refunded_at BIGINT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (billing_id),
  KEY idx_portal_tool_user_created (portal_user_id, created_at),
  KEY idx_portal_tool_status_updated (status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
const QUOTA_OPERATION_DDL = `
CREATE TABLE IF NOT EXISTS portal_quota_operations (
  operation_id VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  gateway_user_id BIGINT NOT NULL,
  amount BIGINT NOT NULL,
  related_operation_id VARCHAR(180) CHARACTER SET ascii COLLATE ascii_bin NULL,
  status VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at BIGINT NOT NULL,
  applied_at BIGINT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (operation_id),
  UNIQUE KEY uq_portal_quota_refund_relation (related_operation_id),
  KEY idx_portal_quota_status_updated (status, updated_at),
  KEY idx_portal_quota_user_created (gateway_user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

async function ensureGatewayToolLedger(pool) {
  if (!pool || typeof pool.execute !== "function") {
    throw new GatewayQuotaError("Gateway database is unavailable", 503, "GATEWAY_DB_UNAVAILABLE");
  }
  let ready = ledgerSchemaReady.get(pool);
  if (!ready) {
    ready = pool.execute(TOOL_LEDGER_DDL).catch((error) => {
      ledgerSchemaReady.delete(pool);
      throw error;
    });
    ledgerSchemaReady.set(pool, ready);
  }
  await ready;
}

async function ensureGatewayQuotaOperationLedger(pool) {
  if (!pool || typeof pool.execute !== "function" || typeof pool.getConnection !== "function") {
    throw new GatewayQuotaError("Gateway database is unavailable", 503, "GATEWAY_DB_UNAVAILABLE");
  }
  let ready = quotaOperationSchemaReady.get(pool);
  if (!ready) {
    ready = pool.execute(QUOTA_OPERATION_DDL).catch((error) => {
      quotaOperationSchemaReady.delete(pool);
      throw error;
    });
    quotaOperationSchemaReady.set(pool, ready);
  }
  await ready;
}

function requiredText(value, name, maxLength = 180) {
  const text = String(value || "").trim();
  if (!text || text.length > maxLength) {
    throw new GatewayQuotaError(`${name} is invalid`, 400, "INVALID_TOOL_BILLING_INPUT");
  }
  return text;
}

function normalizeTimestamp(value) {
  const timestamp = Math.trunc(Number(value));
  return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : Date.now();
}

function normalizeQuote(quote = {}) {
  const cost = positiveInteger(quote.cost, "quote.cost");
  const conversationModel = String(quote.conversationModel || "").trim().slice(0, 128);
  return {
    provider: requiredText(quote.provider || "qiniu", "quote.provider", 64),
    tool: requiredText(quote.tool, "quote.tool", 64),
    model: requiredText(quote.model || `qiniu/${quote.tool}`, "quote.model", 128),
    units: positiveInteger(quote.units || 1, "quote.units"),
    unit: requiredText(quote.unit || "request", "quote.unit", 32),
    priceCnyPerUnit: nonNegativeNumber(quote.priceCnyPerUnit),
    cnyCost: nonNegativeNumber(quote.cnyCost),
    usdCnyRate: nonNegativeNumber(quote.usdCnyRate),
    quotaPerUsd: nonNegativeNumber(quote.quotaPerUsd),
    rate: positiveInteger(quote.rate || cost, "quote.rate"),
    cost,
    ...(conversationModel ? { conversationModel } : {}),
  };
}

function parseQuote(value) {
  if (value && typeof value === "object" && !Buffer.isBuffer(value)) return value;
  try {
    return JSON.parse(Buffer.isBuffer(value) ? value.toString("utf8") : String(value || "{}"));
  } catch {
    return {};
  }
}

function isoTimestamp(value) {
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp).toISOString() : null;
}

function ledgerRowToCharge(row) {
  const quote = normalizeQuote(parseQuote(row.quote_json));
  return {
    billingId: String(row.billing_id),
    userId: String(row.portal_user_id),
    keyId: String(row.portal_key_id),
    userEmail: String(row.user_email || ""),
    gatewayUserId: Number(row.gateway_user_id),
    gatewayTokenId: Number(row.gateway_token_id),
    tokenQuotaDebited: Boolean(Number(row.token_quota_debited)),
    ...quote,
    tool: String(row.tool),
    cost: Number(row.amount),
    pricingSource: String(row.pricing_source || ""),
    status: String(row.status),
    createdAt: isoTimestamp(row.created_at),
    reservedAt: isoTimestamp(row.reserved_at),
    settledAt: isoTimestamp(row.settled_at),
    refundedAt: isoTimestamp(row.refunded_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function quotaOperationRow(row) {
  if (!row) return null;
  return {
    operationId: String(row.operation_id),
    kind: String(row.kind),
    gatewayUserId: Number(row.gateway_user_id),
    amount: Number(row.amount),
    relatedOperationId: row.related_operation_id === null || row.related_operation_id === undefined
      ? null
      : String(row.related_operation_id),
    status: String(row.status),
    createdAt: isoTimestamp(row.created_at),
    appliedAt: isoTimestamp(row.applied_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

async function selectQuotaOperationRow(connection, operationId) {
  const [rows] = await connection.execute(
    `SELECT ${QUOTA_OPERATION_COLUMNS} FROM ${QUOTA_OPERATION_TABLE} WHERE operation_id = ? LIMIT 1 FOR UPDATE`,
    [operationId],
  );
  return rows[0] || null;
}

function normalizeQuotaOperationInput(input = {}) {
  const kind = requiredText(input.kind, "kind", 32);
  if (!["package_credit", "media_debit", "media_refund", "usage_debit"].includes(kind)) {
    throw new GatewayQuotaError(
      "Unsupported gateway quota operation",
      400,
      "UNSUPPORTED_QUOTA_OPERATION",
    );
  }
  const relatedOperationId = input.relatedOperationId === null
    || input.relatedOperationId === undefined
    || String(input.relatedOperationId).trim() === ""
    ? null
    : requiredText(input.relatedOperationId, "relatedOperationId");
  if (kind === "media_refund" && !relatedOperationId) {
    throw new GatewayQuotaError(
      "media_refund requires relatedOperationId",
      400,
      "QUOTA_REFUND_RELATION_REQUIRED",
    );
  }
  if (kind !== "media_refund" && relatedOperationId) {
    throw new GatewayQuotaError(
      `${kind} cannot reference another quota operation`,
      400,
      "QUOTA_OPERATION_RELATION_INVALID",
    );
  }
  return {
    operationId: requiredText(input.operationId, "operationId"),
    kind,
    gatewayUserId: positiveInteger(input.gatewayUserId, "gatewayUserId"),
    amount: positiveInteger(input.amount, "amount"),
    relatedOperationId,
    timestampMs: normalizeTimestamp(input.timestampMs),
  };
}

function assertQuotaOperationIdentity(row, input) {
  const rowRelation = row.related_operation_id === null || row.related_operation_id === undefined
    ? null
    : String(row.related_operation_id);
  if (
    String(row.kind) !== input.kind
    || Number(row.gateway_user_id) !== input.gatewayUserId
    || Number(row.amount) !== input.amount
    || rowRelation !== input.relatedOperationId
  ) {
    throw new GatewayQuotaError(
      "Quota operation id belongs to another operation",
      409,
      "QUOTA_OPERATION_ID_CONFLICT",
    );
  }
}

function assertLedgerIdentity(row, input, { requireOwner = false } = {}) {
  const storedQuote = normalizeQuote(parseQuote(row.quote_json));
  if (
    String(row.tool) !== input.tool
    || (requireOwner && String(row.portal_user_id) !== input.userId)
    || (requireOwner && String(row.portal_key_id) !== input.keyId)
    || (requireOwner && Number(row.gateway_user_id) !== input.gatewayUserId)
    || (requireOwner && Number(row.gateway_token_id) !== input.gatewayTokenId)
    || (input.quote && Number(row.amount) !== input.quote.cost)
    || (input.quote && storedQuote.units !== input.quote.units)
    || (input.quote && storedQuote.unit !== input.quote.unit)
  ) {
    throw new GatewayQuotaError(
      "Tool billing id belongs to another charge",
      409,
      "TOOL_BILLING_ID_CONFLICT",
    );
  }
}

async function selectLedgerRow(connection, billingId) {
  const [rows] = await connection.execute(
    `SELECT ${TOOL_LEDGER_COLUMNS} FROM ${TOOL_LEDGER_TABLE} WHERE billing_id = ? LIMIT 1 FOR UPDATE`,
    [billingId],
  );
  return rows[0] || null;
}

async function lockGatewayUser(connection, gatewayUserId, { requireActive = false } = {}) {
  const activeClause = requireActive ? " AND status = 1 AND deleted_at IS NULL" : "";
  const [rows] = await connection.execute(
    `SELECT quota, used_quota FROM users WHERE id = ?${activeClause} LIMIT 1 FOR UPDATE`,
    [gatewayUserId],
  );
  if (!rows.length) {
    throw new GatewayQuotaError(
      requireActive ? "New API user is inactive" : "New API user was not found",
      403,
      requireActive ? "GATEWAY_USER_INACTIVE" : "GATEWAY_USER_NOT_FOUND",
    );
  }
  return {
    quota: nonNegativeNumber(rows[0].quota),
    usedQuota: nonNegativeNumber(rows[0].used_quota),
  };
}

async function lockGatewayToken(connection, gatewayTokenId, gatewayUserId, { requireActive = false } = {}) {
  const activeClause = requireActive
    ? " AND status = 1 AND deleted_at IS NULL AND (expired_time = -1 OR expired_time >= UNIX_TIMESTAMP())"
    : "";
  const [rows] = await connection.execute(
    `SELECT id, remain_quota, used_quota, unlimited_quota FROM tokens WHERE id = ? AND user_id = ?${activeClause} LIMIT 1 FOR UPDATE`,
    [gatewayTokenId, gatewayUserId],
  );
  if (!rows.length && requireActive) {
    throw new GatewayQuotaError(
      "API key is inactive or is not linked to this user",
      403,
      "GATEWAY_TOKEN_INACTIVE",
    );
  }
  if (!rows.length) return null;
  return {
    remainQuota: Number.isFinite(Number(rows[0].remain_quota)) ? Number(rows[0].remain_quota) : 0,
    usedQuota: nonNegativeNumber(rows[0].used_quota),
    unlimited: Boolean(Number(rows[0].unlimited_quota)),
  };
}

function billingResult(row, quota = null, usedQuota = null, tokenRemainQuota = null) {
  return {
    charge: ledgerRowToCharge(row),
    quota,
    usedQuota,
    tokenRemainQuota,
  };
}

/**
 * Durable, idempotent lifecycle for Portal-owned fixed-price tools.
 * The billing id row and quota delta commit in the same MySQL transaction.
 */
export async function applyGatewayToolBilling(pool, input = {}) {
  const action = requiredText(input.action, "action", 16);
  if (!["reserve", "settle", "refund", "review"].includes(action)) {
    throw new GatewayQuotaError("Unsupported tool billing action", 400, "UNSUPPORTED_TOOL_BILLING_ACTION");
  }
  const normalized = {
    action,
    billingId: requiredText(input.billingId, "billingId"),
    tool: requiredText(input.tool, "tool", 64),
    timestampMs: normalizeTimestamp(input.timestampMs),
  };
  if (action === "reserve") {
    Object.assign(normalized, {
      gatewayUserId: positiveInteger(input.gatewayUserId, "gatewayUserId"),
      gatewayTokenId: positiveInteger(input.gatewayTokenId, "gatewayTokenId"),
      userId: requiredText(input.userId, "userId", 128),
      keyId: requiredText(input.keyId, "keyId", 128),
      userEmail: String(input.userEmail || "").trim().slice(0, 320),
      quote: normalizeQuote(input.quote),
      pricingSource: String(input.pricingSource || "").trim().slice(0, 160),
    });
  }
  if (normalized.quote && normalized.quote.tool !== normalized.tool) {
    throw new GatewayQuotaError("Tool quote does not match the requested tool", 409, "TOOL_QUOTE_MISMATCH");
  }

  await ensureGatewayToolLedger(pool);
  const connection = await pool.getConnection();
  const operationNonce = randomUUID();
  try {
    await connection.beginTransaction();

    if (action === "reserve") {
      await connection.execute(
        `INSERT INTO ${TOOL_LEDGER_TABLE} (billing_id, operation_nonce, portal_user_id, portal_key_id, user_email, gateway_user_id, gateway_token_id, tool, amount, quote_json, pricing_source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserving', ?, ?) ON DUPLICATE KEY UPDATE billing_id = billing_id`,
        [
          normalized.billingId,
          operationNonce,
          normalized.userId,
          normalized.keyId,
          normalized.userEmail,
          normalized.gatewayUserId,
          normalized.gatewayTokenId,
          normalized.tool,
          normalized.quote.cost,
          JSON.stringify(normalized.quote),
          normalized.pricingSource,
          normalized.timestampMs,
          normalized.timestampMs,
        ],
      );
    }

    const row = await selectLedgerRow(connection, normalized.billingId);
    if (!row) {
      throw new GatewayQuotaError("Tool charge reservation was not found", 404, "TOOL_CHARGE_NOT_FOUND");
    }
    assertLedgerIdentity(row, normalized, { requireOwner: action === "reserve" });
    const storedQuote = normalizeQuote(parseQuote(row.quote_json));
    const chargeCost = Number(row.amount);
    if (storedQuote.cost !== chargeCost) {
      throw new GatewayQuotaError("Stored tool quote is inconsistent", 500, "TOOL_LEDGER_CORRUPT");
    }

    if (action === "reserve") {
      if (row.status === "refunded") {
        throw new GatewayQuotaError("Tool charge has already been refunded", 409, "TOOL_CHARGE_REFUNDED");
      }
      if (row.status === "review_pending") {
        throw new GatewayQuotaError(
          "Tool charge is awaiting provider reconciliation",
          409,
          "TOOL_CHARGE_REVIEW_PENDING",
        );
      }
      if (["reserved", "settle_pending", "settled"].includes(row.status)) {
        await connection.commit();
        return billingResult(row);
      }
      if (row.status !== "reserving" || String(row.operation_nonce) !== operationNonce) {
        throw new GatewayQuotaError("Tool charge reservation is already in progress", 409, "TOOL_CHARGE_IN_PROGRESS");
      }

      const user = await lockGatewayUser(connection, normalized.gatewayUserId, { requireActive: true });
      const token = await lockGatewayToken(
        connection,
        normalized.gatewayTokenId,
        normalized.gatewayUserId,
        { requireActive: true },
      );
      if (user.quota < chargeCost) {
        throw new GatewayQuotaError("Token 余额不足，无法使用联网搜索", 402, "GATEWAY_USER_QUOTA_INSUFFICIENT");
      }
      if (!token.unlimited && token.remainQuota < chargeCost) {
        throw new GatewayQuotaError("当前 API Key 额度不足，无法使用联网搜索", 402, "GATEWAY_TOKEN_QUOTA_INSUFFICIENT");
      }
      await connection.execute(
        "UPDATE users SET quota = quota - ?, used_quota = used_quota + ? WHERE id = ?",
        [chargeCost, chargeCost, normalized.gatewayUserId],
      );
      await connection.execute(
        "UPDATE tokens SET remain_quota = remain_quota - ?, used_quota = used_quota + ?, accessed_time = UNIX_TIMESTAMP() WHERE id = ? AND user_id = ? AND status = 1 AND deleted_at IS NULL",
        [chargeCost, chargeCost, normalized.gatewayTokenId, normalized.gatewayUserId],
      );
      await connection.execute(
        `UPDATE ${TOOL_LEDGER_TABLE} SET status = 'reserved', reserved_at = ?, token_quota_debited = ?, updated_at = ? WHERE billing_id = ?`,
        [normalized.timestampMs, 1, normalized.timestampMs, normalized.billingId],
      );
      row.status = "reserved";
      row.reserved_at = normalized.timestampMs;
      row.token_quota_debited = 1;
      row.updated_at = normalized.timestampMs;
      await connection.commit();
      return billingResult(
        row,
        user.quota - chargeCost,
        user.usedQuota + chargeCost,
        token.remainQuota - chargeCost,
      );
    }

    if (action === "review") {
      if (row.status === "review_pending") {
        await connection.commit();
        return billingResult(row);
      }
      if (row.status !== "reserved") {
        throw new GatewayQuotaError(
          `Tool charge cannot be reviewed from ${row.status}`,
          409,
          "TOOL_CHARGE_STATE_CONFLICT",
        );
      }
      await connection.execute(
        `UPDATE ${TOOL_LEDGER_TABLE} SET status = 'review_pending', updated_at = ? WHERE billing_id = ?`,
        [normalized.timestampMs, normalized.billingId],
      );
      row.status = "review_pending";
      row.updated_at = normalized.timestampMs;
      await connection.commit();
      return billingResult(row);
    }

    if (action === "settle") {
      if (row.status === "refunded") {
        throw new GatewayQuotaError("Tool charge has already been refunded", 409, "TOOL_CHARGE_REFUNDED");
      }
      if (!["settle_pending", "settled"].includes(row.status)) {
        if (!["reserved", "review_pending"].includes(row.status)) {
          throw new GatewayQuotaError(`Tool charge cannot be settled from ${row.status}`, 409, "TOOL_CHARGE_STATE_CONFLICT");
        }
        await connection.execute(
          `UPDATE ${TOOL_LEDGER_TABLE} SET status = 'settle_pending', settled_at = ?, updated_at = ? WHERE billing_id = ?`,
          [normalized.timestampMs, normalized.timestampMs, normalized.billingId],
        );
        row.status = "settle_pending";
        row.settled_at = normalized.timestampMs;
        row.updated_at = normalized.timestampMs;
      }
      await connection.commit();
      return billingResult(row);
    }

    if (["settle_pending", "settled"].includes(row.status)) {
      throw new GatewayQuotaError(
        "Successful provider work cannot be refunded",
        409,
        "SETTLED_TOOL_CHARGE_NOT_REFUNDABLE",
      );
    }
    if (row.status === "refunded") {
      await connection.commit();
      // The refund delta was already committed with this ledger row. Retrying
      // its ownerless terminal action must remain successful even if the user
      // or API key was subsequently deleted.
      return billingResult(row);
    }
    if (!["reserved", "review_pending"].includes(row.status)) {
      throw new GatewayQuotaError(`Tool charge cannot be refunded from ${row.status}`, 409, "TOOL_CHARGE_STATE_CONFLICT");
    }

    const gatewayUserId = positiveInteger(row.gateway_user_id, "gatewayUserId");
    const gatewayTokenId = positiveInteger(row.gateway_token_id, "gatewayTokenId");
    const user = await lockGatewayUser(connection, gatewayUserId);
    const token = await lockGatewayToken(connection, gatewayTokenId, gatewayUserId);
    const [userRefund] = await connection.execute(
      "UPDATE users SET quota = quota + ?, used_quota = used_quota - ? WHERE id = ? AND used_quota >= ?",
      [chargeCost, chargeCost, gatewayUserId, chargeCost],
    );
    if (Number(userRefund?.affectedRows) !== 1) {
      throw new GatewayQuotaError(
        "New API user quota ledger is inconsistent",
        409,
        "GATEWAY_USER_QUOTA_DRIFT",
      );
    }
    if (token && Boolean(Number(row.token_quota_debited))) {
      const [tokenRefund] = await connection.execute(
        "UPDATE tokens SET remain_quota = remain_quota + ?, used_quota = used_quota - ?, accessed_time = UNIX_TIMESTAMP() WHERE id = ? AND user_id = ? AND used_quota >= ?",
        [chargeCost, chargeCost, gatewayTokenId, gatewayUserId, chargeCost],
      );
      if (Number(tokenRefund?.affectedRows) !== 1) {
        throw new GatewayQuotaError(
          "New API token quota ledger is inconsistent",
          409,
          "GATEWAY_TOKEN_QUOTA_DRIFT",
        );
      }
    }
    await connection.execute(
      `UPDATE ${TOOL_LEDGER_TABLE} SET status = 'refunded', refunded_at = ?, updated_at = ? WHERE billing_id = ?`,
      [normalized.timestampMs, normalized.timestampMs, normalized.billingId],
    );
    row.status = "refunded";
    row.refunded_at = normalized.timestampMs;
    row.updated_at = normalized.timestampMs;
    await connection.commit();
    return billingResult(
      row,
      user.quota + chargeCost,
      Math.max(0, user.usedQuota - chargeCost),
      token && Boolean(Number(row.token_quota_debited)) ? token.remainQuota + chargeCost : token?.remainQuota ?? null,
    );
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original billing error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

export async function finalizeGatewayToolBillingProjection(pool, {
  billingId,
  timestampMs,
} = {}) {
  const normalizedBillingId = requiredText(billingId, "billingId");
  const timestamp = normalizeTimestamp(timestampMs);
  await ensureGatewayToolLedger(pool);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const row = await selectLedgerRow(connection, normalizedBillingId);
    if (!row) {
      throw new GatewayQuotaError("Tool charge reservation was not found", 404, "TOOL_CHARGE_NOT_FOUND");
    }
    if (row.status === "settle_pending") {
      await connection.execute(
        `UPDATE ${TOOL_LEDGER_TABLE} SET status = 'settled', updated_at = ? WHERE billing_id = ?`,
        [timestamp, normalizedBillingId],
      );
      row.status = "settled";
      row.updated_at = timestamp;
    } else if (row.status !== "settled") {
      throw new GatewayQuotaError(
        `Tool charge projection cannot be finalized from ${row.status}`,
        409,
        "TOOL_CHARGE_STATE_CONFLICT",
      );
    }
    await connection.commit();
    return billingResult(row);
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original billing error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

export async function listGatewayToolBilling(pool, { limit = 10_000 } = {}) {
  const normalizedLimit = Math.min(10_000, Math.max(1, Math.trunc(Number(limit) || 10_000)));
  await ensureGatewayToolLedger(pool);
  // Non-terminal rows must never fall out of reconciliation merely because
  // more than 10,000 historical charges exist.
  const [unresolvedRows] = await pool.execute(
    `SELECT ${TOOL_LEDGER_COLUMNS} FROM ${TOOL_LEDGER_TABLE} WHERE status NOT IN ('settled', 'refunded') ORDER BY created_at DESC`,
  );
  const terminalLimit = Math.max(0, normalizedLimit - unresolvedRows.length);
  let terminalRows = [];
  if (terminalLimit > 0) {
    [terminalRows] = await pool.execute(
      `SELECT ${TOOL_LEDGER_COLUMNS} FROM ${TOOL_LEDGER_TABLE} WHERE status IN ('settled', 'refunded') ORDER BY created_at DESC LIMIT ${terminalLimit}`,
    );
  }
  return [...unresolvedRows, ...terminalRows]
    .map(ledgerRowToCharge)
    .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
}

/**
 * Reads a durable Portal-originated quota operation by its id. Pending rows are
 * intentionally visible so startup recovery can safely retry the same id.
 */
export async function getGatewayQuotaOperation(pool, { operationId } = {}) {
  const normalizedOperationId = requiredText(operationId, "operationId");
  await ensureGatewayQuotaOperationLedger(pool);
  const [rows] = await pool.execute(
    `SELECT ${QUOTA_OPERATION_COLUMNS} FROM ${QUOTA_OPERATION_TABLE} WHERE operation_id = ? LIMIT 1`,
    [normalizedOperationId],
  );
  return quotaOperationRow(rows[0] || null);
}

/**
 * Applies a Portal-originated package/media/manual-usage quota delta exactly
 * once. The idempotency row and the New API quota mutation share one MySQL
 * transaction, removing the crash window between "quota changed" and "saved".
 */
export async function applyGatewayQuotaOperation(pool, input = {}) {
  const normalized = normalizeQuotaOperationInput(input);
  await ensureGatewayQuotaOperationLedger(pool);
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    await connection.execute(
      `INSERT INTO ${QUOTA_OPERATION_TABLE} (operation_id, kind, gateway_user_id, amount, related_operation_id, status, created_at, applied_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE operation_id = operation_id`,
      [
        normalized.operationId,
        normalized.kind,
        normalized.gatewayUserId,
        normalized.amount,
        normalized.relatedOperationId,
        "pending",
        normalized.timestampMs,
        null,
        normalized.timestampMs,
      ],
    );

    const row = await selectQuotaOperationRow(connection, normalized.operationId);
    if (!row) {
      // A different refund id may have won the unique related-operation key.
      if (normalized.kind === "media_refund") {
        const [relatedRefunds] = await connection.execute(
          `SELECT ${QUOTA_OPERATION_COLUMNS} FROM ${QUOTA_OPERATION_TABLE} WHERE related_operation_id = ? AND kind = 'media_refund' FOR UPDATE`,
          [normalized.relatedOperationId],
        );
        if (relatedRefunds.length) {
          throw new GatewayQuotaError(
            "Media debit already has a refund operation",
            409,
            "QUOTA_DEBIT_ALREADY_REFUNDED",
          );
        }
      }
      throw new GatewayQuotaError(
        "Quota operation could not be reserved",
        409,
        "QUOTA_OPERATION_IN_PROGRESS",
      );
    }
    assertQuotaOperationIdentity(row, normalized);

    if (row.status === "applied") {
      // A Portal process may crash after this transaction commits but before
      // persisting its local JSON balance. Return the current authoritative
      // balance on idempotent replay so the caller can repair that projection
      // without applying the delta twice.
      const user = await lockGatewayUser(connection, Number(row.gateway_user_id));
      await connection.commit();
      return {
        operation: quotaOperationRow(row),
        quota: user.quota,
        usedQuota: user.usedQuota,
      };
    }
    if (row.status !== "pending") {
      throw new GatewayQuotaError(
        `Quota operation cannot be applied from ${row.status}`,
        409,
        "QUOTA_OPERATION_STATE_CONFLICT",
      );
    }

    let quota = null;
    let usedQuota = null;

    if (normalized.kind === "package_credit") {
      const user = await lockGatewayUser(connection, normalized.gatewayUserId, { requireActive: true });
      const [userCredit] = await connection.execute(
        "UPDATE users SET quota = quota + ? WHERE id = ?",
        [normalized.amount, normalized.gatewayUserId],
      );
      if (Number(userCredit?.affectedRows) !== 1) {
        throw new GatewayQuotaError(
          "New API user was not found",
          403,
          "GATEWAY_USER_NOT_FOUND",
        );
      }
      await connection.execute(
        "UPDATE tokens SET remain_quota = remain_quota + ? WHERE user_id = ? AND deleted_at IS NULL",
        [normalized.amount, normalized.gatewayUserId],
      );
      quota = user.quota + normalized.amount;
      usedQuota = user.usedQuota;
    } else if (normalized.kind === "media_refund") {
      const [refundRows] = await connection.execute(
        `SELECT ${QUOTA_OPERATION_COLUMNS} FROM ${QUOTA_OPERATION_TABLE} WHERE related_operation_id = ? AND kind = 'media_refund' FOR UPDATE`,
        [normalized.relatedOperationId],
      );
      if (refundRows.some((candidate) => String(candidate.operation_id) !== normalized.operationId)) {
        throw new GatewayQuotaError(
          "Media debit already has a refund operation",
          409,
          "QUOTA_DEBIT_ALREADY_REFUNDED",
        );
      }

      const debit = await selectQuotaOperationRow(connection, normalized.relatedOperationId);
      if (!debit) {
        throw new GatewayQuotaError(
          "Related media debit was not found",
          404,
          "RELATED_QUOTA_OPERATION_NOT_FOUND",
        );
      }
      if (
        String(debit.kind) !== "media_debit"
        || String(debit.status) !== "applied"
        || Number(debit.gateway_user_id) !== normalized.gatewayUserId
        || Number(debit.amount) !== normalized.amount
      ) {
        throw new GatewayQuotaError(
          "Refund does not match an applied media debit",
          409,
          "QUOTA_REFUND_RELATION_CONFLICT",
        );
      }

      const user = await lockGatewayUser(connection, normalized.gatewayUserId);
      const [userRefund] = await connection.execute(
        "UPDATE users SET quota = quota + ?, used_quota = used_quota - ? WHERE id = ? AND used_quota >= ?",
        [
          normalized.amount,
          normalized.amount,
          normalized.gatewayUserId,
          normalized.amount,
        ],
      );
      if (Number(userRefund?.affectedRows) !== 1) {
        throw new GatewayQuotaError(
          "New API user quota ledger is inconsistent",
          409,
          "GATEWAY_USER_QUOTA_DRIFT",
        );
      }
      quota = user.quota + normalized.amount;
      usedQuota = user.usedQuota - normalized.amount;
    } else {
      const user = await lockGatewayUser(connection, normalized.gatewayUserId, { requireActive: true });
      if (user.quota < normalized.amount) {
        throw new GatewayQuotaError(
          "Token quota is insufficient",
          402,
          "GATEWAY_USER_QUOTA_INSUFFICIENT",
        );
      }
      const [userDebit] = await connection.execute(
        "UPDATE users SET quota = quota - ?, used_quota = used_quota + ? WHERE id = ?",
        [normalized.amount, normalized.amount, normalized.gatewayUserId],
      );
      if (Number(userDebit?.affectedRows) !== 1) {
        throw new GatewayQuotaError(
          "New API user was not found",
          403,
          "GATEWAY_USER_NOT_FOUND",
        );
      }
      quota = user.quota - normalized.amount;
      usedQuota = user.usedQuota + normalized.amount;
    }

    const [applied] = await connection.execute(
      `UPDATE ${QUOTA_OPERATION_TABLE} SET status = 'applied', applied_at = ?, updated_at = ? WHERE operation_id = ? AND status = 'pending'`,
      [normalized.timestampMs, normalized.timestampMs, normalized.operationId],
    );
    if (Number(applied?.affectedRows) !== 1) {
      throw new GatewayQuotaError(
        "Quota operation state changed concurrently",
        409,
        "QUOTA_OPERATION_STATE_CONFLICT",
      );
    }
    row.status = "applied";
    row.applied_at = normalized.timestampMs;
    row.updated_at = normalized.timestampMs;

    await connection.commit();
    return {
      operation: quotaOperationRow(row),
      quota,
      usedQuota,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original quota error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Debits or refunds only the authoritative New API user balance. Portal media
 * jobs are not initiated with a New API key, so changing every token here would
 * overwrite key-specific consumption that may be happening concurrently.
 */
export async function adjustGatewayUserQuotaDelta(pool, {
  gatewayUserId,
  amount,
  refund = false,
} = {}) {
  if (!pool || typeof pool.getConnection !== "function") {
    throw new GatewayQuotaError("Gateway database transaction is unavailable", 503, "GATEWAY_DB_UNAVAILABLE");
  }

  const userId = positiveInteger(gatewayUserId, "gatewayUserId");
  const quotaAmount = positiveInteger(amount, "amount");
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const user = await lockGatewayUser(connection, userId, { requireActive: !refund });

    if (refund) {
      const [result] = await connection.execute(
        "UPDATE users SET quota = quota + ?, used_quota = used_quota - ? WHERE id = ? AND used_quota >= ?",
        [quotaAmount, quotaAmount, userId, quotaAmount],
      );
      if (Number(result?.affectedRows) !== 1) {
        throw new GatewayQuotaError(
          "New API user quota ledger is inconsistent",
          409,
          "GATEWAY_USER_QUOTA_DRIFT",
        );
      }
      await connection.commit();
      return {
        quota: user.quota + quotaAmount,
        usedQuota: user.usedQuota - quotaAmount,
      };
    }

    if (user.quota < quotaAmount) {
      throw new GatewayQuotaError(
        "Token 余额不足",
        402,
        "GATEWAY_USER_QUOTA_INSUFFICIENT",
      );
    }
    const [result] = await connection.execute(
      "UPDATE users SET quota = quota - ?, used_quota = used_quota + ? WHERE id = ?",
      [quotaAmount, quotaAmount, userId],
    );
    if (Number(result?.affectedRows) !== 1) {
      throw new GatewayQuotaError("New API user was not found", 403, "GATEWAY_USER_NOT_FOUND");
    }
    await connection.commit();
    return {
      quota: user.quota - quotaAmount,
      usedQuota: user.usedQuota + quotaAmount,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original quota error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Adds a purchased quota delta to the authoritative user and all of that
 * user's non-deleted keys. Additive SQL preserves any model/tool consumption
 * committed after the Portal read its local package state.
 */
export async function creditGatewayQuotaDelta(pool, {
  gatewayUserId,
  amount,
} = {}) {
  if (!pool || typeof pool.getConnection !== "function") {
    throw new GatewayQuotaError("Gateway database transaction is unavailable", 503, "GATEWAY_DB_UNAVAILABLE");
  }

  const userId = positiveInteger(gatewayUserId, "gatewayUserId");
  const quotaAmount = positiveInteger(amount, "amount");
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const user = await lockGatewayUser(connection, userId, { requireActive: true });
    const [userCredit] = await connection.execute(
      "UPDATE users SET quota = quota + ? WHERE id = ?",
      [quotaAmount, userId],
    );
    if (Number(userCredit?.affectedRows) !== 1) {
      throw new GatewayQuotaError("New API user was not found", 403, "GATEWAY_USER_NOT_FOUND");
    }
    await connection.execute(
      "UPDATE tokens SET remain_quota = remain_quota + ? WHERE user_id = ? AND deleted_at IS NULL",
      [quotaAmount, userId],
    );
    await connection.commit();
    return {
      quota: user.quota + quotaAmount,
      usedQuota: user.usedQuota,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original quota error.
    }
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Applies a direct Portal charge to the authoritative New API user and the
 * calling API token in one transaction. Delta updates preserve model quota
 * consumed concurrently; target-value writes can accidentally restore it.
 */
export async function adjustGatewayQuotaDelta(pool, {
  gatewayUserId,
  gatewayTokenId,
  amount,
  refund = false,
} = {}) {
  if (!pool || typeof pool.getConnection !== "function") {
    throw new GatewayQuotaError("Gateway database transaction is unavailable", 503, "GATEWAY_DB_UNAVAILABLE");
  }

  const userId = positiveInteger(gatewayUserId, "gatewayUserId");
  const tokenId = positiveInteger(gatewayTokenId, "gatewayTokenId");
  const quotaAmount = positiveInteger(amount, "amount");
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [userRows] = await connection.execute(
      "SELECT quota, used_quota FROM users WHERE id = ? AND status = 1 AND deleted_at IS NULL LIMIT 1 FOR UPDATE",
      [userId],
    );
    if (!userRows.length) {
      throw new GatewayQuotaError("New API user was not found", 403, "GATEWAY_USER_NOT_FOUND");
    }

    const [tokenRows] = await connection.execute(
      "SELECT id, remain_quota, used_quota, unlimited_quota FROM tokens WHERE id = ? AND user_id = ? AND status = 1 AND deleted_at IS NULL AND (expired_time = -1 OR expired_time >= UNIX_TIMESTAMP()) LIMIT 1 FOR UPDATE",
      [tokenId, userId],
    );
    if (!tokenRows.length) {
      throw new GatewayQuotaError("API key is inactive or is not linked to this user", 403, "GATEWAY_TOKEN_INACTIVE");
    }

    const userQuota = nonNegativeNumber(userRows[0].quota);
    const usedQuota = nonNegativeNumber(userRows[0].used_quota);
    const tokenRemainQuota = Number.isFinite(Number(tokenRows[0].remain_quota))
      ? Number(tokenRows[0].remain_quota)
      : 0;
    const tokenUnlimited = Boolean(Number(tokenRows[0].unlimited_quota));

    let nextQuota;
    let nextUsedQuota;
    let nextTokenRemainQuota = tokenRemainQuota;

    if (refund) {
      nextQuota = userQuota + quotaAmount;
      nextUsedQuota = Math.max(0, usedQuota - quotaAmount);
      const [userRefund] = await connection.execute(
        "UPDATE users SET quota = quota + ?, used_quota = used_quota - ? WHERE id = ? AND used_quota >= ?",
        [quotaAmount, quotaAmount, userId, quotaAmount],
      );
      if (Number(userRefund?.affectedRows) !== 1) {
        throw new GatewayQuotaError("New API user quota ledger is inconsistent", 409, "GATEWAY_USER_QUOTA_DRIFT");
      }
      nextTokenRemainQuota = tokenRemainQuota + quotaAmount;
      const [tokenRefund] = await connection.execute(
        "UPDATE tokens SET remain_quota = remain_quota + ?, used_quota = used_quota - ?, accessed_time = UNIX_TIMESTAMP() WHERE id = ? AND user_id = ? AND status = 1 AND deleted_at IS NULL AND used_quota >= ?",
        [quotaAmount, quotaAmount, tokenId, userId, quotaAmount],
      );
      if (Number(tokenRefund?.affectedRows) !== 1) {
        throw new GatewayQuotaError("New API token quota ledger is inconsistent", 409, "GATEWAY_TOKEN_QUOTA_DRIFT");
      }
    } else {
      if (userQuota < quotaAmount) {
        throw new GatewayQuotaError("Token 余额不足，无法使用联网搜索", 402, "GATEWAY_USER_QUOTA_INSUFFICIENT");
      }
      if (!tokenUnlimited && tokenRemainQuota < quotaAmount) {
        throw new GatewayQuotaError("当前 API Key 额度不足，无法使用联网搜索", 402, "GATEWAY_TOKEN_QUOTA_INSUFFICIENT");
      }
      nextQuota = userQuota - quotaAmount;
      nextUsedQuota = usedQuota + quotaAmount;
      await connection.execute(
        "UPDATE users SET quota = quota - ?, used_quota = used_quota + ? WHERE id = ?",
        [quotaAmount, quotaAmount, userId],
      );
      nextTokenRemainQuota = tokenRemainQuota - quotaAmount;
      await connection.execute(
        "UPDATE tokens SET remain_quota = remain_quota - ?, used_quota = used_quota + ?, accessed_time = UNIX_TIMESTAMP() WHERE id = ? AND user_id = ? AND status = 1 AND deleted_at IS NULL",
        [quotaAmount, quotaAmount, tokenId, userId],
      );
    }

    await connection.commit();
    return {
      quota: nextQuota,
      usedQuota: nextUsedQuota,
      tokenRemainQuota: nextTokenRemainQuota,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Preserve the original billing error.
    }
    throw error;
  } finally {
    connection.release();
  }
}
