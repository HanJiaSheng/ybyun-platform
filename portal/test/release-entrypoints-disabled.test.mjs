import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("legacy workstation sync and deploy scripts are not shipped in the public repository", async () => {
  const { existsSync } = await import("node:fs");
  for (const name of ["sync-to-server.ps1", "deploy-to-server.ps1"]) {
    assert.equal(existsSync(new URL(`../../${name}`, import.meta.url)), false, name);
  }
});

test("workstation publisher stops before reading credentials or invoking SSH", async () => {
  for (const name of ["scripts/publish-release.ps1"]) {
    const source = await readFile(new URL(`../../${name}`, import.meta.url), "utf8");
    assert.match(source, /^throw "DISABLED:/, name);
    assert.doesNotMatch(source, /\b(?:scp|ssh)\s+["$&]/i, name);
  }
});

test("legacy install and rebuild cannot mutate any server before provenance is reconciled", async () => {
  for (const name of ["scripts/install-server.sh", "rebuild-portal.sh"]) {
    const source = await readFile(new URL(`../../${name}`, import.meta.url), "utf8");
    assert.match(source, /^#![^\n]+\n[^\n]*DISABLED:[^\n]*\nexit 64\n/, name);
  }
});

test("automatic push watcher is not shipped in the public repository", async () => {
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(new URL("../../auto-push", import.meta.url)), false, "auto-push");
});
