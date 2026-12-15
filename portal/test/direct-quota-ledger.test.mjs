import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { GatewayQuotaError } from "../lib/gateway-quota.mjs";

const quotaModuleUrl = new URL("../lib/gateway-quota.mjs", import.meta.url);
const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");

async function directQuotaApi() {
  const module = await import(quotaModuleUrl);
  assert.equal(
    typeof module.applyGatewayQuotaOperation,
    "function",
    "gateway-quota.mjs must export applyGatewayQuotaOperation",
  );
  assert.equal(
    typeof module.getGatewayQuotaOperation,
    "function",
    "gateway-quota.mjs must export getGatewayQuotaOperation",
  );
  return module;
}

function clone(value) {
  return structuredClone(value);
}

function normalizeOperation(row = {}) {
  return {
    operation_id: String(row.operation_id ?? row.operationId ?? ""),
    kind: String(row.kind || ""),
    gateway_user_id: Number(row.gateway_user_id ?? row.gatewayUserId ?? 0),
    amount: Number(row.amount || 0),
    related_operation_id: row.related_operation_id ?? row.relatedOperationId ?? null,
    status: String(row.status || "pending"),
    created_at: Number(row.created_at ?? row.createdAt ?? 1_700_000_000_000),
    applied_at: row.applied_at ?? row.appliedAt ?? null,
    updated_at: Number(row.updated_at ?? row.updatedAt ?? 1_700_000_000_000),
  };
}

