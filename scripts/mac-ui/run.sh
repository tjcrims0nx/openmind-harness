#!/bin/bash
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
test "$(stat -f %Su /dev/console)" = "$(id -un)"
test "$GITHUB_ACTIONS" = true
test "$OMH_RUNNER_KIND" = github-hosted
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
if ! { test "${ImageVersion:-}" = '20261215.0602.1' &&
       test "$(sw_vers -buildVersion)" = '24H241' &&
       test "$(xcodebuild -version)" = $'Xcode 16.4\nBuild version 16F6'; }; then
  echo 'Qualified macOS receipt runner mismatch; native test not started'
  exit 1
fi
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

# Test-only control fixture; strict CA+leaf pins, never imported into a trust store.
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]]
[[ "$OMH_DESKTOP_PACKAGE_SHA256" =~ ^[a-f0-9]{64}$ ]]
printf '%s\n%s\n' "$GITHUB_SHA" "$OMH_DESKTOP_PACKAGE_SHA256" > control-context
cat > control-ca.ext <<'EXT'
[req]
distinguished_name=dn
prompt=no
x509_extensions=ca
[dn]
CN=OMH fixture test CA
[ca]
basicConstraints=critical,CA:true,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
EXT
cat > control-leaf.ext <<'EXT'
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EXT
openssl="$(brew --prefix openssl@3)/bin/openssl"
{
  "$openssl" req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -config control-ca.ext -keyout control-ca.key -out control-ca.pem
  "$openssl" req -new -newkey rsa:2048 -nodes -sha256 -subj /CN=127.0.0.1 -keyout control-leaf.key -out control-leaf.csr
  "$openssl" x509 -req -sha256 -days 1 -in control-leaf.csr -CA control-ca.pem -CAkey control-ca.key -CAcreateserial -extfile control-leaf.ext -out control-leaf.pem
  "$openssl" verify -CAfile control-ca.pem -purpose sslserver -verify_ip 127.0.0.1 control-leaf.pem
  "$openssl" x509 -in control-ca.pem -outform DER -out control-ca.der
  "$openssl" x509 -in control-leaf.pem -outform DER -out control-leaf.der
} > control-cert.log 2>&1 || { echo 'Control fixture certificate generation failed'; exit 1; }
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
test ! -e key.pem && test ! -e control-ca.key && test ! -e control-leaf.key
xcodebuild test -project NativeUI.xcodeproj -scheme NativeUI -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO -only-testing:NativeUI/NativeUI/testInstalledCoding -derivedDataPath "$root/build" -resultBundlePath "$root/test.xcresult" > "$root/xcode.log" 2>&1 || { grep -E 'error:|TEST FAILED' "$root/xcode.log" | head -10; exit 1; }
# Exact passing XCTest attribution and its signed final transcript, runner-local only.
xcrun xcresulttool get test-results summary --path "$root/test.xcresult" > summary.json 2>/dev/null
xcrun xcresulttool get test-results tests --path "$root/test.xcresult" > tests.json 2>/dev/null
test_id="$(python3 "$src/receipt-result.py" "$root" test-id)"
test -n "$test_id"
xcrun xcresulttool export attachments --path "$root/test.xcresult" --test-id "$test_id" --output-path "$root/attachments" > export.log 2>&1 || { echo 'Native XCTest final transcript export failed'; exit 1; }
python3 "$src/receipt-result.py" "$root" export
test -s final-evidence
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
