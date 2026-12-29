#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/user-todos"

echo "Installing Antigravity User Todos plugin to: ${TARGET_DIR}"
mkdir -p "${TARGET_DIR}/ui"

for item in plugin.json mcp_config.json README.md LICENSE THIRD_PARTY_NOTICES.md assets server rules skills; do
  rm -rf "${TARGET_DIR:?}/${item}"
  cp -R "${REPO_ROOT}/${item}" "${TARGET_DIR}/${item}"
done

cp "${REPO_ROOT}/ui/app.html" "${TARGET_DIR}/ui/app.html"
echo "Done! Plugin installed at ${TARGET_DIR}"