function splitSqlList(text) {
  return String(text || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function sqlValue(token, params, cursor) {
  if (token === "?") return { value: params[cursor], cursor: cursor + 1 };
  if (/^null$/i.test(token)) return { value: null, cursor };
  const quoted = token.match(/^'(.*)'$/s);
  if (quoted) return { value: quoted[1].replaceAll("''", "'"), cursor };
  const numeric = Number(token);
  if (Number.isFinite(numeric)) return { value: numeric, cursor };
  return { value: token, cursor };
}

/**
 * Transactional fake for the planned portal_quota_operations ledger.
 *
 * It deliberately models the observable MySQL contract (row locks, additive
 * user/key updates, operation status rows, rollback), while tolerating literal
 * or placeholder status/timestamp values in the implementation SQL.
 */
function fakeDirectQuotaPool({
  userQuota = 1_000,
  userUsedQuota = 0,
  users,
  tokenRemainQuotas = [900, 700],
  operations = [],
} = {}) {
  const state = {
    users: new Map(
      (users || [{ id: 9, quota: userQuota, usedQuota: userUsedQuota, active: true }])
        .map((item) => [
          Number(item.id),
          {
            id: Number(item.id),
            quota: Number(item.quota ?? userQuota),
            usedQuota: Number(item.usedQuota ?? userUsedQuota),
            active: item.active !== false,
          },
        ]),
    ),
    tokens: tokenRemainQuotas.map((remainQuota, index) => ({
      id: 71 + index,
      userId: 9,
      remainQuota: Number(remainQuota),
      deleted: false,
    })),
    operations: new Map(operations.map((row) => {
      const normalized = normalizeOperation(row);
      return [normalized.operation_id, normalized];
    })),
    began: 0,
    committed: 0,
    rolledBack: 0,
    released: 0,
    queries: [],
  };

  let transactionSnapshot = null;

  function snapshot() {
    return {
      users: clone([...state.users.entries()]),
      tokens: clone(state.tokens),
      operations: clone([...state.operations.entries()]),
    };
  }

  function restore(saved) {
    state.users = new Map(saved.users);
    state.tokens = saved.tokens;
    state.operations = new Map(saved.operations);
  }

  async function execute(sql, params = []) {
    state.queries.push({ sql, params: clone(params) });

    if (/^\s*CREATE TABLE IF NOT EXISTS portal_quota_operations/i.test(sql)) {
      return [{ affectedRows: 0 }];
    }

    const insert = sql.match(
      /INSERT\s+INTO\s+portal_quota_operations\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i,
    );
    if (insert) {
      const columns = splitSqlList(insert[1]).map((column) => column.replaceAll("`", ""));
      const values = splitSqlList(insert[2]);
      const row = {};
      let cursor = 0;
      for (let index = 0; index < columns.length; index += 1) {
        const parsed = sqlValue(values[index], params, cursor);
        row[columns[index]] = parsed.value;
        cursor = parsed.cursor;
      }
      const normalized = normalizeOperation(row);
      if (!state.operations.has(normalized.operation_id)) {
        state.operations.set(normalized.operation_id, normalized);
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 0 }];
    }

    if (/SELECT[\s\S]+FROM\s+portal_quota_operations/i.test(sql)) {
      if (/WHERE\s+operation_id\s*=\s*\?/i.test(sql)) {
        const operationId = String(params[0] || "");
        const row = state.operations.get(operationId);
        return [row ? [clone(row)] : []];
      }
      if (/WHERE\s+related_operation_id\s*=\s*\?/i.test(sql)) {
        const relatedId = String(params[0] || "");
        return [[...state.operations.values()]
          .filter((row) => String(row.related_operation_id || "") === relatedId)
          .map(clone)];
      }
      if (/status\s*=\s*\?/i.test(sql)) {
        const status = String(params[0] || "");
        return [[...state.operations.values()]
          .filter((row) => row.status === status)
          .map(clone)];
      }
      return [[...state.operations.values()].map(clone)];
    }

    if (/UPDATE\s+portal_quota_operations\s+SET/i.test(sql)) {
      const where = sql.match(/WHERE\s+operation_id\s*=\s*\?/i);
      assert.ok(where, `operation UPDATE must identify operation_id: ${sql}`);
      const parameterIndex = (sql.slice(0, where.index).match(/\?/g) || []).length;
      const operationId = String(params[parameterIndex] || "");
      const row = state.operations.get(operationId);
      if (!row) return [{ affectedRows: 0 }];

      const literalStatus = sql.match(/\bstatus\s*=\s*'([^']+)'/i);
      const parameterStatus = sql.match(/\bstatus\s*=\s*\?/i);
      if (literalStatus) row.status = literalStatus[1];
      if (parameterStatus) {
        const statusIndex = (sql.slice(0, parameterStatus.index).match(/\?/g) || []).length;
        row.status = String(params[statusIndex] || row.status);
      }
      if (/\bapplied_at\s*=/i.test(sql)) {
        const applied = sql.match(/\bapplied_at\s*=\s*\?/i);
        row.applied_at = applied
          ? Number(params[(sql.slice(0, applied.index).match(/\?/g) || []).length])
          : row.applied_at || 1_700_000_000_001;
      }
      row.updated_at = 1_700_000_000_001;
      return [{ affectedRows: 1 }];
    }

    if (/SELECT\s+quota\s*,\s*used_quota\s+FROM\s+users/i.test(sql)) {
      const user = state.users.get(Number(params[0]));
      return [user?.active ? [{ quota: user.quota, used_quota: user.usedQuota }] : []];
    }

    if (/UPDATE\s+users\s+SET\s+quota\s*=\s*quota\s*\+\s*\?/i.test(sql)) {
      const where = sql.match(/WHERE\s+id\s*=\s*\?/i);
      assert.ok(where, `user UPDATE must identify id: ${sql}`);
      const userId = Number(params[(sql.slice(0, where.index).match(/\?/g) || []).length]);
      const user = state.users.get(userId);
      if (!user) return [{ affectedRows: 0 }];
      const amount = Number(params[0]);
      if (/used_quota\s*=\s*used_quota\s*-\s*\?/i.test(sql)) {
        if (user.usedQuota < Number(params[1])) return [{ affectedRows: 0 }];
        user.usedQuota -= Number(params[1]);
      }
      user.quota += amount;
      return [{ affectedRows: 1 }];
    }

    if (/UPDATE\s+users\s+SET\s+quota\s*=\s*quota\s*-\s*\?/i.test(sql)) {
      const userId = Number(params[2]);
      const user = state.users.get(userId);
      if (!user || user.quota < Number(params[0])) return [{ affectedRows: 0 }];
      user.quota -= Number(params[0]);
      user.usedQuota += Number(params[1]);
      return [{ affectedRows: 1 }];
    }

    if (/UPDATE\s+tokens\s+SET\s+remain_quota\s*=\s*remain_quota\s*\+\s*\?/i.test(sql)) {
      const amount = Number(params[0]);
      const userId = Number(params[1]);
      let affectedRows = 0;
      for (const token of state.tokens) {
        if (token.userId === userId && !token.deleted) {
          token.remainQuota += amount;
          affectedRows += 1;
        }
      }
      return [{ affectedRows }];
    }

    throw new Error(`Unexpected SQL in direct quota ledger fake: ${sql}`);
  }

  const connection = {
    async beginTransaction() {
      assert.equal(transactionSnapshot, null, "nested fake transaction");
      transactionSnapshot = snapshot();
      state.began += 1;
    },
    async commit() {
      transactionSnapshot = null;
      state.committed += 1;
    },
    async rollback() {
      if (transactionSnapshot) restore(transactionSnapshot);
      transactionSnapshot = null;
      state.rolledBack += 1;
    },
    release() {
      state.released += 1;
    },
    execute,
  };

  return {
    state,
    async execute(sql, params) {
      return execute(sql, params);
    },
    async getConnection() {
      return connection;
    },
  };
}

