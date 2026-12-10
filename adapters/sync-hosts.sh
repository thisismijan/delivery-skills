#!/usr/bin/env bash
# Synchronize multiple configured host targets from the same delivery-skills checkout.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
adapters_root="${DELIVERY_ADAPTERS_DIR:-$root/adapters}"
providers_root="${DELIVERY_PROVIDERS_DIR:-$root/providers}"

dry_run=0
raw_targets=()
providers=()

list_dirs() {
  local dir="$1"
  local names=()
  local entry
  local had_nullglob=0
  if shopt -q nullglob; then
    had_nullglob=1
  else
    shopt -s nullglob
  fi
  for entry in "$dir"/*/; do
    names+=("$(basename "$entry")")
  done
  if [[ "$had_nullglob" -eq 0 ]]; then
    shopt -u nullglob
  fi
  printf '%s' "${names[*]}"
}

usage() {
  local dest="${1:-stderr}"
  local message
  message="$(cat <<EOF
usage: $0 [--target <adapter>:<skills-dir>]... [--provider <name>]... [--dry-run]
       --help

Installs this checkout into every configured host target so all hosts share the
same _factory runtime, commit, and SDLC constitution hash, then verifies each
target's adapter manifest, constitution hash, and mutation-guard hooks.

When no --target is given, configured hosts are discovered from
CURSOR_SKILLS_DIR / CLAUDE_SKILLS_DIR / CODEX_SKILLS_DIR or existing installs with
\$HOME/.cursor/skills/_factory/runtime-manifest.json,
\$HOME/.claude/skills/_factory/runtime-manifest.json, and
\$HOME/.agents/skills/_factory/runtime-manifest.json (when adapter is codex).

When no --provider is given, each existing target preserves the providers
recorded in its current runtime-manifest.json.

adapters: $(list_dirs "$adapters_root")
providers: $(list_dirs "$providers_root")
EOF
)"
  if [[ "$dest" == "stdout" ]]; then
    echo "$message"
    exit 0
  fi
  echo "$message" >&2
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      [[ $# -ge 2 ]] || usage
      raw_targets+=("$2")
      shift 2
      ;;
    --provider)
      [[ $# -ge 2 ]] || usage
      providers+=("$2")
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --help|-h)
      usage stdout
      ;;
    *)
      usage
      ;;
  esac
done

manifest_has_adapter() {
  local manifest="$1"
  local expected="$2"
  [[ -f "$manifest" ]] && grep -Eq "\"adapter\"[[:space:]]*:[[:space:]]*\"${expected}\"" "$manifest"
}

if [[ ${#raw_targets[@]} -eq 0 ]]; then
  if [[ -n "${CURSOR_SKILLS_DIR:-}" ]]; then
    raw_targets+=("cursor:${CURSOR_SKILLS_DIR}")
  elif [[ -f "${HOME:-}/.cursor/skills/_factory/runtime-manifest.json" ]]; then
    raw_targets+=("cursor:${HOME}/.cursor/skills")
  fi
  if [[ -n "${CLAUDE_SKILLS_DIR:-}" ]]; then
    raw_targets+=("claude-code:${CLAUDE_SKILLS_DIR}")
  elif [[ -f "${HOME:-}/.claude/skills/_factory/runtime-manifest.json" ]]; then
    raw_targets+=("claude-code:${HOME}/.claude/skills")
  fi
  codex_home="${CODEX_HOME:-${HOME:-}/.codex}"
  if [[ -n "${CODEX_SKILLS_DIR:-}" ]]; then
    raw_targets+=("codex:${CODEX_SKILLS_DIR}")
  elif manifest_has_adapter "${HOME:-}/.agents/skills/_factory/runtime-manifest.json" "codex"; then
    raw_targets+=("codex:${HOME}/.agents/skills")
  elif manifest_has_adapter "${codex_home}/skills/_factory/runtime-manifest.json" "codex"; then
    raw_targets+=("codex:${codex_home}/skills")
  fi
fi

if [[ ${#raw_targets[@]} -eq 0 ]]; then
  echo "no configured host targets found; pass --target <adapter>:<skills-dir>" >&2
  exit 2
fi

for provider in "${providers[@]+"${providers[@]}"}"; do
  if [[ ! "$provider" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "invalid provider name: $provider" >&2
    exit 2
  fi
  if [[ ! -d "$providers_root/$provider" ]]; then
    echo "unknown provider: $provider" >&2
    exit 2
  fi
done

target_adapters=()
target_dirs=()

for spec in "${raw_targets[@]}"; do
  if [[ "$spec" != *:* ]]; then
    echo "invalid target spec: $spec (expected <adapter>:<skills-dir>)" >&2
    exit 2
  fi
  adapter="${spec%%:*}"
  dir="${spec#*:}"
  if [[ -z "$adapter" || -z "$dir" ]]; then
    echo "invalid target spec: $spec (expected <adapter>:<skills-dir>)" >&2
    exit 2
  fi
  if [[ ! "$adapter" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "invalid adapter name: $adapter" >&2
    exit 2
  fi
  if [[ ! -d "$adapters_root/$adapter" || ! -f "$adapters_root/$adapter/adapter.json" ]]; then
    echo "unknown adapter: $adapter" >&2
    exit 2
  fi
  if [[ "$dir" != /* ]]; then
    while [[ "$dir" == ./* ]]; do
      dir="${dir#./}"
    done
    dir="$(pwd)/$dir"
  fi
  while [[ "$dir" == *"//"* ]]; do
    dir="${dir//\/\//\/}"
  done
  while [[ "$dir" == */ && "$dir" != "/" ]]; do
    dir="${dir%/}"
  done
  if [[ -z "$dir" || "$dir" == "/" ]]; then
    echo "invalid target directory in spec: $spec" >&2
    exit 2
  fi
  for existing in "${target_dirs[@]+"${target_dirs[@]}"}"; do
    if [[ "$existing" == "$dir" ]]; then
      echo "duplicate target directory: $dir" >&2
      exit 2
    fi
  done
  target_adapters+=("$adapter")
  target_dirs+=("$dir")
