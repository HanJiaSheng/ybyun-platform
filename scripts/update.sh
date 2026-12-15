#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/my-model-hub}"
cd "${APP_DIR}"

# Fail before backup, pull, build, or restart if the live tree is untracked or
# differs from the last content-addressed release. An existing hotfix must be
# explicitly captured with release_guard.py bootstrap --allow-hotfix first.
RELEASE_ROOT="${APP_DIR}" python3 "${APP_DIR}/scripts/release_guard.py" status --strict

echo "DISABLED: source baseline is not a verified release; reconcile the canonical Git version before updating images." >&2
exit 64
