"""Exercise the built OMH dashboard with a deterministic two-part provider reply."""
import os
from time import monotonic
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright, expect

def wait_for_scroll(page, condition):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        if page.evaluate(condition):
            return
        page.evaluate("new Promise(requestAnimationFrame)")
    raise AssertionError("Conversation failed to reach the expected scroll position")


with TemporaryDirectory() as state, sync_playwright() as playwright:
    with Popen(["node", Path(__file__).with_name("stream-fixture.mjs"), state],
               stdin=PIPE, stdout=PIPE, text=True) as server:
        try:
            url = server.stdout.readline().strip()
            browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
            page = browser.new_page(color_scheme="light", reduced_motion="no-preference")
            submissions = []
            page.on("request", lambda req: submissions.append(req.post_data_json)
                    if req.method == "POST" and req.url == url + "/api/chat" else None)
            page.goto(url)
            page.set_viewport_size({"width": 750, "height": 260})
            for control in page.locator(".suggestions button, #message, .composer button, #chat-provider").all():
                assert control.evaluate("""el => {
                    const r = el.getBoundingClientRect();
                    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                    return r.top >= 0 && r.bottom <= innerHeight && el.contains(hit);
                }"""), "Landscape chat control is clipped or covered"
            page.get_by_role("button", name="Review some code").click()
            expect(page.locator("#message")).to_have_value("Review some code")
            page.set_viewport_size({"width": 1280, "height": 720})
            page.locator("#chat-provider").select_option("ollama")
            page.locator("#message").fill("Show a progress report")
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Visible before completion", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="+ New")).to_be_disabled()
            # Dark replies must remain readable even on a light-mode device
            # when the dashboard CSP blocks runtime-injected style elements.
            title = page.get_by_text("Visible before completion", exact=True)
            assert title.evaluate("""el => {
                const ctx = document.createElement('canvas').getContext('2d');
                ctx.fillStyle = getComputedStyle(el).color;
                ctx.fillRect(0, 0, 1, 1);
                return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).every(v => v > 180);
            }""")
            stage = page.locator(".stage")
            before = stage.evaluate("el => getComputedStyle(el, '::before').transform")
            page.wait_for_function("start => getComputedStyle(document.querySelector('.stage'), '::before').transform !== start", arg=before)
            server.stdin.write("finish\n")
            server.stdin.flush()
            expect(page.get_by_role("cell", name="Finished")).to_be_visible()
            expect(page.get_by_role("button", name="+ New")).to_be_enabled()
            page.get_by_role("button", name="+ New").click()
            composer = page.locator("#message")
            composer.fill("Start another report")
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Visible before completion", exact=True)).to_be_visible()
            composer.fill("My next question")
            page.get_by_role("button", name="Stop", exact=True).click()
            expect(page.get_by_text("Reply stopped.", exact=True)).to_be_visible()
            expect(composer).to_have_value("My next question")
            expect(page.get_by_role("button", name="Send ↑")).to_be_enabled()
            assert len(submissions) == 2, "Stop submitted an extra request"
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Visible before completion", exact=True)).to_be_visible()
            assert submissions[-1]["messages"] == [{"role":"user","content":"My next question"}]
            server.stdin.write("finish\n")
            server.stdin.flush()
            expect(page.get_by_role("cell", name="Finished")).to_be_visible()
            page.get_by_role("button", name="+ New").click()
            composer.fill("Long report")
            page.get_by_role("button", name="Send ↑").click()
            report = page.locator(".message.assistant").first
            expect(report).to_contain_text("Report end.")
            original = report.inner_text()
            assert len(original) > 8000
            composer.fill("Summarize the ending")
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Summary delivered.", exact=True)).to_be_visible()
            assert report.inner_text() == original
            context = submissions[-1]["messages"][-2]
            assert context["role"] == "assistant"
            assert context["content"].startswith("Report start.") and context["content"].endswith("Report end.")
            assert len(context["content"]) <= 8000
            page.get_by_role("button", name="+ New").click()
            composer.fill("Disconnect mid-reply")
            page.get_by_role("button", name="Send ↑").click()
            partial = page.get_by_text("A visible partial answer.", exact=True)
            expect(partial).to_be_visible()
            server.stdin.write("disconnect\n")
            server.stdin.flush()
            expect(page.get_by_role("button", name="+ New")).to_be_enabled()
            expect(partial).to_be_visible()
            expect(page.get_by_text("Incomplete reply", exact=True)).to_be_visible()
            expect(composer).to_have_value("Disconnect mid-reply")
            composer.fill("Summarize the ending")
            page.get_by_role("button", name="Send ↑").click()
            expect(page.get_by_text("Summary delivered.", exact=True)).to_be_visible()
            assert submissions[-1]["messages"] == [{"role":"user","content":"Summarize the ending"}]
            expect(partial).to_be_visible()
            page.get_by_role("button", name="+ New").click()
            composer.fill("Scroll through a report")
            page.get_by_role("button", name="Send ↑").click()
            log = page.get_by_role("log", name="Conversation")
            at_bottom = """() => {
                const el=document.querySelector('.conversation');
                return el.scrollTop > 0 && el.scrollHeight-el.clientHeight-el.scrollTop <= 2;
            }"""
            wait_for_scroll(page, at_bottom)
            log.hover()
            page.mouse.wheel(0, -10000)
            wait_for_scroll(page, "document.querySelector('.conversation').scrollTop === 0")
            server.stdin.write("middle\n")
            server.stdin.flush()
            expect(log).to_contain_text("Middle")
            # Allow the browser to paint and dispatch any scheduled scroll.
            page.evaluate("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))")
            assert log.evaluate("el=>el.scrollTop") == 0, "New text displaced the reader"
            page.mouse.wheel(0, 10000)
            wait_for_scroll(page, at_bottom)
            server.stdin.write("closing\n")
            server.stdin.flush()
            expect(log).to_contain_text("Closing")
            expect(page.get_by_role("button", name="+ New")).to_be_enabled()
            wait_for_scroll(page, at_bottom)
            page.get_by_role("button", name="+ New").click()
            for turn in range(1, 10):
                composer.fill(f"History turn {turn}")
                page.get_by_role("button", name="Send ↑").click()
                expect(log.get_by_text(f"Answer {turn}", exact=True)).to_be_visible()
            expect(log.get_by_role("article")).to_have_count(18)
            expect(log.get_by_text("History turn 1", exact=True)).to_have_count(1)
            expect(log.get_by_text("Answer 1", exact=True)).to_have_count(1)
            sent = submissions[-1]["messages"]
            assert len(sent) == 15
            assert sent[0] == {"role":"user","content":"History turn 2"}
            assert sent[-1] == {"role":"user","content":"History turn 9"}
            # A failed provider lookup must not sever the active conversation.
            composer.fill("History turn 10")
            def refresh_providers():
                page.get_by_role("button", name="Connect", exact=True).click()
                page.get_by_role("button", name="Refresh providers").click()

            page.route("**/api/chat", lambda route: route.fulfill(status=503, json={"error":"Lookup unavailable"}), times=1)
            refresh_providers()
            expect(page.get_by_text("Lookup unavailable", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Send ↑")).to_be_disabled()
            refresh_providers()
            expect(page.locator("#chat-provider")).to_have_value("ollama")
            expect(composer).to_have_value("History turn 10")
            expect(log.get_by_role("article")).to_have_count(18)
            page.get_by_role("button", name="Send ↑").click()
            expect(log.get_by_text("Answer 10", exact=True)).to_be_visible()
            assert submissions[-1]["messages"][-2] == {"role":"assistant","content":"Answer 9"}
            page.route("**/api/chat", lambda route: route.fulfill(json={"providers":[]}), times=1)
            refresh_providers()
            expect(page.locator("#chat-provider")).to_have_value("")
            composer.fill("Another question")
            expect(page.get_by_role("button", name="Send ↑")).to_be_disabled()
            page.get_by_role("button", name="+ New").click()
            expect(log.get_by_role("article")).to_have_count(0)
            browser.close()
        finally:
            server.terminate()
