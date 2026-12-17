#!/usr/bin/env bash
# Optional Datadog observability provider: install the read-only datadog-signals adapter.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bin_dir="${DELIVERY_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin_dir"
cp "$here/datadog-signals.ts" "$bin_dir/datadog-signals"
chmod 0755 "$bin_dir/datadog-signals"
echo "Observability tools -> $bin_dir"
