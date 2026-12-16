#!/usr/bin/env bash
# Synchronize multiple configured host targets from the same delivery-skills checkout.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
adapters_root="${DELIVERY_ADAPTERS_DIR:-$root/adapters}"
providers_root="${DELIVERY_PROVIDERS_DIR:-$root/providers}"

dry_run=0
raw_targets=()
raw_kinds=()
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

When no --target is given, targets are discovered, and only a directory that
already holds an installed _factory/runtime-manifest.json is synced. Anything
else is skipped with a note on stderr, so sync never installs into an unused
path. A default path that does not exist, and a default codex directory whose
manifest does not record codex, are ignored without a note. Discovered targets, most specific kind first:
  store    \${CURSOR_AGENT_STORE:-/cursor/stores/user/skills}, when writable
  plugin   \${CURSOR_PLUGIN_DIR:-\$HOME/.cursor/plugins/local/delivery}/skills
  desktop  \$DELIVERY_DESKTOP_SKILLS_DIR, with the adapter its manifest records
  skills   CURSOR_SKILLS_DIR / CLAUDE_SKILLS_DIR / CODEX_SKILLS_DIR, or
           \$HOME/.cursor/skills, \$HOME/.claude/skills, and
           \$HOME/.agents/skills (when adapter is codex)
A directory found by more than one rule is synced once, as the first kind above
that accepts it. A skills rule syncs a directory with the adapter its manifest
records when the pack has that adapter, so sync never converts one adapter's
install into another's. A desktop directory with no usable adapter does not claim the
path, so a skills rule that names the same path can still sync it.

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
      raw_kinds+=(skills)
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
  [[ -f "$manifest" ]] && [[ "$(manifest_adapter "$manifest")" == "$expected" ]]
}

# Only the manifest's own top-level adapter counts. A capability entry can
# carry a nested adapter name, such as a worker reconciliation adapter.
manifest_adapter() {
  local manifest="$1"
  [[ -f "$manifest" ]] || return 0
  if command -v bun >/dev/null 2>&1; then
    bun -e '
      const { readFileSync } = require("node:fs");
      try {
        const adapter = JSON.parse(readFileSync(process.argv[1], "utf8")).adapter;
        if (typeof adapter === "string" && /^[a-z0-9][a-z0-9-]*$/.test(adapter)) {
          console.log(adapter);
        }
      } catch {}
    ' "$manifest"
    return 0
  fi
  { grep -Eo '"adapter"[[:space:]]*:[[:space:]]*"[a-z0-9][a-z0-9-]*"' "$manifest" || true; } |
    head -n 1 |
    sed 's/.*"\([^"]*\)"$/\1/'
}

normalize_dir() {
  local dir="$1"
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
  printf '%s' "$dir"
}

claimed_dirs=()
claimed_kinds=()

skip_note() {
  echo "skipped $1 $2: $3" >&2
}

