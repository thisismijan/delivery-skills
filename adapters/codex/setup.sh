#!/usr/bin/env bash
# Codex adapter: install and verify the hooks.json PreToolUse denial boundary and custom agents.
set -euo pipefail

factory_root="${DELIVERY_FACTORY_ROOT:?}"
codex_home="${CODEX_HOME:-$HOME/.codex}"
hooks_file="${CODEX_HOOKS_FILE:-$codex_home/hooks.json}"
agents_dir="${CODEX_AGENTS_DIR:-$codex_home/agents}"
evidence="$factory_root/.mutation-guard-enforced"
bun "$factory_root/scripts/codex-settings.ts" \
  "$hooks_file" \
  "$factory_root" \
  "$evidence"
bun "$factory_root/scripts/codex-agents.ts" install \
  "$agents_dir" \
  "$factory_root"
echo "Reload Codex and trust the installed hooks via /hooks. Mutating stages stay blocked until doctor shows Mutation guard as ready."
