import test from "node:test";
import assert from "node:assert/strict";

import {
  GatewayQuotaError,
  adjustGatewayUserQuotaDelta,
  adjustGatewayQuotaDelta,
  creditGatewayQuotaDelta,
} from "../lib/gateway-quota.mjs";

function fakePool({
  userQuota = 1_000,
  userUsedQuota = 0,
  tokenRemainQuota = 1_000,
  tokenUsedQuota = 0,
  tokenUnlimited = false,
  tokenActive = true,
  tokenExpired = false,
  userActive = true,
} = {}) {
  const state = {
    userQuota,
    userUsedQuota,
    tokenRemainQuota,
    tokenUsedQuota,
    tokenUnlimited,
    tokenActive,
    tokenExpired,
    userActive,
    began: 0,
    committed: 0,
    rolledBack: 0,
    released: 0,
    queries: [],
  };

  const connection = {
    async beginTransaction() {
      state.began += 1;
    },
    async commit() {
      state.committed += 1;
    },
    async rollback() {
      state.rolledBack += 1;
    },
    release() {
      state.released += 1;
    },
    async execute(sql, params) {
      state.queries.push({ sql, params });
      if (/SELECT quota, used_quota FROM users/i.test(sql)) {
        return [state.userActive ? [{ quota: state.userQuota, used_quota: state.userUsedQuota }] : []];
      }
      if (/SELECT id, remain_quota, (?:used_quota, )?unlimited_quota FROM tokens/i.test(sql)) {
        return [state.tokenActive && !state.tokenExpired
          ? [{
            id: 71,
            remain_quota: state.tokenRemainQuota,
            used_quota: state.tokenUsedQuota,
            unlimited_quota: state.tokenUnlimited ? 1 : 0,
          }]
          : []];
      }
      if (/UPDATE users SET quota = quota -/i.test(sql)) {
        state.userQuota -= Number(params[0]);
        state.userUsedQuota += Number(params[1]);
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE users SET quota = quota \+/i.test(sql)) {
        state.userQuota += Number(params[0]);
        if (/used_quota = used_quota -/i.test(sql)) {
          state.userUsedQuota -= Number(params[1]);
        }
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE tokens SET remain_quota = remain_quota \+ \? WHERE user_id/i.test(sql)) {
        state.tokenRemainQuota += Number(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE tokens SET remain_quota = remain_quota -/i.test(sql)) {
        state.tokenRemainQuota -= Number(params[0]);
        state.tokenUsedQuota += Number(params[1]);
        return [{ affectedRows: 1 }];
      }
      if (/UPDATE tokens SET remain_quota = remain_quota \+/i.test(sql)) {
        state.tokenRemainQuota += Number(params[0]);
        if (/used_quota = used_quota -/i.test(sql)) {
          state.tokenUsedQuota -= Number(params[1]);
        }
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };

  return {
    state,
    async getConnection() {
      return connection;
    },
  };
}

test("reserve deducts the locked New API user and calling token by delta", async () => {
  const pool = fakePool({ userQuota: 1_000, userUsedQuota: 200, tokenRemainQuota: 900 });

  const result = await adjustGatewayQuotaDelta(pool, {
    gatewayUserId: 9,
    gatewayTokenId: 71,
    amount: 100,
  });

  assert.deepEqual(result, {
    quota: 900,
    usedQuota: 300,
    tokenRemainQuota: 800,
  });
  assert.equal(pool.state.began, 1);
  assert.equal(pool.state.committed, 1);
  assert.equal(pool.state.rolledBack, 0);
  assert.equal(pool.state.released, 1);
  assert.ok(pool.state.queries[0].sql.includes("FOR UPDATE"));
  assert.ok(pool.state.queries[1].sql.includes("FOR UPDATE"));
  assert.match(pool.state.queries[0].sql, /status = 1 AND deleted_at IS NULL/i);
  assert.match(pool.state.queries[1].sql, /expired_time = -1 OR expired_time >= UNIX_TIMESTAMP\(\)/i);
});

test("refund adds only the reserved delta and preserves a concurrent model debit", async () => {
  const pool = fakePool({ userQuota: 825, userUsedQuota: 175, tokenRemainQuota: 825 });

  const result = await adjustGatewayQuotaDelta(pool, {
    gatewayUserId: 9,
    gatewayTokenId: 71,
    amount: 100,
    refund: true,
  });

  assert.deepEqual(result, {
    quota: 925,
    usedQuota: 75,
    tokenRemainQuota: 925,
  });
  assert.notEqual(result.quota, 1_000);
});

test("reserve rolls back when the authoritative user quota is insufficient", async () => {
  const pool = fakePool({ userQuota: 99, tokenRemainQuota: 500 });

  await assert.rejects(
    adjustGatewayQuotaDelta(pool, {
      gatewayUserId: 9,
      gatewayTokenId: 71,
      amount: 100,
    }),
    (error) => error instanceof GatewayQuotaError && error.status === 402,
  );

  assert.equal(pool.state.userQuota, 99);
  assert.equal(pool.state.tokenRemainQuota, 500);
  assert.equal(pool.state.committed, 0);
  assert.equal(pool.state.rolledBack, 1);
  assert.equal(pool.state.released, 1);
});

test("reserve rolls back when the calling New API token is inactive", async () => {
  const pool = fakePool({ tokenActive: false });

  await assert.rejects(
    adjustGatewayQuotaDelta(pool, {
      gatewayUserId: 9,
      gatewayTokenId: 71,
      amount: 100,
    }),
    (error) => error instanceof GatewayQuotaError && error.status === 403,
  );

  assert.equal(pool.state.userQuota, 1_000);
  assert.equal(pool.state.committed, 0);
  assert.equal(pool.state.rolledBack, 1);
});

test("reserve rejects a disabled New API user and an expired calling token", async () => {
  for (const options of [{ userActive: false }, { tokenExpired: true }]) {
    const pool = fakePool(options);
    await assert.rejects(
      adjustGatewayQuotaDelta(pool, {
        gatewayUserId: 9,
        gatewayTokenId: 71,
        amount: 100,
      }),
      (error) => error instanceof GatewayQuotaError && error.status === 403,
    );
    assert.equal(pool.state.userQuota, 1_000);
    assert.equal(pool.state.committed, 0);
    assert.equal(pool.state.rolledBack, 1);
  }
});

test("unlimited token still records key quota usage like New API", async () => {
  const pool = fakePool({ tokenUnlimited: true, tokenRemainQuota: 0 });

  const result = await adjustGatewayQuotaDelta(pool, {
    gatewayUserId: 9,
    gatewayTokenId: 71,
    amount: 100,
  });

  assert.deepEqual(result, {
    quota: 900,
    usedQuota: 100,
    tokenRemainQuota: -100,
  });
  assert.equal(pool.state.tokenRemainQuota, -100);
  assert.equal(pool.state.tokenUsedQuota, 100);
  assert.equal(pool.state.queries.some(({ sql }) => /UPDATE tokens SET/i.test(sql)), true);
});

test("Portal media debits only the shared user quota by transaction delta", async () => {
  const pool = fakePool({
    userQuota: 1_000,
    userUsedQuota: 200,
    tokenRemainQuota: 900,
  });

  const result = await adjustGatewayUserQuotaDelta(pool, {
    gatewayUserId: 9,
    amount: 100,
  });

  assert.deepEqual(result, { quota: 900, usedQuota: 300 });
  assert.equal(pool.state.tokenRemainQuota, 900);
  assert.equal(pool.state.queries.some(({ sql }) => /UPDATE tokens/i.test(sql)), false);
});

test("Portal package credit preserves concurrent spend and each key's remaining delta", async () => {
  const pool = fakePool({
    userQuota: 825,
    userUsedQuota: 175,
    tokenRemainQuota: 725,
  });

  const result = await creditGatewayQuotaDelta(pool, {
    gatewayUserId: 9,
    amount: 100,
  });

  assert.deepEqual(result, { quota: 925, usedQuota: 175 });
  assert.equal(pool.state.tokenRemainQuota, 825);
  assert.equal(pool.state.userUsedQuota, 175);
  assert.ok(pool.state.queries.some(({ sql }) => /remain_quota = remain_quota \+ \?/i.test(sql)));
});