done

if ! command -v bun >/dev/null 2>&1; then
  echo "bun is required to verify constitution hashes and hooks." >&2
  exit 1
fi

commit="$(git -C "$root" rev-parse --short HEAD 2>/dev/null || printf 'unknown')"
constitution_hash="$(DELIVERY_FACTORY_ROOT="$root/factory" bun "$root/factory/scripts/sdlc-constitution.ts" hash)"
total="${#target_adapters[@]}"

detect_target_providers() {
  local skills_dir="$1"
  local manifest="$skills_dir/_factory/runtime-manifest.json"
  [[ -f "$manifest" ]] || return 0
  bun -e '
    const { existsSync, readFileSync } = require("node:fs");
    const { join } = require("node:path");
    const [manifestPath, providersRoot] = process.argv.slice(1);
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
      const caps = parsed && typeof parsed === "object" ? parsed.capabilities : null;
      if (!caps || typeof caps !== "object") process.exit(0);
      const priority = ["forge.change", "review.publish", "tracker.item"];
      const keys = [
        ...priority,
        ...Object.keys(caps).filter((k) => !priority.includes(k)),
      ];
      const seen = new Set();
      for (const key of keys) {
        const cap = caps[key];
        const name =
          cap && cap.available === true && typeof cap.provider === "string"
            ? cap.provider
            : "";
        if (!name || seen.has(name) || !/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
        if (!existsSync(join(providersRoot, name))) continue;
        seen.add(name);
        console.log(name);
      }
    } catch {
      // Ignore unreadable prior manifest; install will replace it cleanly.
    }
  ' "$manifest" "$providers_root"
}

