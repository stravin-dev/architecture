#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLATFORM_DIR="${PLATFORM_DIR:-${REPO_ROOT}/../platform}"
WEB_DIR="${PLATFORM_DIR}/web"
OUT_DIR="${REPO_ROOT}/docs/playground"

if [ ! -d "${WEB_DIR}" ]; then
  echo "Error: Stravin platform web workspace not found at ${WEB_DIR}" >&2
  echo "Set PLATFORM_DIR=/path/to/stravin-dev/platform and re-run." >&2
  exit 1
fi

echo "Building @stravin/design-system from ${WEB_DIR} -> ${OUT_DIR}"
OUT_DIR="${OUT_DIR}" pnpm --dir "${WEB_DIR}" --filter @stravin/design-system build
echo "Built interactive playground at ${OUT_DIR}"
