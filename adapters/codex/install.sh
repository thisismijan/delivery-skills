#!/usr/bin/env bash
# Compatibility wrapper: install the generic pack into the Codex skills path.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dest="${CODEX_SKILLS_DIR:-$HOME/.agents/skills}"
bash "$root/install.sh" --skills-dir "$dest" --adapter codex --provider gitlab "$@"
echo "Codex skills -> $dest"