target_providers_for() {
  local skills_dir="$1"
  if [[ ${#providers[@]} -gt 0 ]]; then
    printf '%s\n' "${providers[@]}"
  else
    detect_target_providers "$skills_dir"
  fi
}

echo "Syncing delivery pack"
echo "Commit: $commit"
echo "Constitution: $constitution_hash"
echo "Targets: $total"

if [[ "$dry_run" -eq 1 ]]; then
  for ((i = 0; i < total; i++)); do
    adapter="${target_adapters[$i]}"
    dir="${target_dirs[$i]}"
    cmd_parts=(bash "$root/install.sh" --skills-dir "$dir" --adapter "$adapter")
    while IFS= read -r provider; do
      [[ -n "$provider" ]] || continue
      cmd_parts+=(--provider "$provider")
    done < <(target_providers_for "$dir")
    echo "[dry-run] $adapter -> $dir"
    printf '  '
    printf '%q ' "${cmd_parts[@]}" | sed 's/ $//'
    printf '\n'
  done
  echo "Dry run complete. No files were modified."
  exit 0
fi

install_codes=()
for ((i = 0; i < total; i++)); do
  adapter="${target_adapters[$i]}"
  dir="${target_dirs[$i]}"
  echo "==> Syncing $adapter -> $dir"
  install_args=(--skills-dir "$dir" --adapter "$adapter")
  while IFS= read -r provider; do
    [[ -n "$provider" ]] || continue
    install_args+=(--provider "$provider")
  done < <(target_providers_for "$dir")
  if bash "$root/install.sh" "${install_args[@]}"; then
    install_codes+=(0)
  else
    install_codes+=($?)
  fi
done

verify_target() {
  local expected_adapter="$1"
  local skills_dir="$2"
  bun -e '
    const { createHash } = require("node:crypto");
    const { readFile } = require("node:fs/promises");
    const { join } = require("node:path");
    const [packRoot, adapter, skillsDir, expectedHash] = process.argv.slice(1);
    const factoryRoot = join(skillsDir, "_factory");
    const { loadRuntimeManifest } = await import(
      join(packRoot, "factory", "scripts", "runtime-manifest.ts")
    );
    const { loadConstitution } = await import(
      join(packRoot, "factory", "scripts", "sdlc-constitution.ts")
    );
    const { mutationGuardDoctorCheck } = await import(
      join(packRoot, "factory", "scripts", "doctor.ts")
    );

    const problems = [];
    let runtime = null;
    try {
      runtime = await loadRuntimeManifest(join(factoryRoot, "runtime-manifest.json"));
      if (runtime.adapter !== adapter) {
        problems.push(
          `runtime manifest adapter mismatch (expected ${adapter}, found ${runtime.adapter ?? "none"})`
        );
      }
    } catch (error) {
      problems.push(
        `runtime manifest error: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    try {
      const installed = loadConstitution(factoryRoot);
      if (installed.hash !== expectedHash) {
        problems.push(
          `constitution hash mismatch (expected ${expectedHash}, found ${installed.hash})`
        );
      }
      const expectedMd = createHash("sha256")
        .update(await readFile(join(packRoot, "skills", "delivery", "SDLC-CONSTITUTION.md")))
        .digest("hex");
      const installedMd = createHash("sha256")
        .update(await readFile(join(skillsDir, "delivery", "SDLC-CONSTITUTION.md")))
        .digest("hex");
      if (installedMd !== expectedMd) {
        problems.push("SDLC-CONSTITUTION.md digest does not match checkout");
      }
    } catch (error) {
      problems.push(
        `constitution verification failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const guardCheck = await mutationGuardDoctorCheck({
      factoryRoot,
      runtime,
      env: process.env,
    });
    if (!guardCheck.ok) {
      problems.push(`hooks verification failed: ${guardCheck.detail}`);
    }

    if (problems.length > 0) {
      console.error(problems.join("; "));
      process.exit(1);
    }
  ' "$root" "$expected_adapter" "$skills_dir" "$constitution_hash"
}

echo ""
echo "Post-sync verification:"
failures=0
for ((i = 0; i < total; i++)); do
  adapter="${target_adapters[$i]}"
  dir="${target_dirs[$i]}"
  code="${install_codes[$i]}"
  if [[ "$code" -ne 0 ]]; then
    echo "  ✗ $adapter ($dir) — install or hook setup failed (exit $code)"
    failures=$((failures + 1))
    continue
  fi
  if verify_err="$(verify_target "$adapter" "$dir" 2>&1)"; then
    echo "  ✓ $adapter ($dir) — adapter=$adapter, constitution=$constitution_hash, hooks=verified"
  else
    echo "  ✗ $adapter ($dir) — $verify_err"
    failures=$((failures + 1))
  fi
done

if [[ "$failures" -gt 0 ]]; then
  echo "Sync failed: $failures/$total target(s) failed install or verification." >&2
  exit 1
fi

echo "Synced $total/$total targets from commit $commit with constitution $constitution_hash."
