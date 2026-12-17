#!/usr/bin/env bash
# Compatibility wrapper: install the generic pack into the Codex skills path.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dest="${CODEX_SKILLS_DIR:-$HOME/.agents/skills}"
has_provider=0
for arg in "$@"; do
  if [[ "$arg" == "--provider" || "$arg" == --provider=* ]]; then
    has_provider=1
    break
  fi
done
bash "$root/install.sh" --skills-dir "$dest" --adapter codex "$@"
echo "Codex skills -> $dest"
if [[ "$has_provider" -eq 0 ]]; then
  echo "Optional remote providers: rerun with --provider github, --provider gitlab, or --provider jira"
fi
