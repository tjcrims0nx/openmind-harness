#!/usr/bin/env python3
import copy
import importlib.util
import json
import pathlib
import unittest
spec=importlib.util.spec_from_file_location("receipt_result",pathlib.Path(__file__).with_name("receipt-result.py"))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)

class ReceiptResultTest(unittest.TestCase):
    def setUp(self):
        self.identity="test://fixture/NativeUI/NativeUI/testInstalledCoding"
        self.summary={"totalTestCount":1,"passedTests":1,"failedTests":0,"skippedTests":0}
        self.case={"nodeType":"Test Case","nodeIdentifier":module.TEST_ID,"nodeIdentifierURL":self.identity,"result":"Passed"}
        self.tests={"testNodes":[{"children":[self.case]}]}
        self.attachment={"exportedFileName":"payload.txt","suggestedHumanReadableName":"OMH_UI_FINAL_TRANSCRIPT_V1.txt","isAssociatedWithFailure":False}
        self.manifest=[{"testIdentifier":module.TEST_ID,"testIdentifierURL":self.identity,"attachments":[self.attachment]}]
    def test_valid_identity_and_manifest(self):
        self.assertEqual(module.exact_test(self.summary,self.tests),self.identity)
        self.assertEqual(module.attachment_name(self.manifest,self.identity),"payload.txt")
    def test_summary_counts_must_be_exact_int(self):
        for key,value in (("totalTestCount",2),("passedTests",0),("failedTests",1),("skippedTests",1),("passedTests",True)):
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):
                module.exact_test({**self.summary,key:value},self.tests)
    def test_wrong_or_duplicate_case_denied(self):
        for field,value in (("result","Failed"),("nodeIdentifier","Other/test()"),("nodeIdentifierURL","file:///tmp/other")):
            with self.subTest(field=field),self.assertRaises(ValueError):
                module.exact_test(self.summary,{"testNodes":[{**self.case,field:value}]})
        with self.assertRaises(ValueError):module.exact_test(self.summary,{"testNodes":[self.case,self.case]})
    def test_manifest_wrong_identity_denied(self):
        for field,value in (("testIdentifier","Other/test()"),("testIdentifierURL","test://other")):
            with self.subTest(field=field),self.assertRaises(ValueError):
                module.attachment_name([{**self.manifest[0],field:value}],self.identity)
    def test_duplicate_attachment_denied(self):
        with self.assertRaises(ValueError):module.attachment_name([{**self.manifest[0],"attachments":[self.attachment,self.attachment]}],self.identity)
    def test_unapproved_attachment_name_and_file_denied(self):
        for field,value in (("suggestedHumanReadableName","Other.txt"),("exportedFileName","../secret"),("exportedFileName","/tmp/secret"),("exportedFileName","manifest.json"),("isAssociatedWithFailure",True),("isAssociatedWithFailure",0)):
            with self.subTest(field=field,value=value),self.assertRaises(ValueError):
                module.attachment_name([{**self.manifest[0],"attachments":[{**self.attachment,field:value}]}],self.identity)
    def test_duplicate_json_keys_denied(self):
        with self.assertRaises(ValueError):module.parse(b'{"testIdentifier":"a","testIdentifier":"b"}')
if __name__=="__main__":unittest.main()
