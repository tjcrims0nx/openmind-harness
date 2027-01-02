#!/bin/bash
# Standalone AppKit selection calibration; never launch the Harness or a provider.
set -euo pipefail
umask 077
export PYTHONDONTWRITEBYTECODE=1
fail() { printf 'SELECTION_QUALIFICATION_ONLY: %s\n' "$1"; exit 1; }
test "${OMH_SELECTION_QUALIFICATION_ONLY:-}" = 1 || fail 'scope mismatch'
test "${GITHUB_ACTIONS:-}" = true || fail 'runner mismatch'
test "${GITHUB_EVENT_NAME:-}" = workflow_dispatch || fail 'trigger mismatch'
test "${GITHUB_RUN_ATTEMPT:-}" = 1 || fail 'attempt mismatch'
test "${OMH_RUNNER_KIND:-}" = github-hosted || fail 'runner mismatch'
test "${OMH_REPOSITORY_PRIVATE:-}" = false || fail 'repository scope mismatch'
test "${GITHUB_REPOSITORY:-}" = tjcrims0nx/openmind-harness || fail 'repository mismatch'
test "${GITHUB_SHA:-}" = "$(git rev-parse HEAD)" || fail 'commit mismatch'
test "$(uname -s)" = Darwin && test "$(uname -m)" = arm64 || fail 'platform mismatch'
test "$(stat -f %Su /dev/console)" = "$(id -un)" || fail 'interactive runner unavailable'
test "${ImageVersion:-}" = 20261215.0602.1 || fail 'runner image mismatch'
test "$(sw_vers -buildVersion)" = 24H241 || fail 'OS build mismatch'
test "$(xcodebuild -version 2>/dev/null)" = $'Xcode 16.4\nBuild version 16F6' || fail 'Xcode build mismatch'
src="$PWD/scripts/mac-ui"
{
  printf '%s\n' \
    "a2bcc027ae1761bdb4f723a3ec60a3edfc44799d42c7ad93eff4611bdd45b32b  $src/project.rb" \
    "0c09bf6f8779cba9fb710200d74b99a5421945ac4ac42cd17b5e7cae48730793  $src/selection-qualification-app.swift" \
    "f0ee3d0e1710ca2d6b0813bf62bf744f07ff86e777248ce4afeb08904abf1e44  $src/selection-qualification-ui.swift" \
    "b9f1eebc639253f692efe9d250730ccf3409b66e87f04b92767c39935917fe79  $src/selection-qualification-result.py" \
    "502fd4b03b4009a55c6233388afde866a0739c3354f835cfbd2b9efccc8aada1  $src/selection-qualification-result.test.py" | shasum -a 256 -c -
} >/dev/null 2>&1 || fail 'source pin mismatch'
base="$(cd "$RUNNER_TEMP" 2>/dev/null && pwd -P)" || fail 'scratch unavailable'
root="$(mktemp -d "$base/omh-selection.XXXXXXXX" 2>/dev/null)" || fail 'scratch unavailable'
case "$root" in "$base"/omh-selection.????????) ;; *) fail 'scratch mismatch';; esac
test ! -L "$root" || fail 'scratch mismatch'
owner="$root/SelectionQualification.app/Contents/MacOS/SelectionQualification"
cleanup() {
  local ret=$? pid
  # Best effort containment: only the exact disposable owner executable,
  # never a broad application/process kill and never another app.
  while IFS= read -r pid; do
    if [[ "$pid" =~ ^[0-9]+$ ]]; then
      if test "$(ps -p "$pid" -o comm= 2>/dev/null | sed 's/^[[:space:]]*//')" = "$owner"; then
        kill -TERM "$pid" 2>/dev/null || true
      fi
    fi
  done < <(ps -ax -o pid=,comm= 2>/dev/null | awk -v exe="$owner" '{pid=$1; $1=""; sub(/^ +/,"");if($0==exe) print pid}')
  case "$root" in "$base"/omh-selection.????????)
    if test -d "$root" && test ! -L "$root"; then rm -rf -- "$root" >/dev/null 2>&1 || true; fi ;;
  esac
  exit "$ret"
}
trap cleanup EXIT
cd "$root" 2>/dev/null || fail 'scratch unavailable'
# A/B share a folder for real multiple selection; the same basename in a
# separate folder is a decoy. All data is authored synthetic text.
mkdir fixtures decoy empty 2>/dev/null || fail 'fixture directories failed'
printf 'qualification A\n' > fixtures/main.ts
printf 'qualification B\n' > fixtures/other.ts
printf 'qualification decoy\n' > decoy/main.ts
shasum -a 256 fixtures/main.ts fixtures/other.ts decoy/main.ts > fixture.sha 2>/dev/null || fail 'fixture creation failed'

