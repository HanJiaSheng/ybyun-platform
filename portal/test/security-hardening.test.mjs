import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createWindowRateLimiter, hashPassword, verifyPassword } from "../lib/security.mjs";

const serverSource = await readFile(new URL("../server.js", import.meta.url), "utf8");
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const nginxSource = await readFile(new URL("../nginx-admin.conf", import.meta.url), "utf8");

test("password hashing uses salted scrypt and supports transparent legacy migration", () => {
  const encoded = hashPassword("Correct-Horse-123");
  assert.match(encoded, /^scrypt\$v1\$/);
  assert.equal(verifyPassword("Correct-Horse-123", encoded).valid, true);
  assert.equal(verifyPassword("wrong", encoded).valid, false);

  const legacy = createHash("sha256").update("legacy-password").digest("hex");
  assert.deepEqual(verifyPassword("legacy-password", legacy), { valid: true, needsRehash: true });
  assert.equal(verifyPassword("wrong", legacy).valid, false);
});

test("window rate limiter rejects bursts and recovers after its window", () => {
  const limiter = createWindowRateLimiter({ limit: 2, windowMs: 1_000 });
  assert.equal(limiter.consume("client", 1_000).allowed, true);
  assert.equal(limiter.consume("client", 1_100).allowed, true);
  assert.equal(limiter.consume("client", 1_200).allowed, false);
  assert.equal(limiter.consume("client", 2_001).allowed, true);
});

test("account recovery never returns a temporary password to the browser", () => {
  assert.doesNotMatch(serverSource, /return ok\(res,\s*\{\s*ok:\s*true,\s*temporaryPassword/);
  assert.match(serverSource, /安全提醒：临时登录密码/);
});

test("server limits request bodies, confines static files and emits security headers", () => {
  assert.match(serverSource, /MAX_JSON_BODY_BYTES/);
  assert.match(serverSource, /Request body too large/);
  assert.match(serverSource, /resolvedFile\.startsWith\(`\$\{PUBLIC_DIR\}\$\{sep\}`\)/);
  assert.match(serverSource, /x-content-type-options/);
  assert.match(serverSource, /x-frame-options/);
  assert.match(nginxSource, /X-Content-Type-Options/);
  assert.match(nginxSource, /X-Frame-Options/);
});

test("gateway quota synchronization adds a purchase once without restoring spent quota", () => {
  assert.match(serverSource, /applyGatewayQuotaOperation/);
  assert.match(serverSource, /kind:\s*"package_credit"/);
  assert.match(serverSource, /operationId:\s*`order:\$\{order\.id\}:credit`/);
  assert.doesNotMatch(serverSource, /UPDATE users SET quota = \?, used_quota = \?/);
  assert.doesNotMatch(serverSource, /UPDATE tokens SET remain_quota = \? WHERE user_id/);
  assert.match(serverSource, /refreshGatewayBalances/);
});

test("web chat and agent model calls stay behind New API billing", () => {
  assert.match(serverSource, /所有网页端模型请求统一经过 New API/);
  assert.match(serverSource, /url: "http:\/\/new-api:3000\/v1\/chat\/completions"/);
  assert.doesNotMatch(serverSource, /fetch\(directUpstream\.url/);
  assert.match(serverSource, /INNER JOIN channels c ON c\.id = a\.channel_id/);
  assert.match(serverSource, /a\.enabled = 1 AND c\.status = 1/);
});

test("admin and customer tables escape user-controlled values", () => {
  for (const expression of [
    "escapeHtml(user.name)",
    "escapeHtml(user.email)",
    "escapeHtml(order.userEmail)",
    "escapeHtml(invoice.title)",
    "escapeHtml(item.message)",
    "escapeHtml(key.name)",
  ]) {
    assert.ok(appSource.includes(expression), `missing ${expression}`);
  }
  assert.match(appSource, /safeExternalUrl\(invoice\.invoiceUrl\)/);
});
