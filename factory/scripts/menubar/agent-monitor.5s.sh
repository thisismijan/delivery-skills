#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v bun >/dev/null 2>&1; then
  printf '○ Monitor offline | color=#8b93a5\n---\nbun not found in PATH | color=#ff6b6b\nRefresh | refresh=true\n'
  exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MONITOR_SCRIPT="${AGENT_MONITOR_SCRIPT:-$SCRIPT_DIR/../monitor-menubar.ts}"
MONITOR_URL="${AGENT_MONITOR_URL:-http://127.0.0.1:4319}"

exec bun run "$MONITOR_SCRIPT" --url "$MONITOR_URL" --format swiftbar
