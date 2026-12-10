#!/usr/bin/env bash
# Native OMH source installer. Run from a trusted repository checkout.
set -euo pipefail
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "--no-launch" ) ]]; then
    echo "Usage: bash linux-setup.sh [--no-launch]" >&2
    exit 1
fi
ROOT="$(cd "$(dirname "$0")" && pwd)"
command -v node >/dev/null || { echo "Install Node.js 22+ before running setup." >&2; exit 1; }
node -e 'if (+process.versions.node.split(".")[0]<22) process.exit(1)'
[[ -f "$ROOT/scripts/install-native-runtime.mjs" ]] || { echo "A complete OMH checkout is required." >&2; exit 1; }
if [[ ! -f "$ROOT/frontend-next/dist/index.html" ]]; then
    (cd "$ROOT/frontend-next" && npm install --no-audit --no-fund && npm run build) >&2
fi
INSTALL="$(node "$ROOT/scripts/install-native-runtime.mjs")"
node "$ROOT/scripts/install-native-runtime.mjs" --check >/dev/null
echo "Native OMH installed: $INSTALL"
if [[ "$#" -eq 0 ]]; then
    exec node "$INSTALL/scripts/omh-dashboard.mjs"
fi
