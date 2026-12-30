#!/usr/bin/env bash
# Build the native read-only matcher, never grant it privileges.
set -euo pipefail
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$root/modules/bin"
cc -std=c17 -Wall -Wextra -Werror -O2 "$root/desktop/native/macos-owned-argv.test.c" -o "$tmp/parser-tests"
"$tmp/parser-tests"
cc -std=c17 -D_DARWIN_C_SOURCE -Wall -Wextra -Werror -O2 -fstack-protector-strong \
 "$root/desktop/native/verify-owned-process-macos.c" -lproc -o "$tmp/omh-verify-owned-process"
test "$(lipo -archs "$tmp/omh-verify-owned-process")" = arm64
install -m 0755 "$tmp/omh-verify-owned-process" "$root/modules/bin/omh-verify-owned-process"
