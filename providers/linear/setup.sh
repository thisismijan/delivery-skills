#!/usr/bin/env bash
# Optional Linear tracker provider: install the normalized linear-tracker adapter.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bin_dir="${DELIVERY_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin_dir"
cp "$here/linear-tracker.ts" "$bin_dir/linear-tracker"
chmod 0755 "$bin_dir/linear-tracker"
echo "Tracker tools -> $bin_dir"
