#!/usr/bin/env python3
"""Extract one attributed, fixed-only selection calibration result. No raw logs."""
import json
import os
from pathlib import Path
import re
import stat
import sys

TEST_ID = "NativeUI/testSelectionQualification()"
NAMES = {"SelectionQualificationResult", "SelectionQualificationResult.json"}
FLAGS = {
    "settingsExact", "noSelection", "populatedNoSelection", "textOnly", "roleA", "roleB", "wrongFileRejected",
    "decoyRejected", "multipleRejected", "cancelRejected", "ownerBeforeOpen",
    "ownerActualOpen", "fixtureIntegrity", "ownerExited",
}
CASES = {"none", "populated", "text", "a", "b", "decoy", "both", "cancel"}
STAGES = {"preflight", "launch", "integrity", "exit", "end", "qualified"} | {
    f"{case}-{stage}" for case in CASES
    for stage in ("begin", "go", "type", "return", "projection", "owner", "finish", "negative", "select")
}

def pairs(items):
    obj = {}
    for key, value in items:
        if key in obj:
            raise ValueError("duplicate")
        obj[key] = value
    return obj

def bounded_read(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= limit:
            raise ValueError("invalid input")
        with os.fdopen(os.dup(fd), "rb") as f:
            b = f.read(limit + 1)
        if len(b) != info.st_size:
            raise ValueError("changed input")
        return b
    finally:
        os.close(fd)

def parse(raw, limit=8 * 1024 * 1024):
    if len(raw) > limit:
        raise ValueError("oversized")
    return json.loads(raw, object_pairs_hook=pairs)

def exact_test(summary, tests):
    if type(summary) is not dict:
        raise ValueError("summary")
    for key in ("totalTestCount", "passedTests", "failedTests", "skippedTests"):
        if type(summary.get(key)) is not int:
            raise ValueError("summary count")
    passed = summary["passedTests"]
    failed = summary["failedTests"]
    if (passed, failed) not in ((1, 0), (0, 1)) or summary["totalTestCount"] != 1 or summary["skippedTests"] != 0:
        raise ValueError("test roster")
    cases = []
    def visit(node):
        if type(node) is dict:
            if node.get("nodeType") == "Test Case":
                cases.append(node)
            for child in node.values():
                visit(child)
        elif type(node) is list:
            for child in node:
                visit(child)
    visit(tests)
    if len(cases) != 1 or cases[0].get("nodeIdentifier") != TEST_ID or cases[0].get("result") != ("Passed" if passed else "Failed"):
        raise ValueError("test identity")
    identity = cases[0].get("nodeIdentifierURL")
    if type(identity) is not str or not identity.startswith("test://") or len(identity) > 512 or any(ord(c) < 33 for c in identity):
        raise ValueError("test identity URL")
    return identity, bool(passed)

def find_attachment(manifest, identity, passed):
    if type(manifest) is not list or len(manifest) != 1 or type(manifest[0]) is not dict:
        raise ValueError("manifest roster")
    group = manifest[0]
    if group.get("testIdentifier") != TEST_ID or ("testIdentifierURL" in group and group["testIdentifierURL"] != identity):
        raise ValueError("manifest identity")
    attachments = group.get("attachments")
    if type(attachments) is not list:
        raise ValueError("manifest attachments")
    match = [a for a in attachments if type(a) is dict and a.get("suggestedHumanReadableName") in NAMES]
    if len(match) != 1 or type(match[0].get("isAssociatedWithFailure")) is not bool or (passed and match[0]["isAssociatedWithFailure"]):
        raise ValueError("result attachment")
    name = match[0].get("exportedFileName")
    if type(name) is not str or not re.fullmatch(r"[A-Za-z0-9_.-]{1,200}", name) or name in (".", "..", "manifest.json"):
        raise ValueError("unsafe attachment")
    if sum(type(a) is dict and a.get("exportedFileName") == name for a in attachments) != 1:
        raise ValueError("ambiguous attachment")
    return name

def exact_result(raw):
    result = parse(raw, limit=2048)
    if type(result) is not dict or set(result) != {"version", "stage", "flags", "startedEpochs"}:
        raise ValueError("result schema")
    if type(result["version"]) is not int or result["version"] != 1:
        raise ValueError("result version")
    if type(result["stage"]) is not str or result["stage"] not in STAGES:
        raise ValueError("result stage")
    if type(result["startedEpochs"]) is not int or not 0 <= result["startedEpochs"] <= 8:
        raise ValueError("result epochs")
    flags = result["flags"]
    if type(flags) is not dict or set(flags) != FLAGS or any(type(x) is not bool for x in flags.values()):
        raise ValueError("result flags")
    return result

def qualified(result, passed, xcode_ok):
    return bool(passed and xcode_ok and result["stage"] == "qualified" and
                result["startedEpochs"] == 8 and all(result["flags"].values()))

def main():
    root = Path(sys.argv[1])
    if not root.is_absolute() or root.is_symlink() or root.resolve() != root or not re.fullmatch(r"omh-selection\.[A-Za-z0-9]{8}", root.name):
        raise ValueError("fixture root")
    identity, passed = exact_test(parse(bounded_read(root/"summary.json", 8*1024*1024)),
                                  parse(bounded_read(root/"tests.json", 8*1024*1024)))
    if sys.argv[2] == "test-id":
        print(identity)
        return 0
    if sys.argv[2] != "export" or len(sys.argv) != 4 or sys.argv[3] not in ("0", "1"):
        raise ValueError("mode")
    attachments = root/"attachments"
    if attachments.is_symlink() or attachments.resolve() != attachments:
        raise ValueError("export root")
    name = find_attachment(parse(bounded_read(attachments/"manifest.json", 8*1024*1024)), identity, passed)
    result = exact_result(bounded_read(attachments/name, 2048))
    xcode_ok = sys.argv[3] == "0"
    result["xcodeSucceeded"] = xcode_ok
    result["exactTestPassed"] = passed
    result["qualified"] = qualified(result, passed, xcode_ok)
    print("OMH_SELECTION_QUALIFICATION_ONLY=" + json.dumps(result, sort_keys=True, separators=(",", ":")))
    print("SELECTION_QUALIFICATION_ONLY: no Harness, provider, receipt, consent, or release test executed")
    return 0 if result["qualified"] else 1

if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, RecursionError, IndexError):
        sys.exit("SELECTION_QUALIFICATION_ONLY: fixed result extraction not verified")
