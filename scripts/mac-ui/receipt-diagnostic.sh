#!/bin/bash
# Diagnostic only: same generated macOS XCTest UI runner, no AUT or provider.
set -euo pipefail
umask 077
test "${OMH_RECEIPT_DIAGNOSTIC_ONLY:-}" = 1
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_EVENT_NAME:-}" = workflow_dispatch
test "${GITHUB_RUN_ATTEMPT:-}" = 1
test "${OMH_RUNNER_KIND:-}" = github-hosted
test "${OMH_REPOSITORY_PRIVATE:-}" = false
test "${GITHUB_REPOSITORY:-}" = tjcrims0nx/openmind-harness
test "${GITHUB_SHA:-}" = "$(git rev-parse HEAD)"
test "$(uname -s)" = Darwin
test "$(uname -m)" = arm64
test "$(stat -f %Su /dev/console)" = "$(id -un)"
test "${ImageVersion:-}" = 20261215.0602.1 || { echo 'DIAGNOSTIC_ONLY: runner image differs'; exit 1; }
test "$(sw_vers -buildVersion)" = 24H241 || { echo 'DIAGNOSTIC_ONLY: OS build differs'; exit 1; }
test "$(xcodebuild -version 2>/dev/null)" = $'Xcode 16.4\nBuild version 16F6' || { echo 'DIAGNOSTIC_ONLY: Xcode build differs'; exit 1; }
src="$PWD/scripts/mac-ui"
echo "a2bcc027ae1761bdb4f723a3ec60a3edfc44799d42c7ad93eff4611bdd45b32b  $src/project.rb" | shasum -a 256 -c - >/dev/null 2>&1 || { echo 'DIAGNOSTIC_ONLY: project generator differs'; exit 1; }
base="$(cd "$RUNNER_TEMP" 2>/dev/null && pwd -P)" || { echo 'DIAGNOSTIC_ONLY: runner scratch unavailable'; exit 1; }
root="$(mktemp -d "$RUNNER_TEMP/omh-native.XXXXXXXX" 2>/dev/null)" || { echo 'DIAGNOSTIC_ONLY: scratch initialization failed'; exit 1; }
cleanup() {
  local ret=$?
  case "$root" in "$base"/omh-native.*)
    if test -d "$root" && test ! -L "$root"; then rm -rf -- "$root" >/dev/null 2>&1 || true; fi ;;
  esac
  exit "$ret"
}
trap cleanup EXIT
case "$root" in "$base"/omh-native.*) ;; *) echo 'DIAGNOSTIC_ONLY: unqualified scratch'; exit 1;; esac
cd "$root" 2>/dev/null || { echo 'DIAGNOSTIC_ONLY: scratch unavailable'; exit 1; }
cat > NativeUI.swift <<'SWIFT'
import XCTest
import Foundation
import CoreFoundation
import Security
import Darwin

final class NativeUI: XCTestCase {
 @MainActor func testReceiptChannelDiagnostic() throws {
  continueAfterFailure = false
  guard let root = ProcessInfo.processInfo.environment["OMH_UI_ROOT"],
        URL(fileURLWithPath: root).lastPathComponent.range(
          of: #"^omh-native\.[A-Za-z0-9]{8}$"#, options: .regularExpression) != nil else {
   XCTFail("Invalid diagnostic scratch")
   return
  }
  let task = SecTaskCreateFromSelf(nil)
  var result: [String: Bool] = [:]
  func entitlement(_ prefix: String, _ key: String) {
   var queried = false, present = false, boolean = false, enabled = false
   if let task = task {
    var copyError: Unmanaged<CFError>? = nil
    let value = SecTaskCopyValueForEntitlement(task, key as CFString, &copyError)
    queried = copyError == nil
    if let copyError = copyError { _ = copyError.takeRetainedValue() }
    if queried, let value = value {
     present = true
     boolean = CFGetTypeID(value) == CFBooleanGetTypeID()
     if boolean { enabled = CFBooleanGetValue(value as! CFBoolean) }
    }
   }
   result[prefix + "QuerySucceeded"] = queried
   result[prefix + "Present"] = present
   result[prefix + "Boolean"] = boolean
   result[prefix + "Enabled"] = enabled
  }
  entitlement("client", "com.apple.security.network.client")
  let probe = URL(fileURLWithPath: root, isDirectory: true).appendingPathComponent("receipt-channel-probe")
  guard !FileManager.default.fileExists(atPath: probe.path) else {
   XCTFail("Unexpected existing diagnostic probe")
   return
  }
  let marker = Data("1".utf8)
  var wrote = false, deniedCocoa = false, eperm = false, eacces = false
  do {
   try marker.write(to: probe, options: .withoutOverwriting)
   wrote = true
  } catch {
   var underlying: NSError? = error as NSError
   for _ in 0..<4 {
    guard let current = underlying else { break }
    deniedCocoa = deniedCocoa || (current.domain == NSCocoaErrorDomain && current.code == CocoaError.Code.fileWriteNoPermission.rawValue)
    eperm = eperm || (current.domain == NSPOSIXErrorDomain && current.code == Int(EPERM))
    eacces = eacces || (current.domain == NSPOSIXErrorDomain && current.code == Int(EACCES))
    underlying = current.userInfo[NSUnderlyingErrorKey] as? NSError
   }
  }
  result["probeWriteSucceeded"] = wrote
  result["probeCocoaPermissionDenied"] = deniedCocoa
  result["probePOSIXEPERM"] = eperm
  result["probePOSIXEACCES"] = eacces
  let bytes = try JSONEncoder().encode(result)
  let record = XCTAttachment(data: bytes, uniformTypeIdentifier: "public.json")
  record.name = "OMH_RECEIPT_DIAGNOSTIC_ONLY"
  record.lifetime = .keepAlways
  add(record)
 }
}
SWIFT
# Use the original project generator and target settings unchanged.
ruby "$src/project.rb" > project.log 2>&1 || { echo 'DIAGNOSTIC_ONLY: project generation failed'; exit 1; }
xcodebuild test -project NativeUI.xcodeproj -scheme NativeUI -destination 'platform=macOS,arch=arm64' -parallel-testing-enabled NO -only-testing:NativeUI/NativeUI/testReceiptChannelDiagnostic -derivedDataPath "$root/build" -resultBundlePath "$root/test.xcresult" > xcode.log 2>&1 || { echo 'DIAGNOSTIC_ONLY: XCTest failed; no native consent result'; exit 1; }
xcrun xcresulttool export attachments --path "$root/test.xcresult" --output-path "$root/attachments" > extraction.log 2>&1 || { echo 'DIAGNOSTIC_ONLY: receipt extraction failed'; exit 1; }
python3 - "$root" <<'PY'
import json
import pathlib
import re
import subprocess
import sys

