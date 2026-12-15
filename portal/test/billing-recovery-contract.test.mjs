import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const portalRoot = new URL("../", import.meta.url);
const [serverSource, appSource, adminHtmlSource] = await Promise.all([
  readFile(new URL("server.js", portalRoot), "utf8"),
  readFile(new URL("public/app.js", portalRoot), "utf8"),
  readFile(new URL("public/admin.html", portalRoot), "utf8"),
]);

function sourceBetween(source, start, end, label) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `${label}: missing start marker ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `${label}: missing end marker ${end}`);
  return source.slice(startIndex, endIndex);
}

async function loadMediaRecoveryModule() {
  try {
    return await import("../lib/media-recovery.mjs");
  } catch (error) {
    assert.fail(`media recovery module must exist: ${error.message}`);
  }
}

test("media task trimming retains every non-terminal billing workflow and trims only terminal history", async () => {
  const { trimMediaTasks } = await loadMediaRecoveryModule();
  assert.equal(typeof trimMediaTasks, "function");

  const unresolved = [
    { id: "reserved", status: "created", billing: { status: "reserved" } },
    { id: "submitting", status: "submitting", billing: { status: "reserved" } },
    { id: "provider_calling", status: "provider_calling", billing: { status: "reserved" } },
    { id: "review_pending", status: "failed", billing: { status: "review_pending" } },
    { id: "refund_pending", status: "failed", billing: { status: "refund_pending" } },
  ];
  const terminalHistory = Array.from({ length: 6 }, (_, index) => ({
    id: `terminal_${index}`,
    status: "succeeded",
    billing: { status: "settled" },
  }));

  const trimmed = trimMediaTasks([...terminalHistory, ...unresolved], { historyLimit: 2 });
  assert.equal(Array.isArray(trimmed), true);
  for (const task of unresolved) {
    assert.ok(trimmed.some((item) => item.id === task.id), `${task.id} must never be trimmed`);
  }
  assert.equal(trimmed.filter((item) => item.id.startsWith("terminal_")).length, 2);

  const idempotencyTombstone = {
    id: "terminal_request",
    clientRequestId: "media-image_12345678",
    requestFingerprint: "fingerprint",
    status: "succeeded",
    billing: { status: "settled" },
  };
  assert.deepEqual(
    trimMediaTasks([idempotencyTombstone], { historyLimit: 0 }),
    [idempotencyTombstone],
    "durable request-id tombstones must outlive display-history trimming",
  );

  assert.doesNotMatch(serverSource, /store\.mediaTasks\s*=\s*store\.mediaTasks\.slice\(0,\s*1000\)/);
  assert.match(serverSource, /trimMediaTasks\(store\.mediaTasks/);
});

function assertDurableMediaSubmission(block, label) {
  const reservePendingIndex = block.indexOf('"reserve_pending"');
  const persistIndex = block.indexOf("store.mediaTasks.unshift(task)", reservePendingIndex);
  const persistedBeforeDebitIndex = block.indexOf("await saveStore(store)", persistIndex);
  const debitIndex = block.indexOf("await reserveMediaCharge(", persistedBeforeDebitIndex);
  const debitStatement = block.slice(debitIndex, block.indexOf(");", debitIndex) + 2);
  const providerCallingIndex = block.indexOf('task.status = "provider_calling"', debitIndex);
  const persistedBeforeProviderIndex = block.indexOf("await saveStore(store)", providerCallingIndex);
  const providerCallIndex = block.indexOf("await qiniuMediaRequest(", persistedBeforeProviderIndex);

  assert.ok(reservePendingIndex >= 0, `${label}: task starts as reserve_pending`);
  assert.ok(persistIndex > reservePendingIndex, `${label}: task is inserted before quota debit`);
  assert.ok(persistedBeforeDebitIndex > persistIndex, `${label}: reserve_pending task is durable before quota debit`);
  assert.ok(debitIndex > persistedBeforeDebitIndex, `${label}: quota debit happens after task persistence`);
  assert.match(debitStatement, /(?:operationId|mediaTaskId):\s*task\.id/);
  assert.ok(providerCallingIndex > debitIndex, `${label}: provider_calling follows the durable debit`);
  assert.ok(
    persistedBeforeProviderIndex > providerCallingIndex,
    `${label}: provider_calling is durable before the provider request`,
  );
  assert.ok(providerCallIndex > persistedBeforeProviderIndex, `${label}: provider is called only after persistence`);
  assert.match(block, /markMediaBillingReview\(task,\s*error\)/);
  assert.match(block, /providerOutcome\s*=\s*"unknown"/);
}

test("image and video submissions persist an idempotent debit and provider boundary before external work", () => {
  const imageRoute = sourceBetween(
    serverSource,
    'pathname === "/api/customer/media/images" && req.method === "POST"',
    'pathname.startsWith("/api/customer/media/images/") && req.method === "GET"',
    "image submission",
  );
  const videoRoute = sourceBetween(
    serverSource,
    'pathname === "/api/customer/media/videos" && req.method === "POST"',
    'pathname.startsWith("/api/customer/media/videos/") && req.method === "GET"',
    "video submission",
  );

  assertDurableMediaSubmission(imageRoute, "image submission");
  assertDurableMediaSubmission(videoRoute, "video submission");
});

test("periodic reconciliation and outbox processing are isolated so one failure cannot skip the other", () => {
  const timer = sourceBetween(
    serverSource,
    "const toolBillingReconcileTimer = setInterval",
    "toolBillingReconcileTimer.unref();",
    "tool billing maintenance timer",
  );

  assert.match(timer, /reconcileGatewayToolBillingMirror/);
  assert.match(timer, /processPortalToolBillingOutbox/);
  const usesSettledFanout = /Promise\.allSettled\s*\(/.test(timer);
  const independentCatches = (timer.match(/\.catch\s*\(/g) || []).length >= 2;
  const independentTryBlocks =
    /try\s*\{[\s\S]*?reconcileGatewayToolBillingMirror[\s\S]*?\}\s*catch[\s\S]*?try\s*\{[\s\S]*?processPortalToolBillingOutbox[\s\S]*?\}\s*catch/.test(timer);
  assert.ok(
    usesSettledFanout || independentCatches || independentTryBlocks,
    "reconcile and outbox must have independent failure boundaries",
  );
});

test("Portal outbox applies backoff, dead-letters exhausted work, and does not starve work after 100 poison entries", async () => {
  const {
    deferToolBillingRecovery,
    selectDueToolBillingRecoveries,
  } = await import("../lib/tool-recovery.mjs");
  assert.equal(typeof deferToolBillingRecovery, "function");
  assert.equal(typeof selectDueToolBillingRecoveries, "function");

  const startedAt = "2026-07-31T12:00:00.000Z";
  const poison = Array.from({ length: 100 }, (_, index) => ({
    id: `settle:poison_${index}`,
    action: "settle",
    billingId: `poison_${index}`,
    tool: "web_search",
    units: 1,
    attempts: 0,
    createdAt: startedAt,
    updatedAt: startedAt,
  }));
  const healthyTail = {
    id: "settle:healthy_tail",
    action: "settle",
    billingId: "healthy_tail",
    tool: "web_search",
    units: 1,
    attempts: 0,
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const store = {
    toolBillingOutbox: [...poison, healthyTail],
    toolBillingDeadLetters: [],
  };

  const firstBatch = selectDueToolBillingRecoveries(store, { now: startedAt, limit: 100 });
  assert.equal(firstBatch.length, 100);
  assert.equal(firstBatch.some((item) => item.id === healthyTail.id), false);
  for (const recovery of firstBatch) {
    deferToolBillingRecovery(store, recovery, new Error("poison"), {
      now: startedAt,
      baseDelayMs: 1_000,
      maxAttempts: 8,
    });
  }

  const beforePoisonRetry = "2026-07-31T12:00:00.500Z";
  const secondBatch = selectDueToolBillingRecoveries(store, { now: beforePoisonRetry, limit: 100 });
  assert.deepEqual(secondBatch.map((item) => item.id), [healthyTail.id]);
  assert.equal(poison[0].attempts, 1);
  assert.equal(poison[0].nextAttemptAt, "2026-07-31T12:00:01.000Z");

  const doomed = {
    id: "refund:doomed",
    action: "refund",
    billingId: "doomed",
    tool: "web_search",
    units: 1,
    attempts: 0,
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const deadLetterStore = { toolBillingOutbox: [doomed], toolBillingDeadLetters: [] };
  deferToolBillingRecovery(deadLetterStore, doomed, new Error("failure 1"), {
    now: startedAt,
    baseDelayMs: 1_000,
    maxAttempts: 3,
  });
  assert.equal(doomed.nextAttemptAt, "2026-07-31T12:00:01.000Z");
  deferToolBillingRecovery(deadLetterStore, doomed, new Error("failure 2"), {
    now: "2026-07-31T12:00:01.000Z",
    baseDelayMs: 1_000,
    maxAttempts: 3,
  });
  assert.equal(doomed.nextAttemptAt, "2026-07-31T12:00:03.000Z");
  deferToolBillingRecovery(deadLetterStore, doomed, new Error("failure 3"), {
    now: "2026-07-31T12:00:03.000Z",
    baseDelayMs: 1_000,
    maxAttempts: 3,
  });
  assert.equal(deadLetterStore.toolBillingOutbox.length, 0);
  assert.equal(deadLetterStore.toolBillingDeadLetters.length, 1);
  assert.equal(deadLetterStore.toolBillingDeadLetters[0].id, doomed.id);
  assert.equal(deadLetterStore.toolBillingDeadLetters[0].attempts, 3);
  assert.ok(deadLetterStore.toolBillingDeadLetters[0].deadLetteredAt);
});

test("admin exposes review queues and explicit settle/refund controls for tool and media charges", () => {
  assert.match(adminHtmlSource, /data-view="billing-review"/);
  assert.match(adminHtmlSource, /id="billing-review"/);
  assert.match(adminHtmlSource, /id="billingReviewList"/);

  assert.match(appSource, /async function loadBillingReviews/);
  assert.match(appSource, /\/api\/admin\/billing-reviews/);
  assert.match(appSource, /data-billing-review-kind=/);
  assert.match(appSource, /data-billing-review-action="settle"/);
  assert.match(appSource, /data-billing-review-action="refund"/);

  assert.match(
    serverSource,
    /pathname === "\/api\/admin\/billing-reviews" && req\.method === "GET"/,
  );
  assert.match(
    serverSource,
    /pathname === "\/api\/admin\/billing-reviews\/tool" && req\.method === "POST"/,
  );
  assert.match(
    serverSource,
    /pathname === "\/api\/admin\/billing-reviews\/media" && req\.method === "POST"/,
  );
  assert.match(serverSource, /\["settle",\s*"refund"\]\.includes\(action\)/);
});

test("manual usage cost is a positive safe integer and its usage id is the durable operation id", () => {
  const usageRoute = sourceBetween(
    serverSource,
    'pathname === "/api/usage" && req.method === "POST"',
    'pathname === "/api/settings" && req.method === "PATCH"',
    "manual usage route",
  );

  assert.match(usageRoute, /!Number\.isSafeInteger\(cost\)\s*\|\|\s*cost\s*<=\s*0/);
  assert.match(usageRoute, /operationId:\s*item\.id/);
  assert.ok(
    usageRoute.indexOf("id: id(\"usage\")") < usageRoute.indexOf("operationId: item.id"),
    "usage id must exist before it becomes the debit idempotency key",
  );
  const debitIndex = usageRoute.indexOf("await syncGatewayQuota(");
  const projectionRecheckIndex = usageRoute.indexOf("store.usage.find(", debitIndex);
  const insertIndex = usageRoute.indexOf("store.usage.unshift(item)", debitIndex);
  assert.ok(
    projectionRecheckIndex > debitIndex && insertIndex > projectionRecheckIndex,
    "a concurrent idempotent debit must recheck the local projection before inserting usage",
  );
});

test("nullable replay balances never overwrite the Portal balance with zero", () => {
  for (const functionName of ["applyDurableToolBilling", "applyDurableToolBillingById"]) {
    const start = serverSource.indexOf(`async function ${functionName}`);
    assert.notEqual(start, -1);
    const end = serverSource.indexOf("\nasync function ", start + 1);
    const block = serverSource.slice(start, end);
    assert.match(block, /result\.quota\s*!==\s*null/);
    assert.match(block, /result\.quota\s*!==\s*undefined/);
  }
});

test("media refunds can reconcile disabled gateway users without reactivating them", () => {
  const syncBlock = sourceBetween(
    serverSource,
    "async function syncGatewayQuota",
    "async function refreshGatewayBalances",
    "gateway quota sync",
  );
  const refundBlock = sourceBetween(
    serverSource,
    "async function refundMediaCharge",
    "function markMediaBillingReview",
    "media refund",
  );
  assert.match(syncBlock, /allowInactive\s*=\s*false/);
  assert.match(syncBlock, /resolveGatewayUserId/);
  assert.match(refundBlock, /allowInactive:\s*true/);
  const refundIntentIndex = refundBlock.indexOf('task.billing.status = "refund_pending"');
  const persistedIntentIndex = refundBlock.indexOf("await saveStore(store)", refundIntentIndex);
  const refundCallIndex = refundBlock.indexOf("await syncGatewayQuota(", persistedIntentIndex);
  assert.ok(
    refundIntentIndex >= 0
      && persistedIntentIndex > refundIntentIndex
      && refundCallIndex > persistedIntentIndex,
    "refund intent must be durable before the authoritative refund transaction",
  );
});

test("refund wins and media recovery, submission, and admin review share one lifecycle lock", () => {
  const settleBlock = sourceBetween(
    serverSource,
    "async function settleMediaBilling",
    "async function processMediaBillingRecovery",
    "media settlement",
  );
  const recoveryBlock = sourceBetween(
    serverSource,
    "async function processMediaBillingRecovery",
    "function serializeToolBilling",
    "media recovery",
  );
  const adminBlock = sourceBetween(
    serverSource,
    'pathname === "/api/admin/billing-reviews/media" && req.method === "POST"',
    'pathname === "/api/admin/support" && req.method === "GET"',
    "admin media review",
  );

  assert.doesNotMatch(settleBlock, /\["reserved",\s*"review_pending",\s*"refund_pending"\]/);
  assert.doesNotMatch(adminBlock, /action === "settle"[\s\S]*?"refund_pending"\]\.includes/);
  assert.match(recoveryBlock, /tryClaimMediaTask\(activeMediaSubmissions,\s*task\.id\)/);
  assert.match(recoveryBlock, /finally\s*\{[\s\S]*?releaseMediaTask\(activeMediaSubmissions,\s*task\.id\)/);
  assert.match(adminBlock, /tryClaimMediaTask\(activeMediaSubmissions,\s*task\.id\)/);
  assert.match(adminBlock, /finally\s*\{[\s\S]*?releaseMediaTask\(activeMediaSubmissions,\s*task\.id\)/);
  assert.match(
    adminBlock,
    /if\s*\(!refunded\)\s*\{[\s\S]*?await saveStore\(store\)[\s\S]*?return bad\(/,
  );

  for (const route of [
    sourceBetween(
      serverSource,
      'pathname === "/api/customer/media/images" && req.method === "POST"',
      'pathname.startsWith("/api/customer/media/images/") && req.method === "GET"',
      "image submission",
    ),
    sourceBetween(
      serverSource,
      'pathname === "/api/customer/media/videos" && req.method === "POST"',
      'pathname.startsWith("/api/customer/media/videos/") && req.method === "GET"',
      "video submission",
    ),
  ]) {
    const reservationCatch = route.slice(
      route.indexOf('task.status = "provider_calling"'),
      route.indexOf("let payload;"),
    );
    assert.ok(
      reservationCatch.indexOf("await refundMediaCharge(store, task)")
        < reservationCatch.indexOf("releaseMediaTask(activeMediaSubmissions, task.id)"),
      "reservation cleanup must finish refunding before releasing the lifecycle lock",
    );
  }
});

test("startup and periodic maintenance disable legacy gateway access for disabled Portal users", () => {
  assert.match(serverSource, /async function reconcileDisabledGatewayUsers/);
  const startup = sourceBetween(
    serverSource,
    "async function loadStore",
    "async function saveStore",
    "store startup",
  );
  const timer = sourceBetween(
    serverSource,
    "const toolBillingReconcileTimer = setInterval",
    "toolBillingReconcileTimer.unref();",
    "periodic maintenance",
  );
  assert.match(startup, /await reconcileDisabledGatewayUsers\(storeCache\)/);
  assert.match(timer, /await reconcileDisabledGatewayUsers\(store\)/);
});
