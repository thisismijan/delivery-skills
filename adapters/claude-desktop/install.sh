#!/usr/bin/env bash
# Install the generic pack for Claude Desktop. No CLI daemon, no preload.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dest="${DELIVERY_DESKTOP_SKILLS_DIR:-$HOME/.claude/skills}"
bash "$root/install.sh" --skills-dir "$dest" --adapter claude-desktop --provider gitlab "$@"
echo "Claude Desktop skills -> $dest"
