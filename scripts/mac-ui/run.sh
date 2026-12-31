#!/bin/bash
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
test "$(stat -f %Su /dev/console)" = "$(id -un)"
test "$GITHUB_ACTIONS" = true
test "$OMH_RUNNER_KIND" = github-hosted
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
xcodebuild -version
src="$PWD/scripts/mac-ui"
root=$(mktemp -d "$RUNNER_TEMP/omh-native.XXXXXXXX")
bundle="${OMH_TEST_APP%/Contents/MacOS/*}"
test "$bundle" != "$OMH_TEST_APP"
test -x "$OMH_TEST_APP"
test "$(basename "$bundle")" = 'OpenMind Harness.app'
shopt -s nullglob
packages=(dist/desktop/OMH-Desktop-*-mac-arm64.dmg)
test "${#packages[@]}" = 1
echo "$OMH_DESKTOP_PACKAGE_SHA256  ${packages[0]}" | shasum -a 256 -c -
mkdir "$root/mount"
hdiutil attach -readonly -nobrowse -mountpoint "$root/mount" "${packages[0]}"
trap 'hdiutil detach "$root/mount"' EXIT
original="$root/mount/OpenMind Harness.app"
diff -qr "$original" "$bundle"
codesign --verify --deep --strict "$bundle"
(cd "$original" && shasum -a 256 "Contents/MacOS/$(basename "$OMH_TEST_APP")" Contents/Resources/app.asar) > "$root/hashes"
(cd "$bundle" && shasum -a 256 -c "$root/hashes")
hdiutil detach "$root/mount"
trap - EXIT
cd "$root"
printf '%s' "$bundle" > bundle
printf 'const uiProof739 = 1;\n// excludedCanary724' > main.ts
shasum -a 256 main.ts > original.sha
cp "$src/NativeUI.swift" .
ruby "$src/project.rb"
# Only the synthetic receiver gets this private key. No keychain changes.
"$(brew --prefix openssl@3)/bin/openssl" req -x509 -nodes -newkey rsa:2048 -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout key.pem -out cert.pem
node "$src/provider.cjs" "$root" &
receiver=$!
cleanup_receiver() {
  local status=$? marker
  for marker in approve catalog send replied invalid ui-complete; do
    if test -e "$marker"; then echo "UI milestone $marker=1"; else echo "UI milestone $marker=0"; fi
  done
  touch finish
  wait "$receiver" || true
  exit "$status"
}
trap cleanup_receiver EXIT
for i in {1..100}; do if test -s endpoint; then break; fi; sleep .1; done
test -s endpoint
xcodebuild test -project NativeUI.xcodeproj -scheme NativeUI -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO -derivedDataPath "$root/build" -resultBundlePath "$root/test.xcresult" > "$root/xcode.log" 2>&1 || { grep -E 'error:|TEST FAILED' "$root/xcode.log" | head -10; exit 1; }
test -s ui-complete
test -s replied
test ! -e invalid
touch finish
wait "$receiver"
trap - EXIT
shasum -a 256 -c original.sha
test -d profile
test ! -e profile/chat-checkpoint.v1
python3 - <<'PY'
from pathlib import Path
for d in ['profile','workspace','state','config']:
 for p in Path(d).rglob('*'):
  if p.is_symlink() or not p.is_file(): continue
  data=p.read_bytes()
  for token in ['uiProof739','excludedCanary724','UIReply837','syntheticMacOnly0123456789']:
   for encoding in ['utf8','utf-16le']:
    if token.encode(encoding) in data: raise SystemExit('Persistence canary detected')
PY
(cd "$bundle" && shasum -a 256 -c "$root/hashes")
codesign --verify --deep --strict "$bundle"
printf 'Native UI synthetic pass commit=%s dmg=%s\n' "$GITHUB_SHA" "$OMH_DESKTOP_PACKAGE_SHA256"
cat hashes
