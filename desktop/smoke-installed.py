"""Exercise streaming on OpenUI packages or live chat on published classic packages."""
import argparse
from contextlib import contextmanager
import json
import os
import re
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import Popen
from tempfile import TemporaryDirectory
from threading import Event, Thread
from time import monotonic, sleep
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if (self.path != "/v1/chat/completions" or not request.get("stream")
                or request["messages"][-1]["content"] != self.server.prompt):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for text in ("First chunk", " finished"):
            event = {"choices": [{"delta": {"content": text}}]}
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.flush()
            if text == "First chunk" and not self.server.release.wait(30):
                return
        if not self.server.interrupt:
            self.wfile.write(b"data: [DONE]\n\n")


def debug_url(port, process):
    deadline = monotonic() + 45
    while monotonic() < deadline and process.poll() is None:
        try:
            url = f"http://127.0.0.1:{port}"
            with urlopen(url + "/json/version", timeout=1):
                return url
        except OSError:
            sleep(0.2)
    raise RuntimeError(f"Installed app did not start (exit {process.poll()})")


@contextmanager
def installed_window(pw, executable, profile, env):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    with Popen([executable, f"--user-data-dir={profile}", f"--remote-debugging-port={port}",
                "--remote-debugging-address=127.0.0.1", "--disable-gpu"], env=env) as process:
        try:
            browser = pw.chromium.connect_over_cdp(debug_url(port, process))
            context = browser.contexts[0]
            page = context.pages[0] if context.pages else context.wait_for_event("page")
            yield page
            page.close()
            if process.wait(timeout=30) != 0:
                raise RuntimeError("Installed app exited unsuccessfully")
        finally:
            if process.poll() is None:
                process.kill()


def chat_is_empty(page, provider, *, classic=False):
    # Provider discovery has finished. Selecting a provider here would erase history.
    page.locator(f'#chat-provider option[value="{provider}"]:enabled').wait_for(state="attached", timeout=45000)
    expect(page.locator("#chat-input" if classic else "#message")).to_be_visible()
    return page.locator(".chat-message" if classic else ".message").count() == 0


def reply_completed(page, reply):
    expect(page.get_by_role("button", name="+ New")).to_be_enabled()
    incomplete = reply.locator(".message-role").filter(has_text=re.compile(r"^Incomplete reply$"))
    return page.locator(".notice").inner_text().startswith("Response from ") and incomplete.count() == 0


def smoke_streaming(pw, executable, profile, evidence, check_controls=False):
    env = dict(os.environ, OMH_OLLAMA_MODEL="fixture:local", OMH_DESKTOP_DEVTOOLS="1")
    if check_controls:
        from smoke_controls import exercise_controls, seed_workspace
        seed_workspace(env, Path(profile) / "acceptance-workspace")
    with ThreadingHTTPServer(("127.0.0.1", 11434), Provider) as provider:
        provider.interrupt = False
        provider.release = Event()
        Thread(target=provider.serve_forever, daemon=True).start()
        try:
            for launch in ("first", "restart"):
                provider.prompt = "Installed app smoke " + launch
                provider.release.clear()
                with installed_window(pw, executable, profile, env) as page:
                    assert chat_is_empty(page, "ollama"), f"Existing chat on {launch} launch"
                    if check_controls and launch == "first":
                        exercise_controls(page, evidence, env["OMH_DASHBOARD_ADMIN_TOKEN"])
                    if launch == "restart":
                        page.screenshot(path=evidence / "restart-before-input.png")
                    page.locator("#chat-provider").select_option("ollama", timeout=45000)
                    if check_controls and launch == "first":
                        from smoke_files import exercise_files
                        exercise_files(page, evidence, provider)
                        provider.prompt = "Installed app smoke " + launch
                    page.locator("#message").fill(provider.prompt)
                    page.get_by_role("button", name="Send ↑").click()
                    reply = page.locator(".message.assistant")
                    expect(reply).to_contain_text("First chunk")
                    expect(page.get_by_role("button", name="Stop")).to_be_visible()
                    page.screenshot(path=evidence / f"{launch}-streaming.png")
                    provider.release.set()
                    expect(reply).to_contain_text("First chunk finished")
                    assert reply_completed(page, reply), "Reply did not complete successfully"
                    page.screenshot(path=evidence / f"{launch}-complete.png")
                    assert not chat_is_empty(page, "ollama"), "Fresh-chat check missed an existing conversation"

                    if launch == "restart":
                        # Emit the same text, then close the provider stream before [DONE].
                        provider.interrupt = True
                        provider.prompt = "Installed app interrupted stream"
                        page.locator("#message").fill(provider.prompt)
                        page.get_by_role("button", name="Send ↑").click()
                        interrupted = page.locator(".message.assistant").nth(1)
                        expect(interrupted).to_contain_text("First chunk finished")
                        expect(interrupted.get_by_text("Incomplete reply", exact=True)).to_be_visible()
                        expect(page.locator(".notice")).to_have_text("Provider stream interrupted.")
                        assert not reply_completed(page, interrupted), "Truncated stream passed the completion check"
                        print("Confirmed that a reply ending before [DONE] fails the completion check.")
        finally:
            provider.release.set()
            provider.shutdown()


def smoke_classic(pw, executable, profile, evidence):
    keep = {"HOME", "PATH", "DISPLAY", "XAUTHORITY", "TMP", "TEMP", "TMPDIR", "SYSTEMROOT",
            "WINDIR", "COMSPEC", "LOCALAPPDATA", "APPDATA", "USERPROFILE", "PROGRAMDATA",
            "HOMEDRIVE", "HOMEPATH", "GEMINI_API_KEY"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    if not env.get("GEMINI_API_KEY"):
        raise RuntimeError("Gemini credential is required")
    env["OMH_DESKTOP_DEVTOOLS"] = "1"
    with installed_window(pw, executable, profile, env) as page:
        page.locator("#chat-provider").select_option("gemini", timeout=45000)
        page.locator("#chat-input").fill("Reply with exactly the word ORBIT.")
        page.locator("#chat-send").click()
        expect(page.locator(".chat-message.assistant p")).to_contain_text(
            re.compile(r"\bORBIT\b", re.IGNORECASE), timeout=45000)
        assert not chat_is_empty(page, "gemini", classic=True), "Fresh-chat check missed an existing conversation"
    with installed_window(pw, executable, profile, env) as page:
        assert chat_is_empty(page, "gemini", classic=True), "Existing chat after restart"
        page.screenshot(path=evidence / "restart.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable")
    parser.add_argument("evidence", type=Path)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--classic-gemini", action="store_true")
    modes.add_argument("--check-controls", action="store_true")
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as profile, sync_playwright() as pw:
        if args.classic_gemini:
            smoke_classic(pw, args.executable, profile, args.evidence)
        else:
            smoke_streaming(pw, args.executable, profile, args.evidence, args.check_controls)
