#!/usr/bin/env python3
"""Contract and behavioral tests for the fail-closed release guard."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import importlib.util
import stat


REPO = Path(__file__).resolve().parents[1]
GUARD = REPO / "scripts" / "release_guard.py"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class ReleaseScriptContracts(unittest.TestCase):
    def test_release_guard_exists_and_is_executable_python(self):
        self.assertTrue(GUARD.is_file(), "scripts/release_guard.py must gate every release")
        result = subprocess.run(
            [sys.executable, str(GUARD), "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_update_is_disabled_without_pull_build_or_restart(self):
        source = (REPO / "scripts" / "update.sh").read_text(encoding="utf-8")
        self.assertIn("exit", source)
        self.assertNotRegex(source, r"(?m)^\s*docker compose (pull|up|build|restart)\b")

    def test_legacy_workstation_deployers_are_not_shipped(self):
        for name in ("sync-to-server.ps1", "deploy-to-server.ps1", "auto-push"):
            with self.subTest(path=name):
                self.assertFalse((REPO / name).exists(), "%s was removed from the public repository" % name)

    def test_workstation_deployers_are_disabled_before_network_actions(self):
        for name in ("scripts/publish-release.ps1",):
            with self.subTest(script=name):
                source = (REPO / name).read_text(encoding="utf-8")
                self.assertRegex(source, r"(?im)^\s*throw\b")
                self.assertNotRegex(source, r"(?im)^\s*(?:&\s*)?(?:scp|ssh)\s")

    def test_backup_does_not_require_release_state(self):
        source = (REPO / "scripts" / "backup.sh").read_text(encoding="utf-8")
        self.assertIn(".release/state.json", source)
        self.assertNotIn("bootstrap the current live version before backup", source)


@unittest.skipUnless(GUARD.is_file(), "release guard not implemented yet")
class ReleaseGuardBehavior(unittest.TestCase):
    def setUp(self):
        test_temp = REPO / ".test-tmp"
        test_temp.mkdir(exist_ok=True)
        self.root = Path(tempfile.mkdtemp(prefix="release-guard-", dir=str(test_temp)))
        (self.root / "portal" / "public").mkdir(parents=True)
        (self.root / "portal" / "server.js").write_bytes(b"server-v1")
        (self.root / "portal" / "public" / "app.js").write_bytes(b"app-v1")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def run_guard(self, command, manifest=None, *extra):
        args = [sys.executable, str(GUARD), "--root", str(self.root), command]
        if manifest is not None:
            args.extend(["--manifest", manifest.relative_to(self.root).as_posix()])
        args.extend(extra)
        return subprocess.run(args, capture_output=True, text=True, check=False)

    def bundle(self, release_id, parent, files, services=None):
        folder = self.root / ".release" / "incoming" / release_id
        payload = folder / "payload"
        entries = []
        for path, data in files:
            safe_source = path
            if path.startswith("/") or "\\" in path or ".." in path.split("/"):
                safe_source = "portal/server.js"
            target = payload / safe_source
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            entries.append({"path": path, "sha256": sha256(data)})
        manifest = {
            "schemaVersion": 1,
            "releaseId": release_id,
            "parentReleaseId": parent,
            "files": entries,
            "restartServices": services or [],
        }
        manifest_path = folder / "manifest.json"
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        return manifest_path

    def bootstrap(self):
        manifest = self.bundle(
            "hotfix-001",
            None,
            [
                ("portal/server.js", b"server-v1"),
                ("portal/public/app.js", b"app-v1"),
            ],
        )
        result = self.run_guard("bootstrap", manifest, "--allow-hotfix")
        self.assertEqual(result.returncode, 0, result.stderr)
        return manifest

    def test_hotfix_bootstrap_captures_live_hashes_and_strict_status(self):
        self.bootstrap()
        state = json.loads((self.root / ".release" / "state.json").read_text(encoding="utf-8"))
        self.assertEqual(state["releaseId"], "hotfix-001")
        self.assertEqual(state["files"]["portal/server.js"], sha256(b"server-v1"))
        status = self.run_guard("status", None, "--strict")
        self.assertEqual(status.returncode, 0, status.stderr)

    def test_parent_release_must_match_exactly(self):
        self.bootstrap()
        for parent in ("older", "fork"):
            with self.subTest(parent=parent):
                manifest = self.bundle("next-" + parent, parent, [("portal/server.js", b"server-v2")])
                result = self.run_guard("preflight", manifest)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("parentReleaseId", result.stderr)

    def test_hash_drift_in_any_managed_file_blocks_before_copy(self):
        self.bootstrap()
        (self.root / "portal" / "public" / "app.js").write_bytes(b"untracked-hotfix")
        manifest = self.bundle("release-002", "hotfix-001", [("portal/server.js", b"server-v2")])
        result = self.run_guard("preflight", manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.root / "portal" / "server.js").read_bytes(), b"server-v1")
        self.assertIn("drift", result.stderr.lower())

    def test_corrupt_staging_is_rejected(self):
        self.bootstrap()
        manifest = self.bundle("release-002", "hotfix-001", [("portal/server.js", b"server-v2")])
        (manifest.parent / "payload" / "portal" / "server.js").write_bytes(b"tampered")
        result = self.run_guard("verify", manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("sha256", result.stderr.lower())

    def test_paths_are_unique_relative_whitelisted_and_not_sensitive(self):
        bad_paths = (
            "../portal/server.js",
            "/portal/server.js",
            "portal/data/users.json",
            "backups/archive.tgz",
            ".env",
            "portal/.env",
            "unapproved/file.txt",
        )
        for index, path in enumerate(bad_paths):
            with self.subTest(path=path):
                manifest = self.bundle("bad-%02d" % index, None, [(path, b"x")])
                result = self.run_guard("verify", manifest)
                self.assertNotEqual(result.returncode, 0)
        duplicate = self.bundle(
            "duplicate",
            None,
            [("portal/server.js", b"same"), ("portal/server.js", b"same")],
        )
        result = self.run_guard("verify", duplicate)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("duplicate", result.stderr.lower())

    def test_symlink_source_is_rejected(self):
        manifest = self.bundle("symlink", None, [("portal/server.js", b"server-v2")])
        source = manifest.parent / "payload" / "portal" / "server.js"
        real = manifest.parent / "payload" / "real.js"
        real.write_bytes(b"server-v2")
        source.unlink()
        try:
            source.symlink_to(real)
        except OSError as error:
            self.skipTest("symlink unavailable: %s" % error)
        result = self.run_guard("verify", manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("symlink", result.stderr.lower())

    def test_apply_is_always_disabled_even_with_valid_parent_and_payload(self):
        self.bootstrap()
        manifest = self.bundle("release-002", "hotfix-001", [("portal/server.js", b"server-v2")])
        result = self.run_guard("apply", manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("disabled", result.stderr.lower())
        self.assertEqual((self.root / "portal" / "server.js").read_bytes(), b"server-v1")
        state = json.loads((self.root / ".release" / "state.json").read_text(encoding="utf-8"))
        self.assertEqual(state["releaseId"], "hotfix-001")
        self.assertFalse((self.root / ".release" / "backups").exists())

    def test_apply_refuses_before_bootstrap_or_manifest_validation(self):
        result = self.run_guard("apply", self.root / "missing.json")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("disabled", result.stderr.lower())
        self.assertFalse((self.root / ".release").exists())

    def test_preflight_is_not_an_authorization_to_apply(self):
        self.bootstrap()
        manifest = self.bundle("release-002", "hotfix-001", [("portal/server.js", b"old-server")])
        result = self.run_guard("preflight", manifest)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertTrue(data["applyDisabled"])
        self.assertNotEqual(data["status"], "ready")

    def test_bootstrap_rejects_incomplete_inventory(self):
        manifest = self.bundle("partial", None, [("portal/server.js", b"server-v1")])
        result = self.run_guard("bootstrap", manifest, "--allow-hotfix")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("inventory", result.stderr.lower())
        self.assertFalse((self.root / ".release" / "state.json").exists())

    def test_status_detects_new_missing_and_changed_source_files(self):
        self.bootstrap()
        (self.root / "portal" / "public" / "new.js").write_bytes(b"new")
        (self.root / "portal" / "server.js").unlink()
        (self.root / "portal" / "public" / "app.js").write_bytes(b"changed")
        result = self.run_guard("status", None, "--strict")
        self.assertNotEqual(result.returncode, 0)
        data = json.loads(result.stdout)
        self.assertEqual(set(data["drift"]), {"portal/public/new.js", "portal/server.js", "portal/public/app.js"})
        self.assertEqual(data["scope"], "source-files")

    def test_runtime_secrets_are_never_managed(self):
        for path in ("portal/public/server.key", "portal/public/cert.pem", "portal/public/id_ed25519", "tool-gateway/config/runtime.json"):
            with self.subTest(path=path):
                manifest = self.bundle("secret-" + str(len(path)), None, [(path, b"secret")])
                result = self.run_guard("verify", manifest)
                self.assertNotEqual(result.returncode, 0, path)

    def test_inventory_skips_runtime_data_secrets_and_private_keys(self):
        for path in ("portal/data/users.json", "portal/public/.env.local", "portal/public/private.pem", "tool-gateway/config/runtime.json"):
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"secret")
        self.bootstrap()
        result = self.run_guard("status", None, "--strict")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_root_itself_and_ancestor_links_are_rejected(self):
        self.bootstrap()
        alias = self.root.parent / (self.root.name + "-link")
        try:
            alias.symlink_to(self.root, target_is_directory=True)
        except OSError as error:
            self.skipTest("symlink unavailable: %s" % error)
        try:
            for root in (alias, alias / "portal"):
                result = subprocess.run([sys.executable, str(GUARD), "--root", str(root), "status"], capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("symlink", result.stderr.lower())
        finally:
            alias.unlink()

    def test_untracked_source_symlink_is_rejected(self):
        self.bootstrap()
        link = self.root / "portal" / "public" / "link.js"
        try:
            link.symlink_to(self.root / "portal" / "server.js")
        except OSError as error:
            self.skipTest("symlink unavailable: %s" % error)
        result = self.run_guard("status", None, "--strict")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("symlink", result.stderr.lower())

    def test_special_state_and_windows_reparse_paths_are_rejected_before_open(self):
        spec = importlib.util.spec_from_file_location("release_guard_unit", GUARD)
        guard = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(guard)
        state = self.root / ".release" / "state.json"
        state.parent.mkdir()
        state.write_text("{}", encoding="utf-8")
        original_lstat = guard.Path.lstat

        def special_state(path):
            if path == state:
                return mock.Mock(st_mode=stat.S_IFIFO | 0o600, st_file_attributes=0)
            return original_lstat(path)

        with mock.patch.object(guard.Path, "lstat", special_state), mock.patch.object(guard.Path, "open") as opening:
            with self.assertRaises(guard.GuardError):
                guard.read_json_file(state, "state")
            opening.assert_not_called()

        for linked_path in (self.root, self.root.parent):
            for mode, attributes in ((stat.S_IFLNK | 0o777, 0), (stat.S_IFDIR | 0o755, 0x400)):
                def linked_lstat(path, selected=linked_path, kind=mode, attrs=attributes):
                    if path == selected:
                        return mock.Mock(st_mode=kind, st_file_attributes=attrs)
                    return original_lstat(path)

                with self.subTest(path=linked_path, attributes=attributes):
                    with mock.patch.object(guard.Path, "lstat", linked_lstat):
                        with self.assertRaisesRegex(guard.GuardError, "symlink/reparse"):
                            guard.ensure_no_symlink(self.root, self.root)

    def test_restart_service_allowlist_rejects_new_api(self):
        manifest = self.bundle(
            "bad-service",
            None,
            [("portal/server.js", b"server-v2")],
            services=["new-api"],
        )
        result = self.run_guard("verify", manifest)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("restartServices", result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
