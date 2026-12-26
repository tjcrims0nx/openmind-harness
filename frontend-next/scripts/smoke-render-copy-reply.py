"""Local browser smoke for Copy reply in the real built Render guest UI.

Build with --mode render-byok. Each chat POST is intercepted and answered with
synthetic content before it reaches the server. No live provider, API key,
external network traffic, deployment, or application clipboard permission
changes. Browser read/denial permissions are scoped to the disposable context.
"""
import json
import os
import re
from pathlib import Path
import socket
import subprocess
import time
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SIZES = [(390, 844), (834, 1194), (1280, 800)]
CODE = 'print("🟣 café")\n'
REPLY = "**Copy fixture** — café\n\n```python\n" + CODE + "```\n"
PARTIAL = "Fixture interruption must not be copyable."
ATTACHMENT = b"Only synthetic attachment bytes.\n"


def run_layout(browser, url, width, height):
    context = browser.new_context(viewport={"width": width, "height": height},
                                  reduced_motion="reduce", accept_downloads=True)
    page = context.new_page()
    posts, held, external, downloads = [], [], [], []
    page.on("download", lambda item: downloads.append(item.suggested_filename))

    def intercept(route):
        request = route.request
        if not request.url.startswith(url + "/"):
            external.append(request.url)
            route.abort()
            return
        if request.method == "POST":
            if request.url != url + "/api/chat":
                route.abort()
                raise AssertionError("Unexpected POST in offline fixture")
            posts.append(request.post_data_json)
            held.append(route)
        else:
            route.continue_()

    context.route("**/*", intercept)
    try:
        page.goto(url)
        settings = page.get_by_role("button", name="Settings", exact=True)
        settings.click()
        page.locator("#web-key-provider").select_option("gemini")
        page.get_by_label("Provider API key").fill("offline-copy-fixture-key")
        page.get_by_role("button", name="Use provider").click()
        page.get_by_role("button", name="Back to chat").click()
        composer = page.get_by_role("textbox", name="Send a message")
        copy_buttons = page.get_by_role("button", name="Copy reply", exact=True)
        expect(copy_buttons).to_have_count(0)
        assert page.evaluate("isSecureContext"), "Clipboard requires secure context"

        def send(prompt, expected_posts):
            composer.fill(prompt)
            with page.expect_request(lambda request: request.method == "POST" and
                                     request.url == url + "/api/chat"):
                page.get_by_role("button", name="Send ↑", exact=True).click()
            expect(page.locator(".message.user").last).to_contain_text(prompt)
            # Pump pending Playwright route events before asserting receipt.
            deadline = time.monotonic() + 5
            while len(posts) < expected_posts and time.monotonic() < deadline:
                page.wait_for_timeout(25)
            assert len(posts) == expected_posts and len(held) == 1
            return held.pop()

        page.get_by_label("Choose files").set_input_files({
            "name": "copy-fixture.txt", "mimeType": "text/plain", "buffer": ATTACHMENT,
        })
        expect(page.get_by_role("list", name="Ready to send")).to_contain_text("copy-fixture.txt")
        initial = send("Completed response fixture", 1)
        expect(copy_buttons).to_have_count(0)  # user bubble and actively waiting reply
        expect(page.get_by_role("list", name="Sent files")).to_contain_text("copy-fixture.txt")
        initial.fulfill(status=200, content_type="application/json",
                        json={"provider": "gemini", "model": "fixture", "text": REPLY})
        assistant = page.locator("article.message.assistant").first
        footer = assistant.locator(".reply-copy-footer")
        expect(footer.get_by_role("button")).to_have_count(1)
        reply_copy = footer.get_by_role("button", name="Copy reply", exact=True)
        expect(reply_copy).to_be_visible()
        expect(copy_buttons).to_have_count(1)
        # The response includes a real fenced block, but its reply footer is
        # Copy-only: neither the whole reply nor generated code is downloaded.
        expect(assistant.get_by_role("button", name=re.compile(r"^Download(?:\b|$)", re.IGNORECASE))).to_have_count(0)
        expect(page.locator(".download-reply")).to_have_count(0)
        expect(page.locator("article.message.user").get_by_role("button", name="Copy reply", exact=True)).to_have_count(0)
        assert reply_copy.evaluate("e=>e.closest('article')?.classList.contains('assistant')")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")

        # Seed only a known synthetic value before any clipboard reads. Clear
        # setup permissions again so the real Copy action uses browser defaults.
        context.grant_permissions(["clipboard-write"], origin=url)
        page.evaluate("value=>navigator.clipboard.writeText(value)", "initial fixture sentinel")
        context.clear_permissions()

        # Real keyboard user action and browser Clipboard API, not a mocked writer.
        reply_copy.focus()
        page.keyboard.press("Enter")
        expect(assistant.locator(".reply-copy-status[role=status]")).to_have_text("Copied.")
        # Verify the exact known synthetic value only *after* the actual Copy action;
        # the read permission exists in this test context, never production code.
        context.grant_permissions(["clipboard-read"], origin=url)
        assert page.evaluate("navigator.clipboard.readText()") == REPLY
        assert downloads == [] and len(posts) == 1

        with page.expect_download() as uploaded:
            page.get_by_role("list", name="Sent files").get_by_role("button", name="copy-fixture.txt").click()
        assert uploaded.value.suggested_filename == "copy-fixture.txt"
        assert uploaded.value.path().read_bytes() == ATTACHMENT

        # Seed a *different* synthetic clipboard value by a genuine keyboard
        # copy, so a failed write cannot accidentally pass by copying REPLY again.
        context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url)
        assert page.evaluate("navigator.permissions.query({name:'clipboard-write'}).then(p=>p.state)") == "granted"
        sentinel = "distinct fixture clipboard sentinel"
        composer.fill(sentinel)
        composer.focus()
        page.keyboard.press("Control+A")
        page.keyboard.press("Control+C")
        assert page.evaluate("navigator.clipboard.readText()") == sentinel
        composer.fill("")

        # The real component must reject a programmatically triggered click
        # even when the disposable browser origin could otherwise write.
        reply_copy.evaluate("button=>button.click()")
        expect(assistant.locator(".reply-copy-status[role=status]")).to_have_text(
            "Couldn't copy. Select and copy the reply manually."
        )
        assert page.evaluate("navigator.clipboard.readText()") == sentinel

        # Set Chromium's native write permission to denied for this isolated
        # context only. Verify fixed accessible error and no replacement download.
        page_cdp = context.new_cdp_session(page)
        context_id = page_cdp.send("Target.getTargetInfo")["targetInfo"]["browserContextId"]
        cdp = browser.new_browser_cdp_session()
        try:
            cdp.send("Browser.setPermission", {
                "permission": {"name": "clipboard-write"}, "setting": "denied",
                "origin": url, "browserContextId": context_id,
            })
            assert page.evaluate("navigator.permissions.query({name:'clipboard-write'}).then(p=>p.state)") == "denied"
            reply_copy.click()
            expect(reply_copy).to_be_enabled()
            expect(assistant.locator(".reply-copy-status[role=status]")).to_have_text(
                "Couldn't copy. Select and copy the reply manually."
            )
            assert page.evaluate("navigator.clipboard.readText()") == sentinel
        finally:
            cdp.detach()
            page_cdp.detach()
        assert downloads == ["copy-fixture.txt"] and len(posts) == 1
        expect(assistant.get_by_role("button", name=re.compile(r"^Download(?:\b|$)", re.IGNORECASE))).to_have_count(0)

        # A previous completed reply remains copyable while another request is
        # held; an interrupted reply with actual partial content never gets Copy.
        pending = send("Interrupted response fixture", 2)
        expect(copy_buttons).to_have_count(1)
        pending.fulfill(status=200, content_type="application/x-ndjson",
                        body=json.dumps({"delta": PARTIAL}) + "\n")
        incomplete = page.locator("article.message.assistant").last
        expect(incomplete).to_contain_text(PARTIAL)
        expect(incomplete.get_by_text("Incomplete reply", exact=True)).to_be_visible()
        expect(incomplete.get_by_role("button", name="Copy reply", exact=True)).to_have_count(0)
        expect(copy_buttons).to_have_count(1)
        assert len(posts) == 2 and not held and not external
        print(f"{width}x{height} PASS: native clipboard, exact reply, denial, completed-only, Copy-only footer, attached-file download retained, no provider calls")
    finally:
        for route in held:
            route.abort()
        context.close()


def main():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    process = subprocess.Popen(
        ["node", "scripts/omh-render-demo.mjs"], cwd=ROOT,
        env={"PATH": os.environ["PATH"], "OMH_PUBLIC_BYOK": "1",
             "OMH_DEMO_ORIGIN": url, "PORT": str(port)},
    )
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("Render entrypoint exited before health check")
            try:
                with urlopen(url + "/healthz", timeout=1) as response:
                    if response.status == 200:
                        break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Local Render health check timed out")
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            try:
                for size in SIZES:
                    run_layout(browser, url, *size)
            finally:
                browser.close()
    finally:
        process.terminate()
        process.wait(timeout=10)


if __name__ == "__main__":
    main()
