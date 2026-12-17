#!/usr/bin/env bash
# Optional Sentry observability provider: install the read-only sentry-signals adapter.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bin_dir="${DELIVERY_BIN_DIR:-$HOME/.local/bin}"
mkdir -p "$bin_dir"
cp "$here/sentry-signals.ts" "$bin_dir/sentry-signals"
chmod 0755 "$bin_dir/sentry-signals"
echo "Observability tools -> $bin_dir"