function userState(pool, userId = 9) {
  return pool.state.users.get(userId);
}

test("package_credit applies the user and every key delta exactly once per operationId", async () => {
  const { applyGatewayQuotaOperation, getGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool();
  const input = {
    operationId: "order:ord_1001",
    kind: "package_credit",
    gatewayUserId: 9,
    amount: 100,
  };

  await applyGatewayQuotaOperation(pool, input);
  await applyGatewayQuotaOperation(pool, input);

  assert.deepEqual(userState(pool), {
    id: 9,
    quota: 1_100,
    usedQuota: 0,
    active: true,
  });
  assert.deepEqual(pool.state.tokens.map((token) => token.remainQuota), [1_000, 800]);
  const operation = await getGatewayQuotaOperation(pool, { operationId: input.operationId });
  assert.equal(operation.operationId, input.operationId);
  assert.equal(operation.kind, "package_credit");
  assert.equal(operation.status, "applied");
  assert.equal(operation.amount, 100);
});

test("media_debit changes only the shared user balance and is idempotent", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool({ userUsedQuota: 200 });
  const input = {
    operationId: "media:task_2001:reserve",
    kind: "media_debit",
    gatewayUserId: 9,
    amount: 100,
  };

  await applyGatewayQuotaOperation(pool, input);
  await applyGatewayQuotaOperation(pool, input);

  assert.deepEqual(userState(pool), {
    id: 9,
    quota: 900,
    usedQuota: 300,
    active: true,
  });
  assert.deepEqual(pool.state.tokens.map((token) => token.remainQuota), [900, 700]);
});

test("an applied operation retry returns the current authoritative user balance", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool();
  const input = {
    operationId: "media:task_2501:reserve",
    kind: "media_debit",
    gatewayUserId: 9,
    amount: 100,
  };

  await applyGatewayQuotaOperation(pool, input);
  // Simulate model usage committed after the direct operation but before the
  // Portal recovered from a crash and replayed the same operationId.
  userState(pool).quota -= 50;
  userState(pool).usedQuota += 50;

  const retry = await applyGatewayQuotaOperation(pool, input);

  assert.equal(retry.quota, 850);
  assert.equal(retry.usedQuota, 150);
  assert.equal(userState(pool).quota, 850);
});

test("media_refund reverses one applied media_debit once and keeps keys unchanged", async () => {
  const { applyGatewayQuotaOperation, getGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool();
  const debit = {
    operationId: "media:task_3001:reserve",
    kind: "media_debit",
    gatewayUserId: 9,
    amount: 100,
  };
  const refund = {
    operationId: "media:task_3001:refund",
    kind: "media_refund",
    gatewayUserId: 9,
    amount: 100,
    relatedOperationId: debit.operationId,
  };

  await applyGatewayQuotaOperation(pool, debit);
  await applyGatewayQuotaOperation(pool, refund);
  await applyGatewayQuotaOperation(pool, refund);

  assert.deepEqual(userState(pool), {
    id: 9,
    quota: 1_000,
    usedQuota: 0,
    active: true,
  });
  assert.deepEqual(pool.state.tokens.map((token) => token.remainQuota), [900, 700]);
  const operation = await getGatewayQuotaOperation(pool, { operationId: refund.operationId });
  assert.equal(operation.relatedOperationId, debit.operationId);
  assert.equal(operation.status, "applied");
});

test("media_refund cannot credit a missing or non-applied debit", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();

  for (const operations of [
    [],
    [{
      operationId: "media:task_4001:reserve",
      kind: "media_debit",
      gatewayUserId: 9,
      amount: 100,
      status: "pending",
    }],
  ]) {
    const pool = fakeDirectQuotaPool({
      userQuota: 900,
      userUsedQuota: 100,
      operations,
    });
    await assert.rejects(
      applyGatewayQuotaOperation(pool, {
        operationId: "media:task_4001:refund",
        kind: "media_refund",
        gatewayUserId: 9,
        amount: 100,
        relatedOperationId: "media:task_4001:reserve",
      }),
      (error) => (
        error instanceof GatewayQuotaError
        && [404, 409].includes(error.status)
      ),
    );
    assert.equal(userState(pool).quota, 900);
    assert.equal(userState(pool).usedQuota, 100);
    assert.equal(pool.state.operations.has("media:task_4001:refund"), false);
  }
});

