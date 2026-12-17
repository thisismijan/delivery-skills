#!/usr/bin/env bash
# Install generic delivery skills and runtime into an explicit skills directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
adapters_root="${DELIVERY_ADAPTERS_DIR:-$root/adapters}"
providers_root="${DELIVERY_PROVIDERS_DIR:-$root/providers}"
skills_dir=""
adapter=""
providers=()

list_dirs() {
  local dir="$1"
  local names=()
  local entry
  shopt -s nullglob
  for entry in "$dir"/*/; do
    names+=("$(basename "$entry")")
  done
  shopt -u nullglob
  printf '%s' "${names[*]}"
}

usage() {
  local dest="${1:-stderr}"
  local message
  message="$(cat <<EOF
usage: $0 --skills-dir <path> [--adapter <name>] [--provider <name>]...
       --help

--provider may be repeated. Later selections overlay per capability.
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
    --skills-dir)
      [[ $# -ge 2 ]] || usage
      skills_dir="$2"
      shift 2
      ;;
    --adapter)
      [[ $# -ge 2 ]] || usage
      adapter="$2"
      [[ "$adapter" =~ ^[a-z0-9][a-z0-9-]*$ ]] || {
        echo "invalid adapter name: $adapter" >&2
        exit 2
      }
      shift 2
      ;;
    --provider)
      [[ $# -ge 2 ]] || usage
      providers+=("$2")
      shift 2
      ;;
    --help|-h)
      usage stdout
      ;;
    --cursor|--claude|--codex|--store|--all)
      echo "named host flags live in adapters/compat.sh; pass --skills-dir" >&2
      usage
      ;;
    *)
      usage
      ;;
  esac
done

[[ -n "$skills_dir" ]] || usage
if [[ -n "$adapter" && ! -d "$adapters_root/$adapter" ]]; then
  echo "unknown adapter: $adapter" >&2
  exit 2
fi
for provider in "${providers[@]+"${providers[@]}"}"; do
  if [[ ! -d "$providers_root/$provider" ]]; then
    echo "unknown provider: $provider" >&2
    exit 2
  fi
done

if [[ "$skills_dir" != /* ]]; then
  skills_dir="$(pwd)/$skills_dir"
fi
skills_dir="${skills_dir%/}"
parent="$(dirname -- "$skills_dir")"

if [[ -e "$skills_dir" ]]; then
  if [[ ! -d "$skills_dir" ]]; then
    echo "destination is not writable: $skills_dir" >&2
    exit 1
  fi
  if [[ ! -w "$skills_dir" ]] || ! touch "$skills_dir/.delivery-write-probe" 2>/dev/null; then
    echo "destination is not writable: $skills_dir" >&2
    exit 1
  fi
  rm -f -- "$skills_dir/.delivery-write-probe"
else
  if [[ ! -d "$parent" ]]; then
    if ! mkdir -p "$parent" 2>/dev/null; then
      echo "destination is not writable: $skills_dir" >&2
      exit 1
    fi
  elif [[ ! -w "$parent" ]]; then
    echo "destination is not writable: $skills_dir" >&2
    exit 1
  fi
fi

expected_bun=""
while IFS= read -r line; do
  case "$line" in
    *'"packageManager": "bun@'*)
      expected_bun="${line#*bun@}"
      expected_bun="${expected_bun%%\"*}"
      break
      ;;
  esac
done < "$root/factory/package.json"
bun_install_cmd="curl -fsSL https://bun.sh/install | bash -s \"bun-v${expected_bun}\""

is_compatible_bun() {
  local min="$1" found="$2"
  local semver_re='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
  [[ "$min" =~ $semver_re ]] || return 1
  local min_maj="${BASH_REMATCH[1]}" min_min="${BASH_REMATCH[2]}" min_pat="${BASH_REMATCH[3]}"
  [[ "$found" =~ $semver_re ]] || return 1
  local cur_maj="${BASH_REMATCH[1]}" cur_min="${BASH_REMATCH[2]}" cur_pat="${BASH_REMATCH[3]}"
  (( cur_maj == min_maj )) || return 1
  if (( cur_min != min_min )); then
    (( cur_min > min_min ))
    return $?
  fi
  (( cur_pat >= min_pat ))
}

if [[ -z "${DELIVERY_INSTALL_SKIP_BUN:-}" ]]; then
  if ! command -v bun >/dev/null 2>&1; then
    echo "Bun ${expected_bun} is required before install." >&2
    echo "Install the pinned runtime:" >&2
    echo "  ${bun_install_cmd}" >&2
    echo "Then restart the shell and confirm: bun --version" >&2
    exit 1
  fi
  found_bun="$(bun --version)"
  if ! is_compatible_bun "$expected_bun" "$found_bun"; then
    echo "Compatible Bun runtime is >=${expected_bun} (same major); found ${found_bun}." >&2
    echo "Install the pinned runtime:" >&2
    echo "  ${bun_install_cmd}" >&2
    echo "If an older bun is earlier on PATH, put ~/.bun/bin first or uninstall that package." >&2
    exit 1
  fi
  bun_install_lock="$root/factory/.delivery-bun-install.lock"
  bun_install_lock_acquired=0
  release_bun_install_lock() {
    if [[ "$bun_install_lock_acquired" -eq 1 ]]; then
      rmdir "$bun_install_lock" 2>/dev/null || true
      bun_install_lock_acquired=0
    fi
  }
  trap release_bun_install_lock EXIT
  for _ in {1..300}; do
    if mkdir "$bun_install_lock" 2>/dev/null; then
      bun_install_lock_acquired=1
      break
    fi
    sleep 0.1
  done
  if [[ "$bun_install_lock_acquired" -ne 1 ]]; then
    echo "Another delivery install is still preparing Bun dependencies; retry after it finishes." >&2
    exit 1
  fi
  (cd "$root/factory" && bun install --frozen-lockfile)
fi

copy_unmanaged() {
  local src="$1" dest="$2"
  local old_manifest="$src/.delivery-managed"
  local item name
  [[ -d "$src" ]] || return 0
  for item in "$src"/*; do
    [[ -e "$item" ]] || continue
    name="$(basename "$item")"
    if [[ -e "$dest/$name" || -L "$dest/$name" ]]; then
      continue
    fi
    if [[ -f "$old_manifest" ]] && grep -Fxq "$name" "$old_manifest"; then
      continue
    fi
    cp -R "$item" "$dest/$name"
  done
}

preserve_state() {
  local src="$1" dest="$2"
  local state
  for state in runs candidates versions; do
    if [[ -e "$src/$state" ]]; then
      rm -rf -- "$dest/$state"
      cp -R "$src/$state" "$dest/$state"
    fi
  done
}

copy_factory() {
  local dest="$1"
  mkdir -p "$dest"
  local item name
  for item in "$root/factory"/* "$root/factory"/.[!.]*; do
    [[ -e "$item" ]] || continue
    name="$(basename "$item")"
    case "$name" in
      node_modules|evaluations|.delivery-bun-install.lock|.review|.|..) continue ;;
    esac
    rm -rf -- "$dest/$name"
    cp -R "$item" "$dest/$name"
  done
  rm -rf -- "$dest/scripts/fixtures"
  local sub
  for sub in scripts bin lib; do
    if [[ -d "$dest/$sub" ]]; then
      find "$dest/$sub" -type f -name '*.test.ts' -delete
    fi
  done
  if [[ -z "${DELIVERY_INSTALL_SKIP_BUN:-}" ]]; then
    copy_runtime_modules "$root/factory" "$dest"
  fi
}

# The installed runtime imports libraries only: copy the production dependency
# closure from the checkout's node_modules, never development tools, so the
# install works offline. node_modules/.bin holds symbolic links, and some skill
# stores refuse links.
copy_runtime_modules() {
  local src="$1" dest="$2" package
  mkdir -p "$dest/node_modules"
  while IFS= read -r package; do
    [[ -n "$package" ]] || continue
    mkdir -p "$(dirname -- "$dest/node_modules/$package")"
    cp -R "$src/node_modules/$package" "$dest/node_modules/$package"
  done < <(bun -e '
    const { existsSync, readFileSync } = require("node:fs");
    const { join } = require("node:path");
    const modules = join(process.argv[1], "node_modules");
    const read = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const names = (pkg) => [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ];
    const seen = new Set();
    const queue = names(read(process.argv[1]));
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      const dir = join(modules, name);
      if (!existsSync(join(dir, "package.json"))) continue;
      seen.add(name);
      queue.push(...names(read(dir)));
    }
    console.log([...seen].sort().join("\n"));
  ' "$src")
  rm -rf -- "$dest/node_modules/.bin"
}

staging=""
backup=""
activated=0
adapter_runtime=""
provider_runtime=""
composed_runtime=""
install_scratch=""
shim_backup=""
shim_installed=0
bin_dir="${DELIVERY_BIN_DIR:-$HOME/.local/bin}"
shim_path="$bin_dir/delivery"
cleanup() {
  if declare -F release_bun_install_lock >/dev/null 2>&1; then
    release_bun_install_lock
  fi
  if [[ -n "$staging" && -d "$staging" ]]; then
    rm -rf -- "$staging"
  fi
  rm -f -- "$adapter_runtime" "$provider_runtime" "$composed_runtime"
  if [[ "$shim_installed" -eq 1 ]]; then
    if [[ -n "$shim_backup" && -e "$shim_backup" ]]; then
      mv "$shim_backup" "$shim_path" 2>/dev/null || true
    else
      rm -f -- "$shim_path" 2>/dev/null || true
    fi
  elif [[ -n "$shim_backup" && -e "$shim_backup" ]]; then
    rm -f -- "$shim_backup" 2>/dev/null || true
  fi
  if [[ "$activated" -eq 1 && -n "$install_scratch" ]]; then
    if ! bash "$adapters_root/$adapter/rollback.sh"; then
      echo "warning: the $adapter rollback did not finish; its saved copies are kept at: $install_scratch" >&2
      install_scratch=""
    fi
  fi
  if [[ -n "$install_scratch" ]]; then
    rm -rf -- "$install_scratch"
  fi
  if [[ "$activated" -eq 1 ]]; then
    rm -rf -- "$skills_dir" 2>/dev/null || true
  fi
  if [[ -n "$backup" && -e "$backup" ]]; then
    if [[ -e "$skills_dir" || -L "$skills_dir" ]] ||
      ! mv "$backup" "$skills_dir" 2>/dev/null; then
      echo "could not restore the previous skills directory; it is kept at: $backup" >&2
    fi
  fi
}
trap cleanup EXIT

staging="$(mktemp -d "$parent/.delivery-install.XXXXXX")"
managed="$staging/.delivery-managed"
: >"$managed"

for skill in "$root/skills"/*; do
  [[ -e "$skill" ]] || continue
  name="$(basename "$skill")"
  cp -R "$skill" "$staging/$name"
  : >"$staging/$name/.delivery-managed"
  for item in "$skill"/*; do
    [[ -e "$item" ]] || continue
    printf '%s\n' "$(basename "$item")" >>"$staging/$name/.delivery-managed"
  done
  if [[ -d "$skills_dir/$name" ]]; then
    preserve_state "$skills_dir/$name" "$staging/$name"
    copy_unmanaged "$skills_dir/$name" "$staging/$name"
  fi
  printf '%s\n' "$name" >>"$managed"
done

copy_factory "$staging/_factory"
if declare -F release_bun_install_lock >/dev/null 2>&1; then
  release_bun_install_lock
fi
if [[ -n "${DELIVERY_INSTALL_SKIP_BUN:-}" ]]; then
  cp "$root/factory/default-runtime-manifest.json" \
    "$staging/_factory/runtime-manifest.json"
else
  bun "$root/factory/scripts/runtime-manifest.ts" default --process \
    >"$staging/_factory/runtime-manifest.json"
fi
prior_manifest="$skills_dir/_factory/runtime-manifest.json"
if [[ -f "$prior_manifest" ]] &&
  grep -Eq '"profile"[[:space:]]*:[[:space:]]*"read-only"' "$prior_manifest"; then
  profile_manifest="$(mktemp "$staging/_factory/.profile-manifest.XXXXXX")"
  awk '{ print } /^  "version": 1,$/ && !done { print "  \"profile\": \"read-only\","; done = 1 }' \
    "$staging/_factory/runtime-manifest.json" >"$profile_manifest"
  if ! grep -q '"profile": "read-only"' "$profile_manifest"; then
    rm -f "$profile_manifest"
    echo "Cannot keep the read-only profile declaration in the new runtime manifest" >&2
    exit 1
  fi
  mv "$profile_manifest" "$staging/_factory/runtime-manifest.json"
  echo "Kept the read-only profile declaration from the installed runtime manifest"
fi
printf '%s\n' "_factory" >>"$managed"
copy_unmanaged "$skills_dir" "$staging"

if [[ -e "$skills_dir" ]]; then
  backup="$(mktemp -d "$parent/.delivery-backup.XXXXXX")"
  rm -rf -- "$backup"
  mv "$skills_dir" "$backup"
fi
mv "$staging" "$skills_dir"
staging=""
activated=1

if [[ -n "$backup" && -f "$backup/_factory/runtime-manifest.json" ]]; then
  export DELIVERY_PRIOR_RUNTIME_MANIFEST="$backup/_factory/runtime-manifest.json"
else
  unset DELIVERY_PRIOR_RUNTIME_MANIFEST
fi
if [[ -n "$adapter" || ${#providers[@]} -gt 0 ]]; then
  export DELIVERY_SKILLS_DIR="$skills_dir"
  export DELIVERY_FACTORY_ROOT="$skills_dir/_factory"
  export DELIVERY_PACK_ROOT="$root"
fi
if [[ -n "$adapter" && -f "$adapters_root/$adapter/rollback.sh" ]]; then
  install_scratch="$(mktemp -d "$parent/.delivery-scratch.XXXXXX")"
  export DELIVERY_INSTALL_SCRATCH="$install_scratch"
fi
if [[ -n "$adapter" ]]; then
  if [[ -f "$adapters_root/$adapter/setup.sh" ]]; then
    bash "$adapters_root/$adapter/setup.sh"
  fi
  adapter_runtime="$(mktemp "$parent/.delivery-adapter-runtime.XXXXXX")"
  adapter_args=(
    runtime
    "$adapters_root/$adapter/adapter.json"
  )
  if [[ -f "$skills_dir/_factory/.mutation-guard-enforced" ]]; then
    adapter_args+=("$skills_dir/_factory/.mutation-guard-enforced")
  fi
  bun "$root/factory/scripts/adapter-contract.ts" "${adapter_args[@]}" \
    >"$adapter_runtime"
  composed_runtime="$(mktemp "$parent/.delivery-runtime.XXXXXX")"
  bun "$root/factory/scripts/runtime-manifest.ts" overlay \
    "$skills_dir/_factory/runtime-manifest.json" \
    "$adapter_runtime" \
    >"$composed_runtime"
  mv "$composed_runtime" "$skills_dir/_factory/runtime-manifest.json"
  rm -f "$adapter_runtime"
  adapter_runtime=""
  composed_runtime=""
  echo "Adapter $adapter applied"
fi
for provider in "${providers[@]+"${providers[@]}"}"; do
  bun "$root/factory/scripts/provider-contract.ts" persist \
    "$providers_root/$provider/provider.json" \
    "$skills_dir/_factory/providers/$provider.json"
  if [[ -f "$providers_root/$provider/setup.sh" ]]; then
    bash "$providers_root/$provider/setup.sh"
  fi
  provider_runtime="$(mktemp "$parent/.delivery-provider-runtime.XXXXXX")"
  bun "$root/factory/scripts/provider-contract.ts" runtime \
    "$providers_root/$provider/provider.json" \
    "${DELIVERY_BIN_DIR:-$HOME/.local/bin}" \
    >"$provider_runtime"
  composed_runtime="$(mktemp "$parent/.delivery-runtime.XXXXXX")"
  bun "$root/factory/scripts/runtime-manifest.ts" overlay \
    "$skills_dir/_factory/runtime-manifest.json" \
    "$provider_runtime" \
    >"$composed_runtime"
  mv "$composed_runtime" "$skills_dir/_factory/runtime-manifest.json"
  rm -f "$provider_runtime"
  provider_runtime=""
  composed_runtime=""
  bun "$root/factory/scripts/provider-contract.ts" status \
    "$providers_root/$provider/provider.json" \
    "$bin_dir"
done

install_delivery_shim() {
  local target_dir="$1"
  local target_path="$target_dir/delivery"
  local factory_path="$skills_dir/_factory"
  local escaped_factory tmp_shim
  mkdir -p "$target_dir"
  if [[ -e "$target_path" || -L "$target_path" ]]; then
    shim_backup="$(mktemp "$target_dir/.delivery-shim-backup.XXXXXX")"
    cp -P "$target_path" "$shim_backup"
  fi
  escaped_factory="$(printf '%s' "$factory_path" | sed "s/'/'\\\\''/g")"
  tmp_shim="$(mktemp "$target_dir/.delivery-shim.XXXXXX")"
  cat >"$tmp_shim" <<EOF
#!/usr/bin/env sh
set -eu
default_factory='${escaped_factory}'
factory_root="\${DELIVERY_FACTORY_ROOT:-\$default_factory}"
export DELIVERY_FACTORY_ROOT="\$factory_root"
if command -v bun >/dev/null 2>&1; then
  exec bun "\$factory_root/bin/delivery.ts" "\$@"
elif [ -x "\${HOME:-}/.bun/bin/bun" ]; then
  exec "\${HOME}/.bun/bin/bun" "\$factory_root/bin/delivery.ts" "\$@"
else
  echo "bun is required on PATH to run delivery" >&2
  exit 1
fi
EOF
  chmod 755 "$tmp_shim"
  mv "$tmp_shim" "$target_path"
  shim_installed=1
}

install_delivery_shim "$bin_dir"

activated=0
shim_installed=0
trap - EXIT
if [[ -n "$shim_backup" && -e "$shim_backup" ]]; then
  rm -f -- "$shim_backup" 2>/dev/null || true
  shim_backup=""
fi
if [[ -n "$install_scratch" ]]; then
  rm -rf -- "$install_scratch"
  install_scratch=""
fi
if [[ -n "$backup" ]]; then
  if ! rm -rf -- "$backup" 2>/dev/null; then
    echo "warning: could not remove the previous skills directory backup: $backup" >&2
  fi
  backup=""
fi

echo "Skills -> $skills_dir"
echo "Runtime -> $skills_dir/_factory"
echo "CLI -> $shim_path"
echo "Reload the host session so the installed skills are picked up."
echo "Factory root: $skills_dir/_factory"
echo "From the target git repository, run: delivery doctor"
echo "From the target git repository, run: bun \"$skills_dir/_factory/scripts/doctor.ts\""
