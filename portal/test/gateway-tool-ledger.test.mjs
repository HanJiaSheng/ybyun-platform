import test from "node:test";
import assert from "node:assert/strict";

import {
  GatewayQuotaError,
  applyGatewayToolBilling,
  finalizeGatewayToolBillingProjection,
  listGatewayToolBilling,
} from "../lib/gateway-quota.mjs";

const quote = Object.freeze({
  provider: "qiniu",
  tool: "web_search",
  model: "qiniu/search",
  conversationModel: "qwen3.7-max",
  units: 1,
  unit: "request",
  priceCnyPerUnit: 0.036,
  cnyCost: 0.036,
  usdCnyRate: 6.7892,
  quotaPerUsd: 500000,
  rate: 2652,
  cost: 2652,
});

function billingInput(action, overrides = {}) {
  return {
    action,
    billingId: "tb_same_request_001",
    gatewayUserId: 9,
    gatewayTokenId: 71,
    userId: "user_1",
    keyId: "key_1",
    userEmail: "demo@example.com",
    tool: "web_search",
    quote,
    pricingSource: "qiniu-request-log-search-2026-07-31",
    timestampMs: Date.parse("2026-07-31T10:00:00.000Z"),
    ...overrides,
  };
}

function fakeLedgerPool({
  userQuota = 10_000,
  userUsedQuota = 0,
  tokenRemainQuota = 10_000,
  tokenUsedQuota = 0,
  userExists = true,
  tokenExists = true,
  userActive = true,
  tokenActive = true,
  tokenExpired = false,
  tokenUnlimited = false,
} = {}) {
  const state = {
    userQuota,
    userUsedQuota,
    tokenRemainQuota,
    tokenUsedQuota,
    userExists,
    tokenExists,
    userActive,
    tokenActive,
    tokenExpired,
    tokenUnlimited,
    ledger: new Map(),
    ddl: [],
    listSql: [],
    commits: 0,
    rollbacks: 0,
  };

  let snapshot = null;
  const connection = {
    async beginTransaction() {
      snapshot = {
        userQuota: state.userQuota,
        userUsedQuota: state.userUsedQuota,
        tokenRemainQuota: state.tokenRemainQuota,
        tokenUsedQuota: state.tokenUsedQuota,
        ledger: new Map([...state.ledger].map(([key, value]) => [key, { ...value }])),
      };
    },
    async commit() {
      state.commits += 1;
      snapshot = null;
    },
    async rollback() {
      state.rollbacks += 1;
      if (snapshot) {
        state.userQuota = snapshot.userQuota;
        state.userUsedQuota = snapshot.userUsedQuota;
        state.tokenRemainQuota = snapshot.tokenRemainQuota;
        state.tokenUsedQuota = snapshot.tokenUsedQuota;
        state.ledger = snapshot.ledger;
      }
      snapshot = null;
    },
    release() {},
    async execute(sql, params = []) {
      if (/INSERT INTO portal_tool_charges/i.test(sql)) {
        const [
          billingId,
          operationNonce,
          portalUserId,
          portalKeyId,
          userEmail,
          gatewayUserId,
          gatewayTokenId,
          tool,
          amount,
          quoteJson,
          pricingSource,
          createdAt,
          updatedAt,
        ] = params;
        if (!state.ledger.has(billingId)) {
          state.ledger.set(billingId, {
            billing_id: billingId,
            operation_nonce: operationNonce,
            portal_user_id: portalUserId,
            portal_key_id: portalKeyId,
            user_email: userEmail,
            gateway_user_id: gatewayUserId,
            gateway_token_id: gatewayTokenId,
            tool,
            amount,
            quote_json: quoteJson,
            pricing_source: pricingSource,
            status: "reserving",
            created_at: createdAt,
            reserved_at: null,
            settled_at: null,
            refunded_at: null,
            updated_at: updatedAt,
            token_quota_debited: 0,
          });
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 0 }];
      }
      if (/SELECT .* FROM portal_tool_charges/i.test(sql)) {
        if (/ORDER BY created_at DESC/i.test(sql)) {
          state.listSql.push(sql);
          const rows = [...state.ledger.values()].filter((row) => (
            /status NOT IN/i.test(sql)
              ? !["settled", "refunded"].includes(row.status)
              : ["settled", "refunded"].includes(row.status)
          ));
          return [rows.map((row) => ({ ...row }))];
        }
        const row = state.ledger.get(params[0]);
        return [row ? [{ ...row }] : []];
      }
      if (/SELECT quota, used_quota FROM users/i.test(sql)) {
        if (!state.userExists) return [[]];
        if (/status = 1/i.test(sql) && !state.userActive) return [[]];
        return [[{ quota: state.userQuota, used_quota: state.userUsedQuota }]];
      }
      if (/SELECT id, remain_quota, (?:used_quota, )?unlimited_quota FROM tokens/i.test(sql)) {
        if (!state.tokenExists) return [[]];
        if (/status = 1/i.test(sql) && (!state.tokenActive || state.tokenExpired)) return [[]];
        return [[{
          id: 71,
          remain_quota: state.tokenRemainQuota,
          used_quota: state.tokenUsedQuota,
          unlimited_quota: state.tokenUnlimited ? 1 : 0,
        }]];
      }
      if (/UPDATE users SET quota = quota -/i.test(sql)) {
        state.userQuota -= Number(params[0]);
        state.userUsedQuota += Number(params[1]);
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE users SET quota = quota \+/i.test(sql)) {
        state.userQuota += Number(params[0]);
        state.userUsedQuota = Math.max(0, state.userUsedQuota - Number(params[1]));
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE tokens SET remain_quota = remain_quota -/i.test(sql)) {
        state.tokenRemainQuota -= Number(params[0]);
        state.tokenUsedQuota += Number(params[1]);
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE tokens SET remain_quota = remain_quota \+/i.test(sql)) {
        state.tokenRemainQuota += Number(params[0]);
        state.tokenUsedQuota = Math.max(0, state.tokenUsedQuota - Number(params[1]));
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE portal_tool_charges SET status = 'reserved'/i.test(sql)) {
        const row = state.ledger.get(params[3]);
        row.status = "reserved";
        row.reserved_at = params[0];
        row.token_quota_debited = params[1];
        row.updated_at = params[2];
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE portal_tool_charges SET status = 'settle_pending'/i.test(sql)) {
        const row = state.ledger.get(params[2]);
        row.status = "settle_pending";
        row.settled_at = params[0];
        row.updated_at = params[1];
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE portal_tool_charges SET status = 'review_pending'/i.test(sql)) {
        const row = state.ledger.get(params[1]);
        row.status = "review_pending";
        row.updated_at = params[0];
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE portal_tool_charges SET status = 'settled'/i.test(sql)) {
        const row = state.ledger.get(params[1]);
        row.status = "settled";
        row.updated_at = params[0];
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE portal_tool_charges SET status = 'refunded'/i.test(sql)) {
        const row = state.ledger.get(params[2]);
        row.status = "refunded";
        row.refunded_at = params[0];
        row.updated_at = params[1];
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };

  return {
    state,
    async execute(sql, params) {
      if (/^SELECT /i.test(String(sql).trim())) {
        return connection.execute(sql, params);
      }
      state.ddl.push(sql);
      return [{ affectedRows: 0 }];
    },
    async getConnection() {
      return connection;
    },
  };
}

test("same billing id reserves quota exactly once and returns the durable charge", async () => {
  const pool = fakeLedgerPool();

  const first = await applyGatewayToolBilling(pool, billingInput("reserve"));
  const retry = await applyGatewayToolBilling(pool, billingInput("reserve"));

  assert.equal(first.charge.status, "reserved");
  assert.equal(retry.charge.status, "reserved");
  assert.equal(first.charge.cost, 2652);
  assert.equal(first.charge.conversationModel, "qwen3.7-max");
  assert.equal(retry.charge.conversationModel, "qwen3.7-max");
  assert.equal(pool.state.userQuota, 7348);
  assert.equal(pool.state.userUsedQuota, 2652);
  assert.equal(pool.state.tokenRemainQuota, 7348);
  assert.equal(pool.state.tokenUsedQuota, 2652);
  assert.equal(pool.state.ledger.size, 1);
  assert.match(pool.state.ddl[0], /PRIMARY KEY \(billing_id\)/i);
});

test("refund is idempotent and restores only the original delta", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));
  pool.state.userQuota -= 100;
  pool.state.userUsedQuota += 100;
  pool.state.tokenRemainQuota -= 100;
  pool.state.tokenUsedQuota += 100;

  const first = await applyGatewayToolBilling(pool, billingInput("refund"));
  const retry = await applyGatewayToolBilling(pool, billingInput("refund"));

  assert.equal(first.charge.status, "refunded");
  assert.equal(retry.charge.status, "refunded");
  assert.equal(pool.state.userQuota, 9900);
  assert.equal(pool.state.userUsedQuota, 100);
  assert.equal(pool.state.tokenRemainQuota, 9900);
  assert.equal(pool.state.tokenUsedQuota, 100);
});

