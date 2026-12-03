"""Exercise the built OMH dashboard with a deterministic two-part provider reply."""
import os
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

with TemporaryDirectory() as state, sync_playwright() as playwright:
    with Popen(["node", Path(__file__).with_name("stream-fixture.mjs"), state],
               stdin=PIPE, stdout=PIPE, text=True) as server:
        try:
            url = server.stdout.readline().strip()
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
            page = browser.new_page()
            page.goto(url)
            page.locator("#chat-provider").select_option("ollama")
            page.locator("#message").fill("Show a progress report")
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Visible before completion", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="+ New")).to_be_disabled()
            server.stdin.write("finish\n")
            server.stdin.flush()
            expect(page.get_by_role("cell", name="Finished")).to_be_visible()
            expect(page.get_by_role("button", name="+ New")).to_be_enabled()
            browser.close()
        finally:
            server.terminate()
