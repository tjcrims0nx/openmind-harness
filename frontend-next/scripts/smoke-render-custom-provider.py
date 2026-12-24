"""Test the actual Render web UI with a controlled browser-intercepted HTTPS fixture.
The browser never contacts any outside server and no useful model request is made.
Build with --mode render-byok before running this script.
"""
import json
import os
import socket
import subprocess
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
FIXTURE_ORIGIN = "https://api.fixture.net"
FIXTURE_URL = FIXTURE_ORIGIN + "/v1/chat/completions"
KEY = "inert-test-key"
MODEL = "fixture/text"


def run_layout(browser, url, width, height):
    page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
    requests = []
    failures = []
    state = {"mode": "success"}

    def intercept(route):
        req = route.request
        if req.url.startswith(url + "/"):
            if req.method == "POST":
                failures.append("Unexpected POST to Render")
                route.abort()
            else:
                route.continue_()
            return
        if req.url != FIXTURE_URL:
            failures.append("Unexpected external request")
            route.abort()
            return
        headers = {"Access-Control-Allow-Origin": url, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS"}
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=headers, body="")
            return
        requests.append((req.method, req.all_headers(), req.post_data_json))
        if state["mode"] == "offline":
            route.abort()
        elif state["mode"] == "redirect":
            route.fulfill(status=302, headers={**headers, "Location": FIXTURE_ORIGIN + "/unexpected-redirect"}, body="")
        else:
            route.fulfill(status=200, headers=headers, content_type="application/json",
                          body=json.dumps({"choices": [{"message": {"content": "Controlled fixture answer"}}]}))

    page.route("**/*", intercept)
    try:
        page.goto(url)
        settings = page.get_by_role("button", name="Settings", exact=True)
        settings.click()
        button = page.get_by_role("button", name="Custom endpoint", exact=True)
        expect(button).to_be_visible()
        expect(page.locator("#web-key-provider option[value=gemini]")).to_have_count(1)
        button.click()
        modal = page.get_by_role("dialog", name="Custom endpoint")
        expect(modal).to_be_visible()
        endpoint = modal.get_by_label("HTTPS endpoint URL")
        model = modal.get_by_label("Model ID")
        key = modal.get_by_label("Bearer API key")
        consent = modal.get_by_role("checkbox")
        activate = modal.get_by_role("button", name="Use endpoint")
        expect(key).to_have_attribute("type", "password")
        endpoint.fill("https://unapproved.fixture.net/v1")
        model.fill(MODEL)
        key.fill(KEY)
        expect(consent).to_be_disabled()
        expect(activate).to_be_disabled()
        expect(modal.get_by_text("Enter an approved public HTTPS origin", exact=False)).to_be_visible()
        modal.get_by_role("button", name="Cancel").click()
        expect(modal).not_to_be_visible()
        expect(button).to_be_focused()
        assert not requests and not failures

        button.click()
        expect(key).to_have_value("")
        endpoint.fill(FIXTURE_ORIGIN + "/v1")
        model.fill(MODEL)
        key.fill(KEY)
        expect(activate).to_be_disabled()
        consent.check()
        expect(activate).to_be_enabled()
        assert modal.evaluate("d=>d.scrollWidth<=d.clientWidth+2")
        assert page.locator(".custom-provider-dialog").evaluate("d=>{const r=d.getBoundingClientRect();return r.width<=innerWidth&&r.height<=innerHeight&&d.scrollWidth<=d.clientWidth+2;}")
        activate.click()
        expect(modal).not_to_be_visible()
        assert not requests and not failures
        page.get_by_role("button", name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("custom-compatible")
        expect(settings).to_be_focused()
        draft = page.get_by_role("textbox", name="Send a message")
        draft.fill("Hello from offline browser fixture")
        page.get_by_role("button", name="Send").click()
        expect(page.get_by_text("Controlled fixture answer", exact=True)).to_be_visible(timeout=15000)
        assert len(requests)==1
        method, headers, data = requests[0]
        assert method=="POST" and headers["authorization"]=="Bearer "+KEY
        assert "cookie" not in headers and "referer" not in headers
        assert data=={"model":MODEL,"messages":[{"role":"user","content":"Hello from offline browser fixture"}],"stream":False,"max_tokens":1024}
        assert not failures
        assert page.evaluate("k=>!JSON.stringify([localStorage,sessionStorage]).includes(k)", KEY)
        # Simulated direct connection refusal restores the user's draft, rather than falling back to a proxy.
        state["mode"] = "offline"
        draft.fill("Retain after failed connection")
        page.get_by_role("button", name="Send").click()
        expect(page.get_by_text("Custom provider connection failed.", exact=False)).to_be_visible(timeout=15000)
        expect(draft).to_have_value("Retain after failed connection")
        assert len(requests)==2 and not failures
        # A redirect cannot leak the Bearer key to a second path, even on the approved origin.
        state["mode"] = "redirect"
        draft.fill("Retain after redirect denial")
        page.get_by_role("button", name="Send").click()
        expect(page.get_by_text("Custom provider connection failed.", exact=False)).to_be_visible(timeout=15000)
        expect(draft).to_have_value("Retain after redirect denial")
        assert len(requests)==3 and not failures
        # Switching to shared Gemini clears the inactive custom key and context.
        settings.click()
        page.get_by_role("button", name="Use shared Gemini").click()
        page.get_by_role("button", name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("hosted-gemini")
        expect(page.locator("#chat-provider option[value=custom-compatible]")).to_have_count(0)
        expect(draft).to_have_value("")
        assert len(requests)==3 and not failures
        # Reconfigure custom, then check the existing named-provider picker clears it too.
        settings.click()
        button.click()
        expect(key).to_have_value("")
        endpoint.fill(FIXTURE_ORIGIN+"/v1")
        model.fill(MODEL)
        key.fill(KEY)
        consent.check()
        activate.click()
        expect(modal).not_to_be_visible()
        page.locator("#web-key-provider").select_option("gemini")
        page.get_by_label("Provider API key", exact=True).fill("inert-other-key")
        page.get_by_role("button", name="Use provider").click()
        page.get_by_role("button", name="Back to chat").click()
        expect(page.locator("#chat-provider")).to_have_value("gemini")
        expect(page.locator("#chat-provider option[value=custom-compatible]")).to_have_count(0)
        expect(draft).to_have_value("")
        assert len(requests)==3 and not failures
        page.reload()
        expect(page.locator("#chat-provider option[value=custom-compatible]")).to_have_count(0)
        expect(draft).to_have_value("")
        assert len(requests)==3 and not failures
        print(f"{width}x{height} PASS: custom modal, approval, consent, direct Bearer fixture, safe simulated connection error, redirect, shared and named provider, reload; no real provider contact")
    finally:
        page.close()


def main():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        port=s.getsockname()[1]
    url=f"http://127.0.0.1:{port}"
    proc=subprocess.Popen(["node","scripts/omh-render-demo.mjs"],cwd=ROOT,
        env={"PATH":os.environ["PATH"],"OMH_PUBLIC_BYOK":"1","OMH_DEMO_ORIGIN":url,"PORT":str(port),"OMH_PUBLIC_CUSTOM_ORIGINS":FIXTURE_ORIGIN,"OMH_PUBLIC_GEMINI":"1","GEMINI_API_KEY":"inert-shared-key","OMH_CHAT_GEMINI_MODEL":"gemini-fixture"})
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("Render entrypoint failed")
            try:
                with urllib.request.urlopen(url+"/healthz",timeout=1) as res:
                    if res.status==200:
                        break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("Render health timeout")
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=os.getenv("CHROMIUM"))
            try:
                for size in [(320,640),(390,844),(768,1024)]:
                    run_layout(browser,url,*size)
            finally:
                browser.close()
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__=="__main__":
    main()
