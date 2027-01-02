#!/usr/bin/env python3
"""Portable negative controls for the qualification result extractor."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec=importlib.util.spec_from_file_location("parser",Path(__file__).with_name("selection-qualification-result.py"))
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)

def result():
    return {"version":1,"stage":"qualified","flags":dict.fromkeys(p.FLAGS,True),"startedEpochs":8}
def raw(x):
    return json.dumps(x,separators=(",",":")).encode()
def summary(passed=True):
    return {"totalTestCount":1,"passedTests":int(passed),"failedTests":int(not passed),"skippedTests":0}
def testcase(passed=True):
    return {"nodes":[{"nodeType":"Test Case","nodeIdentifier":p.TEST_ID,"nodeIdentifierURL":"test://synthetic", "result":"Passed" if passed else "Failed"}]}
def manifest(passed=True):
    return [{"testIdentifier":p.TEST_ID,"testIdentifierURL":"test://synthetic",
             "attachments":[{"suggestedHumanReadableName":"SelectionQualificationResult","isAssociatedWithFailure":not passed,"exportedFileName":"fixed.json"}]}]

class QualificationParserTests(unittest.TestCase):
    def test_accept_exact_success(self):
        v=p.exact_result(raw(result()))
        self.assertTrue(p.qualified(v,True,True))
    def test_any_false_case_never_passes(self):
        for k in p.FLAGS:
            r=result();r["flags"][k]=False
            self.assertFalse(p.qualified(p.exact_result(raw(r)),True,True))
    def test_failed_stage_and_xcode_failure_never_pass(self):
        r=result();r["stage"]="both-negative"
        self.assertFalse(p.qualified(p.exact_result(raw(r)),True,True))
        self.assertFalse(p.qualified(result(),False,True))
        self.assertFalse(p.qualified(result(),True,False))
    def test_missing_epochs_never_pass(self):
        r=result();r["startedEpochs"]=7
        self.assertFalse(p.qualified(p.exact_result(raw(r)),True,True))
    def test_schema_rejects_unknown_stage_raw_and_extra_output(self):
        for change in ({"stage":"raw/path"}, {"rawUI":"bad"}, {"version":True}, {"startedEpochs":True}, {"startedEpochs":9}):
            r=result();r.update(change)
            with self.assertRaises(ValueError):p.exact_result(raw(r))
    def test_flag_type_and_roster(self):
        for bad in (1,"true",None):
            r=result();r["flags"]["roleA"]=bad
            with self.assertRaises(ValueError):p.exact_result(raw(r))
        r=result();r["flags"].pop("roleB")
        with self.assertRaises(ValueError):p.exact_result(raw(r))
    def test_duplicate_json_rejected(self):
        with self.assertRaises(ValueError):p.exact_result(b'{"version":1,"version":1}')
    def test_exact_test_and_failed_diagnostic(self):
        self.assertEqual(p.exact_test(summary(),testcase()),("test://synthetic",True))
        self.assertEqual(p.exact_test(summary(False),testcase(False)),("test://synthetic",False))
    def test_wrong_count_skip_and_identity_rejected(self):
        for change in ({"totalTestCount":2},{"skippedTests":1},{"passedTests":True}):
            s=summary();s.update(change)
            with self.assertRaises(ValueError):p.exact_test(s,testcase())
        t=testcase();t["nodes"][0]["nodeIdentifier"]="wrong"
        with self.assertRaises(ValueError):p.exact_test(summary(),t)
        t=testcase();t["nodes"]*=2
        with self.assertRaises(ValueError):p.exact_test(summary(),t)
    def test_mismatched_result_rejected(self):
        with self.assertRaises(ValueError):p.exact_test(summary(),testcase(False))
    def test_attachment_scope_and_failure(self):
        self.assertEqual(p.find_attachment(manifest(),"test://synthetic",True),"fixed.json")
        self.assertEqual(p.find_attachment(manifest(False),"test://synthetic",False),"fixed.json")
        with self.assertRaises(ValueError):p.find_attachment(manifest(False),"test://synthetic",True)
        with self.assertRaises(ValueError):p.find_attachment(manifest(),"test://other",True)
    def test_unsafe_attachment_and_duplicates(self):
        m=manifest();m[0]["attachments"][0]["exportedFileName"]="../raw"
        with self.assertRaises(ValueError):p.find_attachment(m,"test://synthetic",True)
        m=manifest();m[0]["attachments"]*=2
        with self.assertRaises(ValueError):p.find_attachment(m,"test://synthetic",True)
    def test_bounded_read_and_symlink(self):
        with tempfile.TemporaryDirectory() as td:
            f=Path(td)/"good";f.write_bytes(b"a")
            self.assertEqual(p.bounded_read(f,2),b"a")
            other=Path(td)/"link";other.symlink_to(f)
            with self.assertRaises(OSError):p.bounded_read(other,2)
            f.write_bytes(b"abc")
            with self.assertRaises(ValueError):p.bounded_read(f,2)

if __name__=="__main__":unittest.main()
