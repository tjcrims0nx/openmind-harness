"""Exercise the installed Electron app against a loopback streaming provider."""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from subprocess import Popen
import sys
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
        self.wfile.write(b"data: [DONE]\n\n")


def debug_url(profile, process):
    deadline = monotonic() + 45
    while monotonic() < deadline and process.poll() is None:
        try:
            port = int((profile / "DevToolsActivePort").read_text().splitlines()[0])
            url = f"http://127.0.0.1:{port}"
            with urlopen(url + "/json/version", timeout=1):
                return url
        except (OSError, IndexError, ValueError):
            sleep(0.2)
    raise RuntimeError(f"Installed app did not start (exit {process.poll()})")


def main(executable, evidence):
    evidence.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", 11434), Provider) as provider, TemporaryDirectory() as root:
        Thread(target=provider.serve_forever, daemon=True).start()
        profile = Path(root) / "profile"
        profile.mkdir()
        with sync_playwright() as pw:
            for launch in ("first", "restart"):
                provider.prompt = "Installed app smoke " + launch
                provider.release = Event()
                (profile / "DevToolsActivePort").unlink(missing_ok=True)
                env = dict(os.environ, OMH_OLLAMA_MODEL="fixture:local", OMH_DESKTOP_DEVTOOLS="1")
                with Popen([executable, f"--user-data-dir={profile}", "--remote-debugging-port=0",
                            "--remote-debugging-address=127.0.0.1", "--disable-gpu"], env=env) as process:
                    try:
                        browser = pw.chromium.connect_over_cdp(debug_url(profile, process))
                        context = browser.contexts[0]
                        page = context.pages[0] if context.pages else context.wait_for_event("page")
                        page.locator("#chat-provider").select_option("ollama", timeout=45000)
                        expect(page.locator(".message")).to_have_count(0)
                        page.locator("#message").fill(provider.prompt)
                        page.get_by_role("button", name="Send ↑").click()
                        reply = page.locator(".message.assistant")
                        expect(reply).to_contain_text("First chunk")
                        expect(page.get_by_role("button", name="Stop")).to_be_visible()
                        page.screenshot(path=evidence / f"{launch}-streaming.png")
                        provider.release.set()
                        expect(reply).to_contain_text("First chunk finished")
                        expect(page.get_by_role("button", name="+ New")).to_be_enabled()
                        page.screenshot(path=evidence / f"{launch}-complete.png")
                        page.close()
                        if process.wait(timeout=30) != 0:
                            raise RuntimeError("Installed app exited unsuccessfully")
                    finally:
                        provider.release.set()
                        if process.poll() is None:
                            process.kill()
        provider.shutdown()


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
