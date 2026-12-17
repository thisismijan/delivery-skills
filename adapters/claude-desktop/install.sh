#!/usr/bin/env bash
# Install the generic pack for Claude Desktop. No CLI daemon, no preload.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dest="${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}"
has_provider=0
for arg in "$@"; do
  if [[ "$arg" == "--provider" || "$arg" == --provider=* ]]; then
    has_provider=1
    break
  fi
done
bash "$root/install.sh" --skills-dir "$dest" --adapter claude-desktop "$@"
echo "Claude Desktop skills -> $dest"
if [[ "$has_provider" -eq 0 ]]; then
  echo "Optional remote providers: rerun with --provider github, --provider gitlab, or --provider jira"
fi