test("an ownerless refunded retry succeeds after the gateway user and key are deleted", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));
  await applyGatewayToolBilling(pool, {
    action: "refund",
    billingId: "tb_same_request_001",
    tool: "web_search",
  });
  pool.state.userExists = false;
  pool.state.tokenExists = false;

  const retry = await applyGatewayToolBilling(pool, {
    action: "refund",
    billingId: "tb_same_request_001",
    tool: "web_search",
  });

  assert.equal(retry.charge.status, "refunded");
  assert.equal(retry.quota, null);
  assert.equal(retry.usedQuota, null);
  assert.equal(retry.tokenRemainQuota, null);
});

test("provider success becomes non-refundable before its store projection is finalized", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));

  const ownerlessSettle = {
    action: "settle",
    billingId: "tb_same_request_001",
    tool: "web_search",
    timestampMs: Date.parse("2026-07-31T10:00:01.000Z"),
  };
  const first = await applyGatewayToolBilling(pool, ownerlessSettle);
  const retry = await applyGatewayToolBilling(pool, ownerlessSettle);

  assert.equal(first.charge.status, "settle_pending");
  assert.equal(retry.charge.status, "settle_pending");
  await assert.rejects(
    applyGatewayToolBilling(pool, {
      action: "refund",
      billingId: "tb_same_request_001",
      tool: "web_search",
    }),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );
  const finalized = await finalizeGatewayToolBillingProjection(pool, {
    billingId: "tb_same_request_001",
    timestampMs: Date.parse("2026-07-31T10:00:01.000Z"),
  });
  const finalRetry = await finalizeGatewayToolBillingProjection(pool, {
    billingId: "tb_same_request_001",
  });
  assert.equal(finalized.charge.status, "settled");
  assert.equal(finalRetry.charge.status, "settled");
  assert.equal(pool.state.userQuota, 7348);
});

