#!/usr/bin/env python3
"""Local extraction of the one signed final transcript from the exact passing XCTest."""
import json
import os
import pathlib
import re
import stat
import sys

TEST_ID = "NativeUI/testInstalledCoding()"
ATTACHMENT_NAMES = {"OMH_UI_FINAL_TRANSCRIPT_V1", "OMH_UI_FINAL_TRANSCRIPT_V1.txt"}

def unique(items):
    obj = {}
    for key, value in items:
        if key in obj:
            raise ValueError("duplicate result key")
        obj[key] = value
    return obj

def parse(raw):
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("oversized result metadata")
    return json.loads(raw, object_pairs_hook=unique)

def exact_test(summary, tests):
    if type(summary) is not dict:
        raise ValueError("missing result summary")
    for key, value in (("totalTestCount",1),("passedTests",1),("failedTests",0),("skippedTests",0)):
        if type(summary.get(key)) is not int or summary[key] != value:
            raise ValueError("not exactly one passing test")
    cases=[]
    def visit(item):
        if isinstance(item,dict):
            if item.get("nodeType")=="Test Case":
                cases.append(item)
            for child in item.values():visit(child)
        elif isinstance(item,list):
            for child in item:visit(child)
    visit(tests)
    if len(cases)!=1:
        raise ValueError("ambiguous test identity")
    case=cases[0]
    if case.get("nodeIdentifier")!=TEST_ID or case.get("result")!="Passed":
        raise ValueError("not the approved passing test case")
    identity=case.get("nodeIdentifierURL")
    if not isinstance(identity,str) or not identity.startswith("test://") or len(identity)>512 or any(ord(c)<33 for c in identity):
        raise ValueError("missing exact test identity URL")
    return identity

def attachment_name(manifest,identity):
    if type(manifest) is not list or len(manifest)!=1:
        raise ValueError("ambiguous attachment test group")
    group=manifest[0]
    if type(group) is not dict or group.get("testIdentifier")!=TEST_ID:
        raise ValueError("wrong attachment test")
    if "testIdentifierURL" in group and group["testIdentifierURL"]!=identity:
        raise ValueError("wrong attachment identity")
    attachments=group.get("attachments")
    if type(attachments) is not list:
        raise ValueError("missing attachment list")
    matched=[a for a in attachments if type(a) is dict and a.get("suggestedHumanReadableName") in ATTACHMENT_NAMES]
    if len(matched)!=1 or matched[0].get("isAssociatedWithFailure") is not False:
        raise ValueError("not one successful final transcript attachment")
    name=matched[0].get("exportedFileName")
    if not isinstance(name,str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,200}",name) or name in (".","..","manifest.json"):
        raise ValueError("unsafe attachment basename")
    if sum(1 for a in attachments if type(a) is dict and a.get("exportedFileName")==name)!=1:
        raise ValueError("ambiguous exported attachment")
    return name

def bounded_read(path,limit):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or not 0<info.st_size<=limit:
            raise ValueError("invalid bounded result file")
        with os.fdopen(os.dup(fd),"rb") as file:
            raw=file.read(limit+1)
        if len(raw)!=info.st_size:
            raise ValueError("result changed")
        return raw
    finally:
        os.close(fd)

def main():
    root=pathlib.Path(sys.argv[1])
    if not root.is_absolute() or root.is_symlink() or root.resolve()!=root or not re.fullmatch(r"omh-native\.[A-Za-z0-9]{8}",root.name):
        raise ValueError("invalid fixture directory")
    summary=parse(bounded_read(root/"summary.json",8*1024*1024))
    tests=parse(bounded_read(root/"tests.json",8*1024*1024))
    identity=exact_test(summary,tests)
    if sys.argv[2]=="test-id":
        print(identity);return
    if sys.argv[2]!="export":
        raise ValueError("invalid extraction operation")
    exported=root/"attachments"
    if exported.is_symlink() or exported.resolve()!=exported:
        raise ValueError("invalid export directory")
    manifest=parse(bounded_read(exported/"manifest.json",8*1024*1024))
    name=attachment_name(manifest,identity)
    raw=bounded_read(exported/name,1024)
    if not re.fullmatch(rb"OMH-UI-FINAL-V1\n[0-9a-f]{64}\n[0-9a-f]{64}\n[0-9a-f]{64}\n5\n[0-9a-f]{64}\n[0-9a-f]{128}\n",raw):
        raise ValueError("invalid transcript shape")
    fd=os.open(root/"final-evidence",os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        with os.fdopen(os.dup(fd),"wb") as file:
            file.write(raw);file.flush()
        os.fsync(fd)
    finally:
        os.close(fd)

if __name__=="__main__":
    try:main()
    except (OSError,ValueError,KeyError,TypeError,RecursionError,IndexError):
        sys.exit("Native XCTest signed transcript extraction failed")