# discover_target <kind> <adapter> <dir> <announce>
# Adds the directory only when it already holds a runtime manifest. An empty
# adapter means the manifest names it (desktop). announce=1 reports a skipped
# directory even when it does not exist, for paths an operator configured.
discover_target() {
  local kind="$1" adapter="$2" dir manifest found i
  dir="$(normalize_dir "$3")"
  local announce="$4"
  manifest="$dir/_factory/runtime-manifest.json"
  if [[ ! -f "$manifest" ]]; then
    if [[ "$announce" -eq 1 || -d "$dir" ]]; then
      skip_note "$kind" "$dir" "no installed runtime manifest"
    fi
    return 0
  fi
  for ((i = 0; i < ${#claimed_dirs[@]}; i++)); do
    if [[ "${claimed_dirs[$i]}" == "$dir" ]]; then
      skip_note "$kind" "$dir" "already claimed by ${claimed_kinds[$i]}"
      return 0
    fi
  done
  found="$(manifest_adapter "$manifest")"
  if [[ "$kind" == "desktop" ]]; then
    # A desktop rejection does not claim the directory, so a CLI rule that
    # names the same directory can still sync it with the adapter its place implies.
    if [[ -z "$found" ]]; then
      skip_note "$kind" "$dir" "no adapter recorded"
      return 0
    fi
    if [[ ! -f "$adapters_root/$found/adapter.json" ]]; then
      skip_note "$kind" "$dir" "unknown adapter $found"
      return 0
    fi
    adapter="$found"
  fi
  # A CLI rule keeps the adapter the installed manifest records, so sync never
  # turns one adapter's install into another's. A manifest that records no
  # adapter, or one this pack does not know, keeps the rule's adapter.
  if [[ "$kind" == "skills" && -n "$found" && "$found" != "$adapter" &&
    -f "$adapters_root/$found/adapter.json" ]]; then
    adapter="$found"
  fi
  # A store or plugin rule claims a directory before it judges it, so a
  # directory it rejects is never picked up again by a less specific rule.
  claimed_dirs+=("$dir")
  claimed_kinds+=("$kind")
  if [[ "$kind" == "plugin" || "$kind" == "store" ]]; then
    # Installs made before manifests recorded an adapter have none. Their
    # location says they are cursor installs, and the reinstall records it.
    if [[ -n "$found" && "$found" != "cursor" ]]; then
      skip_note "$kind" "$dir" "manifest adapter is $found, expected cursor"
      return 0
    fi
  fi
  if [[ "$kind" == "store" && ! -w "$dir" ]]; then
    skip_note "$kind" "$dir" "not writable"
    return 0
  fi
  raw_targets+=("$adapter:$dir")
  raw_kinds+=("$kind")
}

if [[ ${#raw_targets[@]} -eq 0 ]]; then
  if [[ -n "${CURSOR_AGENT_STORE:-}" ]]; then
    discover_target store cursor "$CURSOR_AGENT_STORE" 1
  else
    discover_target store cursor "/cursor/stores/user/skills" 0
  fi
  if [[ -n "${CURSOR_PLUGIN_DIR:-}" ]]; then
    discover_target plugin cursor "$CURSOR_PLUGIN_DIR/skills" 1
  else
    discover_target plugin cursor "${HOME:-}/.cursor/plugins/local/delivery/skills" 0
  fi
  if [[ -n "${DELIVERY_DESKTOP_SKILLS_DIR:-}" ]]; then
    discover_target desktop "" "$DELIVERY_DESKTOP_SKILLS_DIR" 1
  fi
  if [[ -n "${CURSOR_SKILLS_DIR:-}" ]]; then
    discover_target skills cursor "$CURSOR_SKILLS_DIR" 1
  else
    discover_target skills cursor "${HOME:-}/.cursor/skills" 0
  fi
  if [[ -n "${CLAUDE_SKILLS_DIR:-}" ]]; then
    discover_target skills claude-code "$CLAUDE_SKILLS_DIR" 1
  else
    discover_target skills claude-code "${HOME:-}/.claude/skills" 0
  fi
  codex_home="${CODEX_HOME:-${HOME:-}/.codex}"
  if [[ -n "${CODEX_SKILLS_DIR:-}" ]]; then
    discover_target skills codex "$CODEX_SKILLS_DIR" 1
  elif manifest_has_adapter "${HOME:-}/.agents/skills/_factory/runtime-manifest.json" "codex"; then
    discover_target skills codex "${HOME:-}/.agents/skills" 0
  elif manifest_has_adapter "${codex_home}/skills/_factory/runtime-manifest.json" "codex"; then
    discover_target skills codex "${codex_home}/skills" 0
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
target_kinds=()

for spec_index in "${!raw_targets[@]}"; do
  spec="${raw_targets[$spec_index]}"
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
  dir="$(normalize_dir "$dir")"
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
  target_kinds+=("${raw_kinds[$spec_index]}")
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

collect_provider_args() {
  provider_args=()
  local provider
  while IFS= read -r provider; do
    [[ -n "$provider" ]] || continue
    provider_args+=(--provider "$provider")
  done < <(target_providers_for "$1")
}

print_command() {
  printf '  '
  printf '%q ' "$@" | sed -e 's/ $//' -e 's/TEMPORARY_FOLDER/<temporary-folder>/g'
  printf '\n'
}

# A store may refuse folder renames and symbolic links, so install into a
# temporary folder, copy the result in place, then set the hook up against the
# store copy. The steps match adapters/cursor/install-store.sh, minus its
# default provider, so each store keeps the providers it already records.
store_scratch=""
verify_err_file=""
cleanup_store_scratch() {
  if [[ -n "$store_scratch" ]]; then
    rm -rf -- "$store_scratch"
    store_scratch=""
  fi
  if [[ -n "$verify_err_file" ]]; then
    rm -f -- "$verify_err_file"
    verify_err_file=""
  fi
}
trap cleanup_store_scratch EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install_store_target() {
  local adapter="$1" dir="$2" code=0 scratch
  shift 2
  scratch="$(mktemp -d)" || return 1
  store_scratch="$scratch"
  CURSOR_HOOKS_FILE="$scratch/hooks.json" \
    bash "$root/install.sh" --skills-dir "$scratch/skills" --adapter "$adapter" "$@" || code=$?
  if [[ "$code" -eq 0 ]]; then
    bun "$root/factory/scripts/store-sync.ts" "$scratch/skills" "$dir" || code=$?
  fi
  if [[ "$code" -eq 0 && -f "$adapters_root/$adapter/setup.sh" ]]; then
    DELIVERY_FACTORY_ROOT="$dir/_factory" bash "$adapters_root/$adapter/setup.sh" || code=$?
  fi
  cleanup_store_scratch
  return "$code"
}

# The steps match adapters/cursor/install-plugin.sh, minus its default provider.
install_plugin_target() {
  local adapter="$1" dir="$2"
  shift 2
  bash "$root/install.sh" --skills-dir "$dir" --adapter "$adapter" "$@" || return $?
  bun "$root/factory/scripts/cursor-plugin.ts" build "$(dirname "$dir")" "$dir/_factory" || return $?
}

install_target() {
  local adapter="$1" dir="$2" kind="$3"
  collect_provider_args "$dir"
  case "$kind" in
    store) install_store_target "$adapter" "$dir" "${provider_args[@]+"${provider_args[@]}"}" ;;
    plugin) install_plugin_target "$adapter" "$dir" "${provider_args[@]+"${provider_args[@]}"}" ;;
    *) bash "$root/install.sh" --skills-dir "$dir" --adapter "$adapter" "${provider_args[@]+"${provider_args[@]}"}" ;;
  esac
}

target_label() {
  if [[ "$3" == "skills" ]]; then
    printf '%s -> %s' "$1" "$2"
  else
    printf '%s (%s) -> %s' "$1" "$3" "$2"
  fi
}

if [[ "$dry_run" -eq 1 ]]; then
  for ((i = 0; i < total; i++)); do
    adapter="${target_adapters[$i]}"
    dir="${target_dirs[$i]}"
    kind="${target_kinds[$i]}"
    collect_provider_args "$dir"
    echo "[dry-run] $(target_label "$adapter" "$dir" "$kind")"
    case "$kind" in
      store)
        print_command env CURSOR_HOOKS_FILE=TEMPORARY_FOLDER/hooks.json bash "$root/install.sh" --skills-dir TEMPORARY_FOLDER/skills --adapter "$adapter" "${provider_args[@]+"${provider_args[@]}"}"
        print_command bun "$root/factory/scripts/store-sync.ts" TEMPORARY_FOLDER/skills "$dir"
        print_command env "DELIVERY_FACTORY_ROOT=$dir/_factory" bash "$adapters_root/$adapter/setup.sh"
        ;;
      plugin)
        print_command bash "$root/install.sh" --skills-dir "$dir" --adapter "$adapter" "${provider_args[@]+"${provider_args[@]}"}"
        print_command bun "$root/factory/scripts/cursor-plugin.ts" build "$(dirname "$dir")" "$dir/_factory"
        ;;
      *)
        print_command bash "$root/install.sh" --skills-dir "$dir" --adapter "$adapter" "${provider_args[@]+"${provider_args[@]}"}"
        ;;
    esac
  done
  echo "Dry run complete. No files were modified."
  exit 0