test("media_refund must match the applied debit user and amount", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();

  for (const refundIdentity of [
    { gatewayUserId: 10, amount: 100 },
    { gatewayUserId: 9, amount: 101 },
  ]) {
    const pool = fakeDirectQuotaPool({
      users: [
        { id: 9, quota: 1_000, usedQuota: 0 },
        { id: 10, quota: 1_000, usedQuota: 0 },
      ],
    });
    const relatedOperationId = "media:task_4501:reserve";
    await applyGatewayQuotaOperation(pool, {
      operationId: relatedOperationId,
      kind: "media_debit",
      gatewayUserId: 9,
      amount: 100,
    });

    await assert.rejects(
      applyGatewayQuotaOperation(pool, {
        operationId: `media:task_4501:refund:${refundIdentity.gatewayUserId}:${refundIdentity.amount}`,
        kind: "media_refund",
        ...refundIdentity,
        relatedOperationId,
      }),
      (error) => error instanceof GatewayQuotaError && error.status === 409,
    );
    assert.equal(userState(pool, 9).quota, 900);
    assert.equal(userState(pool, 9).usedQuota, 100);
    assert.equal(userState(pool, 10).quota, 1_000);
  }
});

test("a second refund operationId cannot refund the same media debit twice", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool();
  const relatedOperationId = "media:task_5001:reserve";

  await applyGatewayQuotaOperation(pool, {
    operationId: relatedOperationId,
    kind: "media_debit",
    gatewayUserId: 9,
    amount: 100,
  });
  await applyGatewayQuotaOperation(pool, {
    operationId: "media:task_5001:refund",
    kind: "media_refund",
    gatewayUserId: 9,
    amount: 100,
    relatedOperationId,
  });

  await assert.rejects(
    applyGatewayQuotaOperation(pool, {
      operationId: "media:task_5001:refund-again",
      kind: "media_refund",
      gatewayUserId: 9,
      amount: 100,
      relatedOperationId,
    }),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );
  assert.equal(userState(pool).quota, 1_000);
  assert.equal(userState(pool).usedQuota, 0);
});

test("operationId reuse with a different kind, user, amount, or relation returns 409", async () => {
  const { applyGatewayQuotaOperation } = await directQuotaApi();

  const conflicts = [
    { kind: "media_debit", gatewayUserId: 9, amount: 100 },
    { kind: "package_credit", gatewayUserId: 10, amount: 100 },
    { kind: "package_credit", gatewayUserId: 9, amount: 101 },
  ];
  for (const conflict of conflicts) {
    const pool = fakeDirectQuotaPool({
      users: [
        { id: 9, quota: 1_000, usedQuota: 0 },
        { id: 10, quota: 1_000, usedQuota: 0 },
      ],
    });
    const original = {
      operationId: "order:identity-check",
      kind: "package_credit",
      gatewayUserId: 9,
      amount: 100,
    };
    await applyGatewayQuotaOperation(pool, original);
    await assert.rejects(
      applyGatewayQuotaOperation(pool, { ...original, ...conflict }),
      (error) => error instanceof GatewayQuotaError && error.status === 409,
    );
    assert.equal(userState(pool).quota, 1_100);
  }

  const pool = fakeDirectQuotaPool();
  const debit = {
    operationId: "media:relation-a:reserve",
    kind: "media_debit",
    gatewayUserId: 9,
    amount: 100,
  };
  await applyGatewayQuotaOperation(pool, debit);
  await applyGatewayQuotaOperation(pool, {
    operationId: "media:relation-check:refund",
    kind: "media_refund",
    gatewayUserId: 9,
    amount: 100,
    relatedOperationId: debit.operationId,
  });
  await assert.rejects(
    applyGatewayQuotaOperation(pool, {
      operationId: "media:relation-check:refund",
      kind: "media_refund",
      gatewayUserId: 9,
      amount: 100,
      relatedOperationId: "media:another-task:reserve",
    }),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );
});

