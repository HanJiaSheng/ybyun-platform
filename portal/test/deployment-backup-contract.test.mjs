import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [backupScript, installScript, updateScript] = await Promise.all([
  readFile(new URL("../../scripts/backup.sh", import.meta.url), "utf8"),
  readFile(new URL("../../scripts/install-server.sh", import.meta.url), "utf8"),
  readFile(new URL("../../scripts/update.sh", import.meta.url), "utf8"),
]);

function sourceBetween(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `${label}: missing start marker`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `${label}: missing end marker`);
  return source.slice(start, end);
}

test("every deployment backup preserves the admin nginx configuration", () => {
  const preInstallBackup = sourceBetween(
    installScript,
    "backup_before_install() {",
    'echo "[3/9]',
    "pre-install backup",
  );
  const installedBackupScript = sourceBetween(
    installScript,
    "cat > scripts/backup.sh <<'EOF'",
    "\nEOF\nchmod +x scripts/backup.sh",
    "generated backup script",
  );

  assert.match(backupScript, /^\s*portal\/nginx-admin\.conf\s*\\?$/m);
  assert.match(preInstallBackup, /^\s*portal\/nginx-admin\.conf\s*\\?$/m);
  assert.match(installedBackupScript, /^\s*portal\/nginx-admin\.conf\s*\\?$/m);
});

test("legacy updater checks drift but refuses rebuilding mixed-version production", () => {
  assert.match(updateScript, /release_guard\.py" status --strict/);
  assert.match(updateScript, /exit 64/);
  assert.doesNotMatch(updateScript, /docker compose (?:pull|up|build|restart)/);
});

test("backup archives containing environment secrets are owner-only", () => {
  assert.match(backupScript, /umask 077/);
  assert.match(installScript, /backup_before_install\(\) \{[\s\S]*?umask 077/);
  assert.match(installScript, /cat > scripts\/backup\.sh <<'EOF'[\s\S]*?umask 077/);
});

test("financial backups pause cross-store writers and always restore them", () => {
  const preInstallBackup = sourceBetween(
    installScript,
    "backup_before_install() {",
    'echo "[3/9]',
    "pre-install backup",
  );
  const installedBackupScript = sourceBetween(
    installScript,
    "cat > scripts/backup.sh <<'EOF'",
    "\nEOF\nchmod +x scripts/backup.sh",
    "generated backup script",
  );

  for (const [label, source] of [
    ["canonical backup", backupScript],
    ["pre-install backup", preInstallBackup],
    ["generated backup", installedBackupScript],
  ]) {
    assert.match(
      source,
      /for service in new-api portal tool-gateway/,
      `${label}: New API must pause with Portal and Tool Gateway for a cross-store snapshot`,
    );
    assert.match(source, /docker compose stop[^\n]*"\$\{running_writers\[@\]\}"/, `${label}: writers must stop before snapshot`);
    assert.match(source, /trap restore_writers EXIT/, `${label}: stopped writers must be restored on failure`);
    assert.match(source, /docker compose start[^\n]*"\$\{running_writers\[@\]\}"/, `${label}: writers must restart after snapshot`);

    const stopIndex = source.indexOf('docker compose stop "${running_writers[@]}"');
    const dumpIndex = source.indexOf("mysqldump");
    const archiveIndex = source.indexOf("tar -czf");
    assert.ok(stopIndex >= 0 && stopIndex < dumpIndex, `${label}: stop must precede SQL dump`);
    assert.ok(stopIndex < archiveIndex, `${label}: stop must precede filesystem archive`);
  }
});
