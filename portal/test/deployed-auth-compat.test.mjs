import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const serverTarget = process.env.PORTAL_SERVER_UNDER_TEST
  ? process.env.PORTAL_SERVER_UNDER_TEST
  : new URL("../server.js", import.meta.url);
const serverSource = await readFile(serverTarget, "utf8");

function sourceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test("deployed customer login accepts scrypt hashes and transparently migrates legacy hashes", () => {
  const loginSource = sourceBetween(
    serverSource,
    'if (pathname === "/api/customer/login"',
    'if (pathname === "/api/public-config"',
  );

  assert.match(serverSource, /import \{[^}]*hashPassword[^}]*verifyPassword[^}]*\} from "\.\/lib\/security\.mjs";/s);
  assert.match(loginSource, /verifyPassword\(String\(body\.password \|\| ""\), user\.passwordHash\)/);
  assert.match(loginSource, /if \(!user \|\| !passwordCheck\.valid\)/);
  assert.match(loginSource, /if \(passwordCheck\.needsRehash\)/);
  assert.match(loginSource, /user\.passwordHash = hashPassword\(String\(body\.password \|\| ""\)\)/);
  assert.match(loginSource, /await saveStore\(store\)/);
  assert.doesNotMatch(loginSource, /user\.passwordHash\s*!==\s*sha256/);
});
