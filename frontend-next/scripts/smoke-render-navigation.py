"""Offline browser regression for the real built Render UI. No inference or API key required.

Build frontend-next with --mode render-byok, then run this file with Playwright
and Chromium installed. A pending chat request is intercepted before the server;
only the genuine frontend's own typed message populates the transcript.
"""
import os
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SIZES = [(390, 844), (834, 1194), (1280, 800)]


def run_layout(browser, url, width, height):
    page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
    held = []

    def intercept(route):
        if route.request.method == "POST":
            held.append(route)  # Never forwards a model call or returns a fabricated answer.
        else:
            route.continue_()

    page.route(url + "/api/chat", intercept)
    try:
        page.goto(url)
        opener = page.get_by_role("button", name="Settings", exact=True)
        back = page.get_by_role("button", name="Back to chat")
        draft = page.get_by_role("textbox", name="Send a message")
        opener.focus()
        page.keyboard.press("Enter")
        expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_focused()
        # This is an inert marker, not a credential: the POST is held in-process.
        key = page.get_by_label("Provider API key")
        page.locator("#web-key-provider").select_option("gemini")
        key.fill("offline-navigation-check")
        page.get_by_role("button", name="Use provider").click()
        back.focus()
        page.keyboard.press("Enter")
        expect(opener).to_be_focused()
        # Switching providers deliberately clears context; test ordinary navigation separately.
        draft.fill("Keep this unsent draft.")
        opener.focus()
        page.keyboard.press("Enter")
        expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_focused()
        back.focus()
        page.keyboard.press("Enter")
        expect(opener).to_be_focused()
        expect(draft).to_have_value("Keep this unsent draft.")
        draft.fill("\n".join(f"{n}: Review this scroll position before returning from Settings." for n in range(92)))
        page.get_by_role("button", name="Send").click()
        log = page.get_by_role("log", name="Conversation")
        expect(log.get_by_text("0: Review this", exact=False)).to_be_visible()
        page.wait_for_function("() => { const e=document.querySelector('[role=log]');return e.scrollHeight-e.clientHeight>400 && e.scrollHeight-e.clientHeight-e.scrollTop<9; }")
        opener.click()
        back.click()
        expect(opener).to_be_focused()
        page.wait_for_function("() => {const e=document.querySelector('[role=log]');return e.scrollHeight-e.clientHeight-e.scrollTop<9;}")
        mark = log.evaluate("e=>{e.scrollTop=Math.floor((e.scrollHeight-e.clientHeight)*0.36);return e.scrollTop;}")
        log.evaluate("e=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
        opener.click()
        back.click()
        error = abs(log.evaluate("e=>e.scrollTop") - mark)
        if error > 2:
            raise AssertionError(f"Lost reader position by {error}px")
        if len(held) != 1:
            raise AssertionError(f"Expected one held request, got {len(held)}")
        print(f"{width}x{height} PASS: keyboard return, draft, latest message, manual position; no provider calls")
    finally:
        for route in held:
            route.abort()
        page.close()


def main():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    proc = subprocess.Popen(
        ["node", "scripts/omh-render-demo.mjs"], cwd=ROOT,
        env={"PATH": os.environ["PATH"], "OMH_PUBLIC_BYOK": "1", "OMH_DEMO_ORIGIN": url, "PORT": str(port)},
    )
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("Render entrypoint exited before health check")
            try:
                with urllib.request.urlopen(url + "/healthz", timeout=1) as r:
                    if r.status == 200:
                        break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Local Render health check timed out")
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            try:
                for size in SIZES:
                    run_layout(browser, url, *size)
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    main()