# Build only the disposable owner with the native system SDK, and the
# unchanged known test-bundle project template. No network/dependency install.
mkdir -p SelectionQualification.app/Contents/MacOS 2>/dev/null || fail 'owner package failed'
cat > SelectionQualification.app/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>org.openmind.SelectionQualification</string>
  <key>CFBundleName</key><string>SelectionQualification</string>
  <key>CFBundleExecutable</key><string>SelectionQualification</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PLIST
xcrun swiftc -parse-as-library -swift-version 5 -target arm64-apple-macos15.0 \
  -framework AppKit "$src/selection-qualification-app.swift" -o "$owner" \
  > owner-build.log 2>&1 || fail 'standalone owner compile failed'
# Only ad-hoc sign the newly created disposable app. No entitlements, TCC,
# SIP, keychain, network permissions, security settings, or trust changes.
codesign --force --sign - --timestamp=none SelectionQualification.app > owner-sign.log 2>&1 || fail 'owner local sign failed'
codesign --verify --strict SelectionQualification.app >/dev/null 2>&1 || fail 'owner local verification failed'
cp "$src/selection-qualification-ui.swift" NativeUI.swift 2>/dev/null || fail 'test source copy failed'
ruby "$src/project.rb" > project.log 2>&1 || fail 'test project generation failed'
python3 "$src/selection-qualification-result.test.py" > parser-test.log 2>&1 || fail 'portable result parser tests failed'
printf 'SELECTION_QUALIFICATION_ONLY: fixed result parser 13/13\n'
# Xcode may record typed synthetic paths or system AX details locally.
# Never print the Xcode log, export screenshots, or upload any result bundle.
xcode_status=0
xcodebuild test -project NativeUI.xcodeproj -scheme NativeUI -destination 'platform=macOS,arch=arm64' \
  -parallel-testing-enabled NO -only-testing:NativeUI/NativeUI/testSelectionQualification \
  -derivedDataPath "$root/build" -resultBundlePath "$root/test.xcresult" > xcode.log 2>&1 || xcode_status=1
shasum -a 256 -c fixture.sha >/dev/null 2>&1 || fail 'fixture integrity failed'
codesign --verify --strict SelectionQualification.app >/dev/null 2>&1 || fail 'owner local integrity failed'
xcrun xcresulttool get test-results summary --path "$root/test.xcresult" > summary.json 2>/dev/null || fail 'no exact native test summary'
xcrun xcresulttool get test-results tests --path "$root/test.xcresult" > tests.json 2>/dev/null || fail 'no exact native test roster'
test_id="$(python3 "$src/selection-qualification-result.py" "$root" test-id 2>/dev/null)" || fail 'native test identity not verified'
test -n "$test_id" || fail 'native test identity missing'
# Runner-local extraction solely of the single named fixed JSON result.
xcrun xcresulttool export attachments --path "$root/test.xcresult" --test-id "$test_id" \
  --output-path "$root/attachments" > export.log 2>&1 || fail 'fixed result export failed'
python3 "$src/selection-qualification-result.py" "$root" export "$xcode_status"