test("usage_debit is a supported idempotent direct operation kind", async () => {
  const { applyGatewayQuotaOperation, getGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool();
  const input = {
    operationId: "usage:usage_6001",
    kind: "usage_debit",
    gatewayUserId: 9,
    amount: 25,
  };

  await applyGatewayQuotaOperation(pool, input);
  await applyGatewayQuotaOperation(pool, input);

  assert.equal(userState(pool).quota, 975);
  assert.equal(userState(pool).usedQuota, 25);
  const operation = await getGatewayQuotaOperation(pool, { operationId: input.operationId });
  assert.equal(operation.kind, "usage_debit");
  assert.equal(operation.status, "applied");
});

test("getGatewayQuotaOperation exposes pending and applied state for recovery", async () => {
  const { getGatewayQuotaOperation } = await directQuotaApi();
  const pool = fakeDirectQuotaPool({
    operations: [
      {
        operationId: "media:pending:reserve",
        kind: "media_debit",
        gatewayUserId: 9,
        amount: 100,
        status: "pending",
      },
      {
        operationId: "usage:applied",
        kind: "usage_debit",
        gatewayUserId: 9,
        amount: 25,
        status: "applied",
        appliedAt: 1_700_000_000_001,
      },
    ],
  });

  const pending = await getGatewayQuotaOperation(pool, {
    operationId: "media:pending:reserve",
  });
  const applied = await getGatewayQuotaOperation(pool, {
    operationId: "usage:applied",
  });

  assert.equal(pending.status, "pending");
  assert.equal(applied.status, "applied");
  assert.equal(applied.kind, "usage_debit");
});

function extractFunctionCalls(source, callee) {
  const calls = [];
  let cursor = 0;
  const needle = `${callee}(`;
  while ((cursor = source.indexOf(needle, cursor)) >= 0) {
    const prefix = source.slice(Math.max(0, cursor - 20), cursor);
    const open = cursor + callee.length;
    let depth = 0;
    let quote = "";
    let escaped = false;
    let end = open;
    for (; end < source.length; end += 1) {
      const char = source[end];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (quote) {
        if (char === "\\") escaped = true;
        else if (char === quote) quote = "";
        continue;
      }
      if (char === "'" || char === '"' || char === "`") {
        quote = char;
        continue;
      }
      if (char === "(") depth += 1;
      if (char === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (!/\bfunction\s*$/.test(prefix)) {
      calls.push(source.slice(open + 1, end));
    }
    cursor = end + 1;
  }
  return calls;
}

test("every non-zero syncGatewayQuota call supplies a durable operationId", () => {
  const calls = extractFunctionCalls(serverSource, "syncGatewayQuota")
    .filter((argumentsSource) => !/\bdelta\s*=\s*0\b/.test(argumentsSource));

  assert.ok(calls.length >= 5, "expected package, media, refund, and usage quota calls");
  for (const argumentsSource of calls) {
    assert.match(
      argumentsSource,
      /\boperationId\s*:/,
      `missing operationId in syncGatewayQuota(${argumentsSource.trim()})`,
    );
  }
});

test("server derives order, media, refund, and usage operation IDs from durable entity IDs", () => {
  function section(startMarker, endMarker) {
    const start = serverSource.indexOf(startMarker);
    assert.notEqual(start, -1, `missing server section: ${startMarker}`);
    const end = serverSource.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(end, -1, `missing server section boundary: ${endMarker}`);
    return serverSource.slice(start, end);
  }

  const fulfillOrder = section(
    "async function fulfillOrder",
    "async function epayNotify",
  );
  const reserveMedia = section(
    "async function reserveMediaCharge",
    "async function refundMediaCharge",
  );
  const refundMedia = section(
    "async function refundMediaCharge",
    "function markMediaBillingReview",
  );
  const usageRoute = section(
    'if (pathname === "/api/usage"',
    'if (pathname === "/api/settings"',
  );

  assert.match(fulfillOrder, /syncGatewayQuota\([\s\S]*?\boperationId\s*:[\s\S]*?order\.id/);
  assert.match(reserveMedia, /syncGatewayQuota\([\s\S]*?\boperationId\s*:[\s\S]*?task\.id/);
  assert.match(refundMedia, /syncGatewayQuota\([\s\S]*?\boperationId\s*:[\s\S]*?task\.id/);
  assert.match(refundMedia, /\brelatedOperationId\s*:[\s\S]*?task\.id/);
  assert.match(usageRoute, /syncGatewayQuota\([\s\S]*?\boperationId\s*:[\s\S]*?item\.id/);

  const packageCreditCalls = extractFunctionCalls(serverSource, "syncGatewayQuota")
    .filter((argumentsSource) => /\bcredits\b/.test(argumentsSource));
  assert.ok(packageCreditCalls.length >= 2, "both paid-order paths must credit by order id");
  for (const argumentsSource of packageCreditCalls) {
    assert.match(argumentsSource, /\boperationId\s*:[\s\S]*?order\.id/);
  }
});
