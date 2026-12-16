#!/usr/bin/env bash
# Runs from the root installer when an install fails after setup. It puts the
# local Code hook file and the native agents folder back as they were before
# setup changed them. It never removes a folder or a file it did not create.
set -euo pipefail

scratch="${DELIVERY_INSTALL_SCRATCH:-}"
[[ -n "$scratch" ]] || exit 0

if [[ -f "$scratch/hooks-target" && -f "$scratch/hooks-before" ]]; then
  target="$(cat "$scratch/hooks-target")"
  restored="$(mktemp "$target.delivery-rollback.XXXXXX")"
  cp -p "$scratch/hooks-before" "$restored"
  mv -f "$restored" "$target"
  echo "Restored the local Code hook file after a failed install: $target" >&2
fi

if [[ -f "$scratch/agents-dir" ]]; then
  agents_dir="$(cat "$scratch/agents-dir")"
  if [[ -d "$agents_dir" && ! -L "$agents_dir" ]]; then
    # Setup refuses to overwrite a file the pack did not install, so any
    # top-level file that is not in the saved copy was written by this install.
    while IFS= read -r -d '' path; do
      name="${path##*/}"
      if [[ ! -e "$scratch/agents-before/$name" && ! -L "$scratch/agents-before/$name" ]]; then
        rm -f -- "$path"
      fi
    done < <(find "$agents_dir" -mindepth 1 -maxdepth 1 -type f -print0)
    if [[ -f "$scratch/agents-existed" ]]; then
      cp -R -p -f "$scratch/agents-before/." "$agents_dir/"
    else
      rmdir "$agents_dir" 2>/dev/null || true
    fi
    echo "Restored the native agents folder after a failed install: $agents_dir" >&2
  fi
fi