test("unknown provider outcome is durable and can later be reconciled without a raw key", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));

  const reviewed = await applyGatewayToolBilling(pool, {
    action: "review",
    billingId: "tb_same_request_001",
    tool: "web_search",
  });
  const retry = await applyGatewayToolBilling(pool, {
    action: "review",
    billingId: "tb_same_request_001",
    tool: "web_search",
  });

  assert.equal(reviewed.charge.status, "review_pending");
  assert.equal(retry.charge.status, "review_pending");
  assert.equal(pool.state.userQuota, 7348);
  await assert.rejects(
    applyGatewayToolBilling(pool, billingInput("reserve")),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );

  const reconciled = await applyGatewayToolBilling(pool, {
    action: "refund",
    billingId: "tb_same_request_001",
    tool: "web_search",
  });
  assert.equal(reconciled.charge.status, "refunded");
  assert.equal(pool.state.userQuota, 10_000);
});

test("a billing id cannot be replayed for another user, key, tool, or amount", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));

  await assert.rejects(
    applyGatewayToolBilling(pool, billingInput("reserve", {
      gatewayTokenId: 72,
      keyId: "key_2",
      quote: { ...quote, cost: 1 },
    })),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );
  await assert.rejects(
    applyGatewayToolBilling(pool, billingInput("reserve", {
      quote: {
        ...quote,
        units: 2,
        rate: Math.ceil(quote.cost / 2),
      },
    })),
    (error) => error instanceof GatewayQuotaError && error.status === 409,
  );
  assert.equal(pool.state.userQuota, 7348);
  assert.equal(pool.state.ledger.size, 1);
});

test("reserve rejects disabled users and expired keys, while unlimited keys still record usage", async () => {
  for (const options of [{ userActive: false }, { tokenExpired: true }]) {
    const rejectedPool = fakeLedgerPool(options);
    await assert.rejects(
      applyGatewayToolBilling(rejectedPool, billingInput("reserve")),
      (error) => error instanceof GatewayQuotaError && error.status === 403,
    );
    assert.equal(rejectedPool.state.userQuota, 10_000);
  }

  const unlimitedPool = fakeLedgerPool({
    tokenUnlimited: true,
    tokenRemainQuota: 0,
  });
  const reserved = await applyGatewayToolBilling(unlimitedPool, billingInput("reserve"));
  assert.equal(reserved.tokenRemainQuota, -2652);
  assert.equal(unlimitedPool.state.tokenUsedQuota, 2652);
  assert.equal(reserved.charge.tokenQuotaDebited, true);
});

test("durable ledger rows can rebuild the store projection", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));
  await applyGatewayToolBilling(pool, billingInput("settle"));

  const rows = await listGatewayToolBilling(pool, { limit: 100 });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].billingId, "tb_same_request_001");
  assert.equal(rows[0].status, "settle_pending");
  assert.equal(rows[0].cost, 2652);
  assert.ok(pool.state.listSql.some((sql) => /status NOT IN \('settled', 'refunded'\)/i.test(sql)));
});

test("ledger reconciliation uses a validated literal LIMIT compatible with MySQL execute", async () => {
  const pool = fakeLedgerPool();
  await applyGatewayToolBilling(pool, billingInput("reserve"));
  await applyGatewayToolBilling(pool, billingInput("settle"));
  await finalizeGatewayToolBillingProjection(pool, {
    billingId: "tb_same_request_001",
  });

  await listGatewayToolBilling(pool, { limit: 37 });

  const terminalQuery = pool.state.listSql.find((sql) => /status IN \('settled', 'refunded'\)/i.test(sql));
  assert.ok(terminalQuery, "terminal reconciliation query should run");
  assert.doesNotMatch(terminalQuery, /LIMIT\s+\?/i);
  assert.match(terminalQuery, /LIMIT\s+37\b/i);
});
