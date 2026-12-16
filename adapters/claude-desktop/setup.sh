#!/usr/bin/env bash
# Claude Desktop adapter: read-only by default, full-lifecycle once the local
# Code hook file carries a denial hook that setup has verified.
set -euo pipefail

factory_root="${DELIVERY_FACTORY_ROOT:?}"
hooks_file="${CLAUDE_DESKTOP_HOOKS_FILE:-$HOME/.claude/settings.json}"
agents_dir="${CLAUDE_DESKTOP_AGENTS_DIR:-$HOME/.claude/agents}"
evidence="$factory_root/.mutation-guard-enforced"
manifest="$factory_root/runtime-manifest.json"
prior_manifest="${DELIVERY_PRIOR_RUNTIME_MANIFEST:-}"
scratch="${DELIVERY_INSTALL_SCRATCH:-}"

rm -f "$evidence"

resolve_hook_target() {
  target="$hooks_file"
  if [[ -L "$hooks_file" ]]; then
    target="$(bun -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$hooks_file")"
  fi
}

resolve_agents_target() {
  agents_target="$agents_dir"
  if [[ -L "$agents_dir" ]]; then
    agents_target="$(bun -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$agents_dir")"
  fi
}

snapshot_hook_file() {
  if [[ -n "$scratch" ]]; then
    cp -p "$target" "$scratch/hooks-before"
    printf '%s' "$target" >"$scratch/hooks-target"
  fi
}

# The command-line adapter writes an agent-summary preload for its own factory
# root. This adapter installs no preload script, so a leftover flag would make
# every bun hook command fail.
strip_stale_preload() {
  bun -e '
    const { readFileSync, writeFileSync } = require("node:fs");
    const [file, script, module] = process.argv.slice(1);
    import(module).then(({ removeClaudeAgentSummaryPreload }) => {
      const text = readFileSync(file, "utf8");
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      const result = removeClaudeAgentSummaryPreload(parsed, script);
      if (result.changed) writeFileSync(file, `${JSON.stringify(result.settings, null, 2)}\n`);
    });
  ' "$target" "$factory_root/host/no-agent-summary.js" "$factory_root/scripts/claude-settings.ts"
}

if grep -Eq '"profile"[[:space:]]*:[[:space:]]*"read-only"' "$manifest"; then
  echo "Read-only profile is declared in the runtime manifest; no denial hook is merged into the local Code hook file."
  if [[ -e "$hooks_file" ]]; then
    resolve_hook_target
    if [[ -f "$target" && -w "$target" && -w "$(dirname "$target")" ]]; then
      snapshot_hook_file
      strip_stale_preload ||
        echo "Could not clear a stale agent-summary preload from: $target" >&2
    fi
  fi
  exit 0
fi

if [[ ! -e "$hooks_file" ]]; then
  if [[ -n "$prior_manifest" && -f "$prior_manifest" ]] &&
    grep -Eq '"enforcement"[[:space:]]*:[[:space:]]*"enforced"' "$prior_manifest"; then
    echo "The previous install enforced the mutation guard, but the local Code hook file is missing: $hooks_file" >&2
    echo "Restore the file (or set CLAUDE_DESKTOP_HOOKS_FILE) and rerun. To go back to read-only on purpose, remove the installed _factory directory first." >&2
    exit 1
  fi
  echo "No local Code hook file at $hooks_file: installed on the read-only profile."
  echo "Mutating stages need a full-lifecycle host. Create the Code settings file and rerun this adapter to upgrade."
  exit 0
fi

resolve_hook_target
if [[ ! -f "$target" ]]; then
  echo "The local Code hook file is not a regular file: $target" >&2
  exit 1
fi
if [[ ! -w "$target" || ! -w "$(dirname "$target")" ]]; then
  echo "The local Code hook file cannot be written: $target" >&2
  exit 1
fi

probe_payload='{"tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}'
probe_output="$(printf '%s' "$probe_payload" | bun "$factory_root/scripts/commit-guard.ts" 2>&1 || true)"
if ! grep -q '"permissionDecision":"deny"' <<<"$probe_output"; then
  echo "The installed guard did not deny a refused command, so the hook file was not changed: $target" >&2
  exit 1
fi

snapshot_hook_file
strip_stale_preload || {
  echo "Could not clear a stale agent-summary preload from: $target" >&2
  exit 1
}

was_empty=0
if [[ ! -s "$target" ]]; then
  was_empty=1
  printf '{}\n' >"$target"
fi
if ! bun "$factory_root/scripts/claude-settings.ts" \
  "$target" \
  "$factory_root" \
  "$evidence"; then
  if [[ "$was_empty" -eq 1 ]]; then
    : >"$target"
  fi
  rm -f "$evidence"
  exit 1
fi

if [[ -n "$scratch" ]]; then
  if [[ -d "$agents_dir" ]]; then
    resolve_agents_target
    mkdir -p "$scratch/agents-before"
    cp -R -p "$agents_target/." "$scratch/agents-before/"
    : >"$scratch/agents-existed"
    printf '%s' "$agents_target" >"$scratch/agents-dir"
  elif [[ ! -e "$agents_dir" && ! -L "$agents_dir" ]]; then
    printf '%s' "$agents_dir" >"$scratch/agents-dir"
  fi
fi
bun "$factory_root/scripts/claude-agents.ts" install "$agents_dir" "$factory_root"
echo "Denial hook verified in $target. Start a new Code session so it loads the hook."
