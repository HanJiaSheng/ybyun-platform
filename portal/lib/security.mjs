import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const PASSWORD_PREFIX = "scrypt$v1";
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

function safeBufferEqual(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right) || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left ?? ""));
  const rightBuffer = Buffer.from(String(right ?? ""));
  return safeBufferEqual(leftBuffer, rightBuffer);
}

export function hashPassword(password) {
  const value = String(password || "");
  const salt = randomBytes(16);
  const derived = scryptSync(value, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
  return `${PASSWORD_PREFIX}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export function verifyPassword(password, storedHash) {
  const value = String(password || "");
  const encoded = String(storedHash || "");

  if (encoded.startsWith(`${PASSWORD_PREFIX}$`)) {
    const parts = encoded.split("$");
    if (parts.length !== 4) return { valid: false, needsRehash: false };
    try {
      const salt = Buffer.from(parts[2], "base64url");
      const expected = Buffer.from(parts[3], "base64url");
      const actual = scryptSync(value, salt, expected.length, SCRYPT_OPTIONS);
      return { valid: safeBufferEqual(actual, expected), needsRehash: false };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  if (/^[a-f0-9]{64}$/i.test(encoded)) {
    const legacy = createHash("sha256").update(value).digest();
    const expected = Buffer.from(encoded, "hex");
    const valid = safeBufferEqual(legacy, expected);
    return { valid, needsRehash: valid };
  }

  return { valid: false, needsRehash: false };
}

export function createWindowRateLimiter({ limit, windowMs, maxKeys = 10_000 }) {
  const buckets = new Map();
  const max = Math.max(1, Number(limit || 1));
  const duration = Math.max(1_000, Number(windowMs || 60_000));

  return {
    consume(key, nowMs = Date.now()) {
      const normalizedKey = String(key || "unknown").slice(0, 256);
      let bucket = buckets.get(normalizedKey);
      if (!bucket || nowMs >= bucket.resetAt) {
        bucket = { count: 0, resetAt: nowMs + duration };
      }
      bucket.count += 1;
      buckets.set(normalizedKey, bucket);

      if (buckets.size > maxKeys) {
        for (const [candidate, value] of buckets) {
          if (nowMs >= value.resetAt) buckets.delete(candidate);
          if (buckets.size <= maxKeys) break;
        }
      }

      return {
        allowed: bucket.count <= max,
        remaining: Math.max(0, max - bucket.count),
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)),
      };
    },
    reset(key) {
      buckets.delete(String(key || "unknown").slice(0, 256));
    },
    size() {
      return buckets.size;
    },
  };
}

export function requestClientId(req) {
  return String(req?.socket?.remoteAddress || "unknown").slice(0, 128);
}