fi

install_codes=()
for ((i = 0; i < total; i++)); do
  adapter="${target_adapters[$i]}"
  dir="${target_dirs[$i]}"
  kind="${target_kinds[$i]}"
  echo "==> Syncing $(target_label "$adapter" "$dir" "$kind")"
  if install_target "$adapter" "$dir" "$kind"; then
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
    const { hostProfile, loadRuntimeManifest } = await import(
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
    let hooks = "verified";
    if (!guardCheck.ok) {
      if (
        guardCheck.readOnlyInstall === true &&
        runtime !== null &&
        hostProfile(runtime) === "read-only"
      ) {
        hooks = "read-only";
      } else {
        problems.push(`hooks verification failed: ${guardCheck.detail}`);
      }
    }

    if (problems.length > 0) {
      console.error(problems.join("; "));
      process.exit(1);
    }
    console.log(hooks);
  ' "$root" "$expected_adapter" "$skills_dir" "$constitution_hash"
}

echo ""
echo "Post-sync verification:"
failures=0
verify_err_file="$(mktemp)" || {
  echo "Sync failed: could not create a scratch file for verification." >&2
  exit 1
}
for ((i = 0; i < total; i++)); do
  adapter="${target_adapters[$i]}"
  dir="${target_dirs[$i]}"
  code="${install_codes[$i]}"
  if [[ "$code" -ne 0 ]]; then
    echo "  ✗ $adapter ($dir) — install or hook setup failed (exit $code)"
    failures=$((failures + 1))
    continue
  fi
  if verify_hooks="$(verify_target "$adapter" "$dir" 2>"$verify_err_file")"; then
    echo "  ✓ $adapter ($dir) - adapter=$adapter, constitution=$constitution_hash, hooks=$verify_hooks"
  else
    echo "  ✗ $adapter ($dir) - $(cat "$verify_err_file")"
    failures=$((failures + 1))
  fi
done

if [[ "$failures" -gt 0 ]]; then
  echo "Sync failed: $failures/$total target(s) failed install or verification." >&2
  exit 1
fi

echo "Synced $total/$total targets from commit $commit with constitution $constitution_hash."
