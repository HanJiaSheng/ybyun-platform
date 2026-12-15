#!/usr/bin/env python3
"""Source-baseline inventory and fail-closed release validation for Yingbei Cloud.

Bundles live below ``ROOT/.release/incoming/RELEASE_ID`` and contain a
``manifest.json`` plus ``payload/<managed path>``.  The state file is a CAS
record of every managed source file. Publishing is deliberately disabled until
canonical source provenance and runtime activation/rollback are implemented.
This does not attest running container images or already loaded process code.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import tempfile
from typing import List, Optional, Tuple


SCHEMA_VERSION = 1
RELEASE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
ALLOWED_RESTART_SERVICES = frozenset(("portal", "admin-portal", "tool-gateway"))
SENSITIVE_PARTS = frozenset((".env", "data", "backups", ".release", ".git", "node_modules", ".ssh", "secrets", "credentials"))
PRIVATE_SUFFIXES = frozenset((".pem", ".key", ".p12", ".pfx", ".pkcs12", ".jks"))
PRIVATE_NAMES = frozenset(("id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"))
ALLOWED_EXACT = frozenset(
    (
        "docker-compose.yml",
        "portal/server.js",
        "portal/package.json",
        "portal/package-lock.json",
        "portal/Dockerfile",
        "portal/nginx-admin.conf",
        "tool-gateway/package.json",
        "tool-gateway/package-lock.json",
        "tool-gateway/Dockerfile",
    )
)
ALLOWED_PREFIXES = ("portal/lib/", "portal/public/", "tool-gateway/src/")


class GuardError(Exception):
    """A release was unsafe and was intentionally refused."""


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def digest_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_release_id(value: object, field: str, allow_none: bool = False) -> Optional[str]:
    if value is None and allow_none:
        return None
    if not isinstance(value, str) or not RELEASE_ID.fullmatch(value):
        raise GuardError("%s must be a safe 1-64 character release id" % field)
    return value


def validate_managed_path(value: object) -> str:
    if not isinstance(value, str) or not value:
        raise GuardError("file path must be a non-empty string")
    if "\\" in value or "\x00" in value:
        raise GuardError("file path must use safe POSIX separators")
    pure = PurePosixPath(value)
    parts = value.split("/")
    if pure.is_absolute() or any(part in ("", ".", "..") for part in parts):
        raise GuardError("file path must be relative and cannot traverse directories: %s" % value)
    lowered = [part.lower() for part in parts]
    if sensitive_parts(lowered):
        raise GuardError("sensitive path is never releasable: %s" % value)
    normalized = pure.as_posix()
    if normalized not in ALLOWED_EXACT and not any(normalized.startswith(prefix) for prefix in ALLOWED_PREFIXES):
        raise GuardError("file path is outside the release whitelist: %s" % value)
    return normalized


def sensitive_parts(parts: List[str]) -> bool:
    return any(part in SENSITIVE_PARTS or part.startswith(".env") for part in parts) or (
        parts[-1] in PRIVATE_NAMES or PurePosixPath(parts[-1]).suffix in PRIVATE_SUFFIXES
    )


def ensure_no_symlink(path: Path, stop: Path, require_file: bool = False) -> None:
    stop = stop.absolute()
    path = path.absolute()
    try:
        path.relative_to(stop)
    except ValueError as error:
        raise GuardError("path escapes release root: %s" % path) from error
    if any(part in (".", "..") for part in path.parts):
        raise GuardError("root/path must not contain relative traversal")
    # Check the anchor and ALL ancestors, not only children of stop: stop itself
    # or an ancestor may otherwise redirect the entire baseline elsewhere.
    for current in list(reversed(path.parents)) + [path]:
        try:
            info = current.lstat()
        except FileNotFoundError:
            if current == path and require_file:
                raise GuardError("required file is missing: %s" % path)
            continue
        attributes = getattr(info, "st_file_attributes", 0)
        if stat.S_ISLNK(info.st_mode) or attributes & 0x400:
            raise GuardError("symlink/reparse point is not allowed in release paths: %s" % current)
        if current != path and not stat.S_ISDIR(info.st_mode):
            raise GuardError("path ancestor must be a directory: %s" % current)
        if current == path and require_file and not stat.S_ISREG(info.st_mode):
            raise GuardError("source/state must be a regular file: %s" % path)
        if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
            raise GuardError("special file is not allowed in release paths: %s" % current)


def scan_managed_files(root: Path) -> dict:
    """Hash the entire fixed source inventory; never traverse runtime secrets."""
    ensure_no_symlink(root, root)
    files = {}

    def inspect(path: Path) -> None:
        relative = path.relative_to(root).as_posix()
        if sensitive_parts([part.lower() for part in PurePosixPath(relative).parts]):
            return
        ensure_no_symlink(path, root)
        try:
            mode = path.lstat().st_mode
        except FileNotFoundError:
            return
        if stat.S_ISDIR(mode):
            for child in sorted(path.iterdir()):
                inspect(child)
        elif stat.S_ISREG(mode):
            files[validate_managed_path(relative)] = digest_file(path)
        else:
            raise GuardError("special file in managed source inventory: %s" % relative)

    for relative in sorted(ALLOWED_EXACT):
        path = root / relative
        ensure_no_symlink(path, root)
        if path.exists():
            ensure_no_symlink(path, root, require_file=True)
            files[relative] = digest_file(path)
    for relative in ALLOWED_PREFIXES:
        path = root / relative.rstrip("/")
        ensure_no_symlink(path, root)
        if path.exists():
            if not path.is_dir():
                raise GuardError("managed source root must be a directory: %s" % relative)
            inspect(path)
    return dict(sorted(files.items()))


def manifest_path(root: Path, argument: str) -> Path:
    if not isinstance(argument, str) or "\\" in argument or "\x00" in argument:
        raise GuardError("manifest path must be a relative POSIX path")
    pure = PurePosixPath(argument)
    parts = pure.parts
    if pure.is_absolute() or len(parts) != 4 or parts[:2] != (".release", "incoming") or parts[-1] != "manifest.json":
        raise GuardError("manifest must be .release/incoming/RELEASE_ID/manifest.json")
    validate_release_id(parts[2], "manifest directory")
    path = root.joinpath(*parts)
    ensure_no_symlink(path, root, require_file=True)
    return path


def read_json_file(path: Path, label: str) -> object:
    try:
        ensure_no_symlink(path, path.parent, require_file=True)
        if path.stat().st_size > 1024 * 1024:
            raise GuardError("%s is too large" % label)
        with path.open("r", encoding="utf-8") as stream:
            return json.load(stream)
    except GuardError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise GuardError("cannot read valid %s: %s" % (label, error)) from error


def parse_manifest(root: Path, argument: str, verify_payload: bool = True) -> Tuple[dict, Path]:
    path = manifest_path(root, argument)
    raw = read_json_file(path, "release manifest")
    if not isinstance(raw, dict):
        raise GuardError("release manifest must be a JSON object")
    allowed_keys = frozenset(("schemaVersion", "releaseId", "parentReleaseId", "files", "restartServices"))
    if set(raw) != allowed_keys:
        raise GuardError("release manifest fields must be exactly: %s" % ", ".join(sorted(allowed_keys)))
    if raw.get("schemaVersion") != SCHEMA_VERSION:
        raise GuardError("unsupported manifest schemaVersion")
    release_id = validate_release_id(raw.get("releaseId"), "releaseId")
    parent_id = validate_release_id(raw.get("parentReleaseId"), "parentReleaseId", allow_none=True)
    if release_id != path.parent.name:
        raise GuardError("releaseId must match its incoming directory")
    files = raw.get("files")
    if not isinstance(files, list) or not files:
        raise GuardError("files must be a non-empty list")
    parsed_files = []
    seen = set()
    for item in files:
        if not isinstance(item, dict) or set(item) != {"path", "sha256"}:
            raise GuardError("each file entry must contain only path and sha256")
        managed_path = validate_managed_path(item.get("path"))
        identity = managed_path.casefold()
        if identity in seen:
            raise GuardError("duplicate file path in manifest: %s" % managed_path)
        seen.add(identity)
        expected = item.get("sha256")
        if not isinstance(expected, str) or not SHA256.fullmatch(expected):
            raise GuardError("sha256 must be a lowercase 64-character digest for %s" % managed_path)
        source = path.parent / "payload" / Path(*PurePosixPath(managed_path).parts)
        if verify_payload:
            ensure_no_symlink(source, path.parent, require_file=True)
            actual = digest_file(source)
            if actual != expected:
                raise GuardError("staged sha256 mismatch for %s" % managed_path)
        parsed_files.append({"path": managed_path, "sha256": expected})
    services = raw.get("restartServices")
    if not isinstance(services, list) or any(not isinstance(item, str) for item in services):
        raise GuardError("restartServices must be a list of service names")
    if len(set(services)) != len(services) or not set(services).issubset(ALLOWED_RESTART_SERVICES):
        raise GuardError("restartServices may only contain portal, admin-portal, and tool-gateway")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "releaseId": release_id,
        "parentReleaseId": parent_id,
        "files": parsed_files,
        "restartServices": services,
    }, path


def state_path(root: Path) -> Path:
    return root / ".release" / "state.json"


def load_state(root: Path, required: bool = True) -> Optional[dict]:
    path = state_path(root)
    ensure_no_symlink(path, root)
    if not path.exists():
        if required:
            raise GuardError(
                "release state is not bootstrapped; capture the current hotfix with "
                "release_guard.py bootstrap --allow-hotfix"
            )
        return None
    raw = read_json_file(path, "release state")
    if not isinstance(raw, dict) or set(raw) != {"schemaVersion", "releaseId", "files", "updatedAt"}:
        raise GuardError("release state has an invalid schema")
    if raw.get("schemaVersion") != SCHEMA_VERSION:
        raise GuardError("unsupported state schemaVersion")
    validate_release_id(raw.get("releaseId"), "state releaseId")
    files = raw.get("files")
    if not isinstance(files, dict) or not files:
        raise GuardError("release state must track at least one managed file")
    checked = {}
    for raw_path, expected in files.items():
        managed = validate_managed_path(raw_path)
        if managed in checked:
            raise GuardError("duplicate path in release state")
        if not isinstance(expected, str) or not SHA256.fullmatch(expected):
            raise GuardError("invalid sha256 in release state for %s" % managed)
        checked[managed] = expected
    return {
        "schemaVersion": SCHEMA_VERSION,
        "releaseId": raw["releaseId"],
        "files": checked,
        "updatedAt": raw["updatedAt"],
    }


def atomic_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    ensure_no_symlink(path.parent, path.parent.parent)
    descriptor, temporary_name = tempfile.mkstemp(prefix=".%s." % path.name, dir=str(path.parent))
    temporary = Path(temporary_name)
    try:
        os.chmod(temporary, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(data, stream, ensure_ascii=False, indent=2, sort_keys=True)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(str(temporary), str(path))
        try:
            directory = os.open(str(path.parent), os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        except OSError:
            pass
    finally:
        if temporary.exists():
            temporary.unlink()


@contextmanager
def release_lock(root: Path):
    release_dir = root / ".release"
    ensure_no_symlink(release_dir, root)
    release_dir.mkdir(parents=True, exist_ok=True)
    lock_path = release_dir / "release.lock"
    ensure_no_symlink(lock_path, root)
    descriptor = os.open(str(lock_path), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        if os.fstat(descriptor).st_size == 0:
            os.write(descriptor, b"\0")
            os.fsync(descriptor)
        try:
            import fcntl  # type: ignore

            fcntl.flock(descriptor, fcntl.LOCK_EX)
            unlock = lambda: fcntl.flock(descriptor, fcntl.LOCK_UN)
        except ImportError:
            import msvcrt  # type: ignore

            os.lseek(descriptor, 0, os.SEEK_SET)
            msvcrt.locking(descriptor, msvcrt.LK_LOCK, 1)

            def unlock():
                os.lseek(descriptor, 0, os.SEEK_SET)
                msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)

        try:
            yield
        finally:
            unlock()
    finally:
        os.close(descriptor)


def target_for(root: Path, managed_path: str, require_file: bool = True) -> Path:
    target = root.joinpath(*PurePosixPath(managed_path).parts)
    ensure_no_symlink(target, root)
    if require_file:
        if not target.exists() or not stat.S_ISREG(target.lstat().st_mode):
            raise GuardError("managed live file is missing or not regular: %s" % managed_path)
    elif target.exists() and not stat.S_ISREG(target.lstat().st_mode):
        raise GuardError("release target is not a regular file: %s" % managed_path)
    return target


def live_drift(root: Path, state: dict) -> List[str]:
    actual = scan_managed_files(root)
    expected = state["files"]
    return sorted(path for path in set(actual) | set(expected) if actual.get(path) != expected.get(path))


def command_status(root: Path, strict: bool) -> int:
    with release_lock(root):
        state = load_state(root, required=strict)
        if state is None:
            print(json.dumps({"initialized": False, "status": "untracked", "scope": "source-files", "applyDisabled": True}, sort_keys=True))
            return 0
        drift = live_drift(root, state)
        result = {
            "initialized": True,
            "releaseId": state["releaseId"],
            "managedFiles": len(state["files"]),
            "drift": drift,
            "status": "drift" if drift else "clean",
            "scope": "source-files",
            "applyDisabled": True,
        }
        print(json.dumps(result, sort_keys=True))
        if strict and drift:
            raise GuardError("live hash drift detected: %s" % ", ".join(drift))
        return 0


def command_bootstrap(root: Path, manifest_argument: str, allow_hotfix: bool) -> int:
    if not allow_hotfix:
        raise GuardError("bootstrap requires explicit --allow-hotfix acknowledgement")
    manifest, _ = parse_manifest(root, manifest_argument)
    if manifest["parentReleaseId"] is not None:
        raise GuardError("bootstrap parentReleaseId must be null")
    with release_lock(root):
        if load_state(root, required=False) is not None:
            raise GuardError("release state already exists; bootstrap cannot overwrite it")
        files = scan_managed_files(root)
        expected = {item["path"]: item["sha256"] for item in manifest["files"]}
        if set(files) != set(expected):
            raise GuardError("bootstrap inventory must include every managed source file; missing=%s extra=%s" % (
                sorted(set(files) - set(expected)), sorted(set(expected) - set(files))))
        if files != expected:
            raise GuardError("bootstrap live sha256 mismatch")
        if scan_managed_files(root) != files:
            raise GuardError("source inventory changed while capturing baseline")
        state = {
            "schemaVersion": SCHEMA_VERSION,
            "releaseId": manifest["releaseId"],
            "files": files,
            "updatedAt": utc_now(),
        }
        atomic_json(state_path(root), state)
    print(json.dumps({"status": "bootstrapped", "releaseId": manifest["releaseId"], "scope": "source-files", "applyDisabled": True}, sort_keys=True))
    return 0


def preflight_locked(root: Path, manifest_argument: str) -> Tuple[dict, Path, dict]:
    manifest, manifest_file = parse_manifest(root, manifest_argument)
    state = load_state(root, required=True)
    if manifest["parentReleaseId"] != state["releaseId"]:
        raise GuardError(
            "parentReleaseId mismatch: expected %s, received %s"
            % (state["releaseId"], manifest["parentReleaseId"])
        )
    if manifest["releaseId"] == state["releaseId"]:
        raise GuardError("releaseId must advance beyond its parent")
    drift = live_drift(root, state)
    if drift:
        raise GuardError("live hash drift detected before copy: %s" % ", ".join(drift))
    for item in manifest["files"]:
        target_for(root, item["path"], require_file=False)
    return manifest, manifest_file, state


def command_verify(root: Path, manifest_argument: str) -> int:
    manifest, _ = parse_manifest(root, manifest_argument)
    print(json.dumps({"status": "verified", "releaseId": manifest["releaseId"], "applyDisabled": True}, sort_keys=True))
    return 0


def command_preflight(root: Path, manifest_argument: str) -> int:
    with release_lock(root):
        manifest, _, state = preflight_locked(root, manifest_argument)
    print(
        json.dumps(
            {"status": "validated-not-publishable", "releaseId": manifest["releaseId"], "parentReleaseId": state["releaseId"], "applyDisabled": True, "scope": "source-files"},
            sort_keys=True,
        )
    )
    return 0


def command_apply(root: Path, manifest_argument: str) -> int:
    # Do not inspect a bundle, create a lock, copy a file, or restart anything.
    # A valid parent identifier is not proof that a payload contains newer code.
    raise GuardError("apply is disabled until canonical source provenance and runtime activation are verified")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Source baseline checker; deployment/apply disabled")
    parser.add_argument("--root", default=os.environ.get("RELEASE_ROOT", "/opt/my-model-hub"))
    subparsers = parser.add_subparsers(dest="command", required=True)

    bootstrap = subparsers.add_parser("bootstrap", help="capture an explicitly acknowledged live hotfix baseline")
    bootstrap.add_argument("--manifest", required=True)
    bootstrap.add_argument("--allow-hotfix", action="store_true")

    status = subparsers.add_parser("status", help="compare all managed live hashes with release state")
    status.add_argument("--strict", action="store_true")

    for name in ("verify", "preflight", "apply"):
        command = subparsers.add_parser(name)
        command.add_argument("--manifest", required=True)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "apply":
        return command_apply(None, None)
    root = Path(args.root).expanduser().absolute()
    ensure_no_symlink(root, root)
    if not root.is_dir():
        raise GuardError("release root does not exist or is not a directory: %s" % root)
    if args.command == "bootstrap":
        return command_bootstrap(root, args.manifest, args.allow_hotfix)
    if args.command == "status":
        return command_status(root, args.strict)
    if args.command == "verify":
        return command_verify(root, args.manifest)
    if args.command == "preflight":
        return command_preflight(root, args.manifest)
    raise GuardError("unknown command")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except GuardError as error:
        print("release_guard: REFUSED: %s" % error, file=sys.stderr)
        sys.exit(2)
