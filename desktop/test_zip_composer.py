"""Offline Chromium regression on the built composer. No real key, provider, or user files."""
import base64
import os
import shutil
import threading
import unittest
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from smoke_files import archive, choose

DIST = Path(__file__).resolve().parents[1] / "frontend-next/dist"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def fixture(name, data, mime="text/plain"):
    return {"name": name, "mimeType": mime, "buffer": data}


class ZipComposer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (DIST / "index.html").is_file():
            raise RuntimeError("Build frontend-next first (npm run build).")
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(DIST)))
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"
        cls.pw = sync_playwright().start()
        cls.addClassCleanup(cls.pw.stop)
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.page = p = self.browser.new_page()
        self.addCleanup(p.close)
        self.sent = []
        # Ordinary offline settings state; record any attempted change of storage consent.
        p.add_init_script("""window.privacyChanges=[];window.omhDesktopChat={
          read:()=>null,write:()=>true,privacy:()=>({enabled:false,restoreBlocked:false,
          revision:1,activeId:'',conversations:[]}),changePrivacy:(...args)=>window.privacyChanges.push(args)}""")
        def route(r):
            if not r.request.url.startswith(self.base + "/"):
                return r.abort()
            path = urlparse(r.request.url).path
            if path == "/api/session":
                return r.fulfill(json={"csrf": "local-fixture"})
            if path == "/api/chat":
                if r.request.method != "GET":
                    self.sent.append(r.request.post_data_json)
                    return r.fulfill(json={"provider": "openai", "model": "fixture", "text": "received"})
                return r.fulfill(json={"providers": [{"id": "openai", "label": "Fixture", "model": "fixture", "available": True}]})
            if path.startswith("/api/"):
                return r.fulfill(json={})
            return r.continue_()
        p.route("**/*", route)
        p.goto(self.base)
        p.locator("#chat-provider").select_option("openai")
        self.draft = p.locator("#message")
        self.draft.fill("keep this draft")
        self.dialog = p.get_by_role("dialog", name="Inspect ZIP")
        self.chips = p.get_by_role("list", name="Ready to send").get_by_role("listitem")

    def inspection(self, entries):
        choose(self.page, "Files", fixture("example.zip", archive(entries), "application/zip"))
        expect(self.dialog).to_be_visible()

    def unchanged(self):
        expect(self.draft).to_have_value("keep this draft")
        self.assertEqual(self.page.evaluate("window.privacyChanges"), [])
        self.assertEqual(self.sent, [])

    def test_last_slot_and_cancel(self):
        choose(self.page, "Files", [fixture(f"keep{i}.txt", b"kept") for i in range(7)])
        expect(self.chips).to_have_count(7)
        items = {"first/notes.txt": b"one", "second/notes.txt": b"two"}
        self.inspection(items)
        boxes = self.dialog.get_by_role("checkbox")
        boxes.nth(0).check()
        expect(boxes.nth(1)).to_be_disabled()
        boxes.nth(0).uncheck()
        expect(boxes.nth(1)).to_be_enabled()
        self.dialog.get_by_role("button", name="Cancel").click()
        expect(self.chips).to_have_count(7)
        self.unchanged()
        self.inspection(items)
        self.dialog.get_by_role("checkbox").nth(1).check()
        self.dialog.get_by_role("button", name="Attach selected").click()
        expect(self.chips).to_have_count(8)
        self.assertEqual([x.strip() for x in self.chips.get_by_role("button").all_text_contents() if x.startswith("keep")],
                         [f"keep{i}.txt" for i in range(7)])
        self.unchanged()

    def test_byte_budget_shared_by_selection_and_list(self):
        # A generated local PDF-like fixture fills all but 8 bytes; no real document.
        choose(self.page, "Files", fixture("budget.pdf", b"%PDF-" + bytes(8 * 1024 * 1024 - 13), "application/pdf"))
        expect(self.chips).to_have_count(1)
        self.inspection({"a.txt": b"abc", "b.txt": b"123456", "c.txt": b"12345"})
        b = self.dialog.get_by_role("checkbox")
        expect(self.dialog.get_by_role("button", name="Attach file list")).to_be_disabled()
        b.nth(0).check()
        expect(b.nth(1)).to_be_disabled()
        expect(b.nth(2)).to_be_enabled()
        b.nth(2).check()
        self.dialog.get_by_role("button", name="Attach selected").click()
        expect(self.chips).to_have_count(3)
        self.unchanged()

    def test_labels_stay_distinct_in_chips_and_submitted_files(self):
        choose(self.page, "Files", fixture("notes.txt", b"old"))
        expect(self.chips).to_have_count(1)
        self.inspection({"first/notes.txt": b"one", "other/notes.txt": b"two", "private/unused.md": b"not sent"})
        self.dialog.get_by_role("checkbox").nth(1).check()
        self.dialog.get_by_role("checkbox").nth(0).check()
        self.dialog.get_by_role("button", name="Attach selected").click()
        expect(self.chips).to_have_count(3)
        names = self.chips.locator('button[title^="Download "]').all_text_contents()
        self.assertEqual(len(set(names)), 3)
        self.assertEqual(names[0], "notes.txt")
        self.assertTrue(all("/" not in n and "\\" not in n and n.endswith(".txt") for n in names))
        self.unchanged()
        self.page.get_by_role("button", name="Send ↑").click()
        expect(self.page.locator(".message.assistant")).to_contain_text("received")
        self.assertEqual(len(self.sent), 1)
        atts = self.sent[0]["messages"][-1]["attachments"]
        self.assertEqual([a["name"] for a in atts], names)
        self.assertEqual([base64.b64decode(a["data"]) for a in atts], [b"old", b"two", b"one"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
