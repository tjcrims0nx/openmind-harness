"""Run against the built desktop React entry. Browser fixture supplies only the
desktop checkpoint shape, not Electron IPC, the keyring or a real AI provider.
Network, chat rendering and OpenUI streaming go through the local dashboard.
Set OMH_VISUAL_EVIDENCE to save screenshots. Requires playwright + Chromium.
"""
import os
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def verify(page, url, server, out):
    external, errors = [], []
    page.on("request", lambda r: external.append(r.url) if
            urlsplit(r.url).hostname not in (None, "127.0.0.1") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("""window.omhDesktopChat = Object.freeze({
        read:()=>null, privacy:()=>null, write:()=>true, changePrivacy:()=>null
    })""")
    page.goto(url)
    field = page.locator(".violet-field")
    edge = page.locator(".chrome-edge")
    composer = page.get_by_role("textbox", name="Send a message", exact=True)
    expect(field).to_be_visible()
    expect(edge).to_be_visible()
    for element in (field, edge):
        expect(element).to_have_attribute("aria-hidden", "true")
        assert element.evaluate("el => getComputedStyle(el).pointerEvents") == "none"
        assert element.evaluate("el => el.tabIndex") < 0
    assert field.evaluate("el=>getComputedStyle(el,'::before').animationIterationCount") == "1"
    assert field.evaluate("el=>getComputedStyle(el,'::after').backgroundSize") == "20px 20px"
    assert edge.evaluate("el=>getComputedStyle(el).height") == "1px"
    expect(field).to_have_attribute("data-renderer", "webgl")
    box = field.bounding_box()
    page.mouse.move(box["x"] + box["width"] * .86, box["y"] + box["height"] * .25)
    page.wait_for_function("parseFloat(document.querySelector('.violet-field').style.getPropertyValue('--field-x')) > 5")
    assert field.evaluate("e=>parseFloat(e.style.getPropertyValue('--field-x')) <= 12")
    page.mouse.move(1, 1)
    page.wait_for_function("parseFloat(document.querySelector('.violet-field').style.getPropertyValue('--field-x')) === 0")
    # Provider changes intentionally start a blank conversation. Select before drafting.
    page.locator("#chat-provider").select_option("ollama")
    page.get_by_role("button", name="Plan a project").focus()
    expect(page.get_by_role("button", name="Plan a project")).to_be_focused()
    page.keyboard.press("Enter")
    expect(composer).to_have_value("Plan a project")
    if out: page.screenshot(path=out / "desktop-welcome.png", animations="disabled")
    field.locator("canvas").evaluate("c=>c.getContext('webgl').getExtension('WEBGL_lose_context').loseContext()")
    expect(field).to_have_attribute("data-renderer", "css")
    expect(field.locator("svg")).to_be_visible()

    page.emulate_media(reduced_motion="reduce")
    assert field.evaluate("el=>getComputedStyle(el,'::before').animationName") == "none"
    expect(field).to_be_visible()
    page.emulate_media(forced_colors="active")
    expect(field).to_be_hidden()
    expect(edge).to_be_hidden()
    expect(composer).to_be_visible()
    page.emulate_media(forced_colors="none")
    expect(edge).to_be_visible()

    page.get_by_role("button", name="Settings", exact=True).click()
    expect(page.get_by_role("heading", name="Settings", exact=True)).to_be_visible()
    expect(field).to_have_count(0)
    expect(edge).to_have_count(0)
    page.get_by_role("button", name="Done", exact=True).click()
    expect(composer).to_have_value("Plan a project")
    page.get_by_role("button", name="Send ↑").click()
    expect(page.get_by_text("Visible before completion", exact=True)).to_be_visible()
    expect(field).to_have_count(0)
    expect(edge).to_be_visible()
    expect(page.get_by_role("button", name="Stop", exact=False)).to_be_visible()
    server.stdin.write("finish\n")
    server.stdin.flush()
    expect(page.get_by_role("cell", name="Finished")).to_be_visible()
    expect(page.locator(".orb-purple[data-drifting=true]")).to_be_visible()
    if out: page.screenshot(path=out / "desktop-reply.png", animations="disabled")
    page.get_by_role("button", name="+ New").click()
    expect(field).to_be_visible()
    for w, h in ((480, 740), (1024, 650), (1440, 900)):
        page.set_viewport_size({"width": w, "height": h})
        assert composer.evaluate("e=>{const r=e.getBoundingClientRect();return r.bottom<=innerHeight && r.right<=innerWidth}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
        if out and w == 480: page.screenshot(path=out / "desktop-compact.png", animations="disabled")
    assert not errors, errors
    assert not external, external


if __name__ == "__main__":
    output = os.getenv("OMH_VISUAL_EVIDENCE")
    out = Path(output) if output else None
    if out: out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as state, sync_playwright() as pw:
        with Popen(["node", Path(__file__).with_name("stream-fixture.mjs"), state],
                   stdin=PIPE, stdout=PIPE, text=True) as server:
            try:
                url = server.stdout.readline().strip()
                assert url.startswith("http://127.0.0.1:"), url
                browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"),
                        args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                verify(page, url, server, out)
                portable = browser.new_page()
                portable.goto(url)
                expect(portable.get_by_role("heading", name="What can I help you build?")).to_be_visible()
                expect(portable.locator(".violet-field,.chrome-edge")).to_have_count(0)
                browser.close()
            finally:
                server.terminate()
    print("PASS: separate decorative primitives; no pointer/focus interception; native welcome/reply/New; live two-part fixture; reduced/forced-color modes; viewport fit; no new external requests; portable path unchanged.")