root = pathlib.Path(sys.argv[1])
keys = {
    "clientQuerySucceeded", "clientPresent", "clientBoolean", "clientEnabled",
    "probeWriteSucceeded", "probeCocoaPermissionDenied",
    "probePOSIXEPERM", "probePOSIXEACCES",
}

def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate")
        result[key] = value
    return result

def decode(data):
    if len(data) > 4096:
        return None
    try:
        result = json.loads(data, object_pairs_hook=unique_pairs)
    except (TypeError, ValueError, UnicodeError):
        return None
    if not isinstance(result, dict) or set(result) != keys:
        return None
    if not all(type(v) is bool for v in result.values()):
        return None
    q, p, b, e = (result["client" + key] for key in
                  ("QuerySucceeded", "Present", "Boolean", "Enabled"))
    if (p and not q) or (b and not p) or (e and not b):
        return None
    if result["probeWriteSucceeded"] and any(result[key] for key in (
        "probeCocoaPermissionDenied", "probePOSIXEPERM", "probePOSIXEACCES")):
        return None
    return result

if not re.fullmatch(r"omh-native\.[A-Za-z0-9]{8}", root.name):
    sys.exit("DIAGNOSTIC_ONLY: unqualified scratch")
records = []
try:
    for file in (root / "attachments").iterdir():
        if file.is_symlink() or not file.is_file() or file.stat().st_size > 4096:
            continue
        record = decode(file.read_bytes())
        if record is not None:
            records.append(record)
except (OSError, ValueError, RecursionError):
    sys.exit("DIAGNOSTIC_ONLY: receipt read failed")
if len(records) != 1:
    sys.exit("DIAGNOSTIC_ONLY: expected one exact boolean receipt")
result = records[0]
# Apple's documented sandbox-reporting subsystem/category; exact unique probe only.
# Missing or redacted records are not proof that sandbox permits the write.
fragment = root.name + "/receipt-channel-probe"
predicate = ('subsystem == "com.apple.sandbox.reporting" AND category == "violation" AND '
             'eventMessage CONTAINS "' + fragment + '"')
def classify_report(data, fragment):
    if len(data) > 262144:
        return False, False
    try:
        items = json.loads(data)
    except (ValueError, RecursionError):
        return False, False
    if not isinstance(items, list):
        return False, False
    for item in items:
        if (not isinstance(item, dict) or
            item.get("subsystem") != "com.apple.sandbox.reporting" or
            item.get("category") != "violation"):
            continue
        message = item.get("eventMessage")
        pattern = (r"\bdeny\(\d+\)\s+file-write(?:-[A-Za-z]+)*\s+[^\r\n]*" +
                   re.escape(fragment) + r'(?=$|\s|")')
        if isinstance(message, str) and re.search(pattern, message):
            return True, True
    return True, False

result["sandboxReportReadable"] = False
result["sandboxFileWriteDenialConfirmed"] = False
try:
    report = subprocess.run(
        ["/usr/bin/log", "show", "--last", "3m", "--style", "json", "--predicate", predicate],
        capture_output=True, check=False, timeout=10,
    )
    if report.returncode == 0:
        result["sandboxReportReadable"], result["sandboxFileWriteDenialConfirmed"] = classify_report(report.stdout, fragment)
except (OSError, ValueError, subprocess.TimeoutExpired):
    pass
print("OMH_RECEIPT_DIAGNOSTIC_ONLY=" + json.dumps(result, sort_keys=True, separators=(",", ":")))
print("DIAGNOSTIC_ONLY: no app, provider, native consent, picker or release test executed")
PY
