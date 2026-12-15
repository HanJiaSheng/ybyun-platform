import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("removed multi-model comparison cannot be called through a leftover backend route", async () => {
  const [server, app] = await Promise.all([
    readFile(new URL("../server.js", import.meta.url), "utf8"),
    readFile(new URL("../public/app.js", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(server, /\/api\/customer\/chat\/compare/);
  assert.doesNotMatch(app, /\/api\/customer\/chat\/compare/);
});
