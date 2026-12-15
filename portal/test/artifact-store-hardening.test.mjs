import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

async function artifactStoreApi() {
  try {
    return await import("../lib/artifact-store.mjs");
  } catch (error) {
    assert.fail(`artifact store hardening module must exist: ${error.message}`);
  }
}

function artifact(id, userId, content = "content") {
  return { id, userId, type: "docx", title: id, content, createdAt: `2026-08-20T00:00:${id.padStart(2, "0")}Z` };
}

test("artifact retention enforces per-user quotas without one tenant evicting another", async () => {
  const { normalizeUserArtifacts } = await artifactStoreApi();
  const rows = [
    ...Array.from({ length: 5 }, (_, index) => artifact(`a${index}`, "user-a")),
    ...Array.from({ length: 3 }, (_, index) => artifact(`b${index}`, "user-b")),
  ];
  const result = normalizeUserArtifacts(rows, {
    perUserLimit: 3,
    totalLimit: 10,
    totalContentChars: 1_000,
  });
  assert.deepEqual(result.filter((item) => item.userId === "user-a").map((item) => item.id), ["a2", "a3", "a4"]);
  assert.deepEqual(result.filter((item) => item.userId === "user-b").map((item) => item.id), ["b0", "b1", "b2"]);
});

test("adding an artifact never evicts another tenant when global storage is full", async () => {
  const { appendUserArtifact } = await artifactStoreApi();
  const rows = [artifact("a", "user-a", "12345"), artifact("b", "user-b", "12345")];
  assert.throws(() => appendUserArtifact(rows, artifact("c", "user-c", "1"), {
    perUserLimit: 3,
    totalLimit: 2,
    totalContentChars: 10,
  }), /capacity|storage/i);
  assert.deepEqual(rows.map((item) => item.id), ["a", "b"]);
});

test("artifact routes are rate-limited, concurrency-locked and use bounded retention", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /artifactRateLimiter\s*=\s*createWindowRateLimiter/);
  assert.match(server, /activeArtifactJobs/);
  assert.match(server, /normalizeUserArtifacts\(store\.userArtifacts\)/);
  assert.match(server, /appendUserArtifact\(store\.userArtifacts/);

  const listStart = server.indexOf('pathname === "/api/customer/artifacts" && req.method === "GET"');
  const chatStart = server.indexOf('pathname === "/api/customer/chat" && req.method === "POST"', listStart);
  const block = server.slice(listStart, chatStart);
  assert.match(block, /artifactRateLimiter\.consume/);
  assert.match(block, /activeArtifactJobs\.has/);
  assert.match(block, /finally\s*{\s*activeArtifactJobs\.delete/);
});
