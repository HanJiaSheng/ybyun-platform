import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

async function orderIdApi() {
  try {
    return await import("../lib/order-id.mjs");
  } catch (error) {
    assert.fail(`numeric order id module must exist: ${error.message}`);
  }
}

test("new order numbers are fixed-width numeric strings", async () => {
  const { createNumericOrderIdGenerator } = await orderIdApi();
  const nextOrderId = createNumericOrderIdGenerator({
    now: () => 1_754_198_400_123,
    nextSeed: () => 42,
  });

  const orderId = nextOrderId();

  assert.equal(orderId, "1754198400123042");
  assert.match(orderId, /^\d{16}$/);
  assert.equal(typeof orderId, "string");
});

test("order numbers stay unique within one millisecond and when the clock moves backward", async () => {
  const { createNumericOrderIdGenerator } = await orderIdApi();
  const timestamps = [1_754_198_400_123, 1_754_198_400_123, 1_754_198_400_122];
  const nextOrderId = createNumericOrderIdGenerator({
    now: () => timestamps.shift(),
    nextSeed: () => 999,
  });

  const ids = [nextOrderId(), nextOrderId(), nextOrderId()];

  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, [...ids].sort());
  assert.ok(ids.every((value) => /^\d{16}$/.test(value)));
});

test("sequence overflow advances the logical millisecond without duplication", async () => {
  const { createNumericOrderIdGenerator } = await orderIdApi();
  const nextOrderId = createNumericOrderIdGenerator({
    now: () => 1_754_198_400_123,
    nextSeed: () => 999,
  });

  assert.equal(nextOrderId(), "1754198400123999");
  assert.equal(nextOrderId(), "1754198400124000");
});

test("invalid timestamps are rejected instead of producing malformed payment order numbers", async () => {
  const { createNumericOrderIdGenerator } = await orderIdApi();
  for (const value of [-1, Number.NaN, 10_000_000_000_000]) {
    const nextOrderId = createNumericOrderIdGenerator({ now: () => value, nextSeed: () => 0 });
    assert.throws(nextOrderId, /timestamp/i);
  }
});

test("every customer order creation path uses the numeric order generator", async () => {
  const source = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(source, /from "\.\/lib\/order-id\.mjs"/);
  assert.doesNotMatch(source, /id:\s*id\("order"\)/);
  assert.equal(source.match(/id:\s*createNumericOrderId\(\)/g)?.length, 4);
});
