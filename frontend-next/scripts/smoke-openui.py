"""Browser verification for the candidate OpenUI frontend.

Uses only mocked same-origin provider/runtime requests; no API keys or
model spending. Captures genuine Chromium renderings at mobile and desktop.
"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

BASE=os.getenv("OMH_OPENUI_BASE","http://127.0.0.1:5181")
OUT=Path(os.getenv("OMH_OPENUI_SCREENSHOT_DIR","/tmp/omh-openui-screenshots"))
OUT.mkdir(parents=True,exist_ok=True)

def run(page,width):
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    async_state={
      "counts":{"queued":2,"running":1,"completed":7,"failed":0,"cancelled":0},
      "agents":[{"name":"reviewer","queued":1,"running":0}],
      "tasks":[{"id":"task-001","kind":"workspace.read","status":"completed","attempts":1}],
      "workspaces":["default","project-demo"],
      "memory":[{"id":"note-01","title":"Project notes","scope":"workspace"}],
      "workflowSteps":[{"id":"step-01","kind":"workspace.read","status":"completed"}],
      "plugins":[{"name":"omh-chat","version":"1.0.0","enabled":True}],
      "traces":[{"type":"task.completed","at":"2026-11-23T16:00:00Z"}],
      "evidenceMcp":{"name":"OpenMind Jailbreak Lab","enabled":True,"connected":True,"state":"connected","restarts":0,"lastError":None,"lastPingAt":"2026-11-23T21:00:00Z","tools":["omjb_status","omjb_list_runs","omjb_run_summary","omjb_pending_reviews","omjb_compare_runs"],"dbPath":"/tmp/evidence.db","pid":1234}
    }
    reply_text="**Hello** from OMH! 🌌\n\n```python\nprint('星')\n```"
    def handle_chat(route):
        request=route.request
        if request.method=="GET":
            route.fulfill(status=200,content_type="application/json",body='{"providers":[{"id":"openai","label":"OpenAI","model":"test-model","available":true},{"id":"anthropic","label":"Anthropic","model":"test-other","available":false}]}')
        else:
            route.fulfill(status=200,json={"provider":"openai","model":"test-model","text":reply_text})
    page.route("**/api/chat",handle_chat)
    page.route("**/api/state",lambda route:route.fulfill(status=200,json=async_state))
    page.route("**/api/session",lambda route:route.fulfill(status=200,json={"csrf":"mock-session-token"}))
    page.goto(BASE,wait_until="networkidle")
    expect(page.get_by_role("heading",name="Chat",exact=True)).to_be_visible()
    expect(page.get_by_role("heading",name="What can I help you build?")).to_be_visible()
    expect(page.locator("#chat-provider")).to_have_value("")
    # Sample the background itself while the composer is idle.
    current = "() => getComputedStyle(document.querySelector('.stage'), '::before').transform"
    page.emulate_media(reduced_motion="no-preference")
    first = page.evaluate(current)
    page.wait_for_function("first => (" + current + ")() !== first", arg=first)
    page.emulate_media(reduced_motion="reduce")
    assert page.evaluate(current) == "none"
    page.emulate_media(reduced_motion="no-preference")
    page.locator("#chat-provider").select_option("openai")
    expect(page.get_by_role("button",name="Send ↑")).to_be_disabled()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1"),"Horizontal overflow on "+str(width)
    assert page.locator(".composer").evaluate("el=>el.getBoundingClientRect().bottom<=innerHeight+2"),"Composer below fold"
    page.screenshot(path=str(OUT/{390:"omh-openui-mobile.png",768:"omh-openui-tablet.png",1440:"omh-openui-desktop.png"}[width]),full_page=True)

    if width < 600:
        toggle = page.get_by_role("button", name="Toggle navigation")
        expect(page.locator("#workspace-navigation")).to_be_hidden()
        toggle.focus()
        page.keyboard.press("Enter")
        expect(page.get_by_role("button", name="Chat", exact=True)).to_be_focused()
        page.keyboard.press("Escape")
        expect(page.locator("#workspace-navigation")).to_be_hidden()
        expect(toggle).to_be_focused()

    # Exercise rotation on the same page so draft and provider state must survive.
    if width == 390:
        page.locator("#message").fill("Rotation draft")
        for w, h in [(844,390),(390,844),(390,320),(390,844)]:
            page.set_viewport_size({"width":w,"height":h})
            expect(page.locator("#message")).to_have_value("Rotation draft")
            expect(page.locator("#chat-provider")).to_have_value("openai")
            assert page.locator(".composer").evaluate("el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight+2}"), f"Composer clipped at {w}x{h}"
            for name in ("Send ↑", "Add photos or files"):
                control = page.get_by_role("button", name=name, exact=True)
                expect(control).to_be_visible()
                assert control.evaluate("el=>{const r=el.getBoundingClientRect();return r.top>=0 && r.left>=0 && r.bottom<=innerHeight+2 && r.right<=innerWidth+2}"), f"{name} clipped at {w}x{h}"
            page.get_by_role("button",name="Settings",exact=True).click()
            expect(page.get_by_role("dialog")).to_be_visible()
            page.keyboard.press("Escape")
            expect(page.get_by_role("dialog")).to_have_count(0)
            page.screenshot(path=str(OUT/f"omh-rotation-{w}x{h}.png"),full_page=True)
        page.locator("#message").fill("")

    for label in ["Settings", "Connect"]:
        opener = page.get_by_role("button", name=label, exact=True)
        opener.focus()
        page.keyboard.press("Enter")
        dialog = page.get_by_role("dialog")
        expect(dialog.get_by_role("button", name="Close", exact=True)).to_be_focused()
        expect(dialog.locator('a[href="/classic"]')).to_have_count(0)
        page.keyboard.press("Tab")
        assert dialog.evaluate("el => el.contains(document.activeElement)")
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(opener).to_be_focused()

    page.locator("#message").fill("Say hello")
    page.get_by_role("button",name="Send ↑").click()
    reply = page.locator(".message.assistant > .message-body")
    expect(reply).to_contain_text("Hello from OMH! 🌌")
    expect(reply).to_contain_text("print('星')")
    assistant = page.locator(".message.assistant")
    footer = assistant.locator(".reply-copy-footer")
    copy = footer.get_by_role("button", name="Copy reply", exact=True)
    status = footer.locator(".reply-copy-status")
    expect(copy).to_be_visible()
    expect(footer.get_by_role("button")).to_have_count(1)
    expect(assistant.get_by_role("button", name="Download reply", exact=True)).to_have_count(0)
    expect(assistant.get_by_role("button", name="Download output-1.py", exact=True)).to_have_count(0)
    downloads=[]
    page.on("download",lambda item:downloads.append(item.suggested_filename))
    # Use an ordinary click and a native paste in this disposable fixture browser.
    # No clipboard-read permission or app fallback is granted.
    page.bring_to_front()
    copy.click()
    expect(status).to_have_text("Copied.")
    editor=page.locator("#message")
    expect(editor).to_have_value("")
    editor.focus()
    page.keyboard.press("Control+V")
    expect(editor).to_have_value(reply_text)
    editor.fill("")
    assert downloads==[],"Copy emitted an unexpected download"

    # Seed different synthetic text so an erroneous write of the reply on a
    # denied click cannot pass by leaving the earlier reply on the clipboard.
    sentinel="clipboard-denied fixture sentinel"
    editor.fill(sentinel)
    editor.focus()
    page.keyboard.press("Control+A")
    page.keyboard.press("Control+C")
    editor.fill("")
    editor.focus()
    page.keyboard.press("Control+V")
    expect(editor).to_have_value(sentinel)
    editor.fill("")

    # A programmatically invoked button is not a user gesture and cannot copy.
    copy.evaluate("button=>button.click()")
    expect(status).to_have_text("Couldn't copy. Select and copy the reply manually.")
    editor.focus()
    page.keyboard.press("Control+V")
    expect(editor).to_have_value(sentinel)
    editor.fill("")

    copy.click()
    expect(status).to_have_text("Copied.")
    editor.fill(sentinel)
    editor.focus()
    page.keyboard.press("Control+A")
    page.keyboard.press("Control+C")
    editor.fill("")
    # Force only Chromium clipboard-write denial within this browser context.
    # The same real button must report failure, not pretend to copy.
    cdp=page.context.new_cdp_session(page)
    context_id=cdp.send("Target.getTargetInfo")["targetInfo"]["browserContextId"]
    cdp.send("Browser.setPermission",{
        "permission":{"name":"clipboard-write"},"setting":"denied",
        "origin":page.evaluate("location.origin"),"browserContextId":context_id})
    try:
        copy.click()
        expect(status).to_have_text("Couldn't copy. Select and copy the reply manually.")
        assert downloads==[],"Denied copy emitted an unexpected download"
        editor.focus()
        page.keyboard.press("Control+V")
        expect(editor).to_have_value(sentinel)  # a denied click cannot replace the sentinel
        editor.fill("")
    finally:
        cdp.send("Browser.resetPermissions",{"browserContextId":context_id})
        cdp.detach()

    # Fenced code remains part of copied Markdown, not a separate download.
    expect(footer.get_by_role("button")).to_have_count(1)
    assert downloads==[],"Reply footer emitted an unexpected download"
    assert "mock-session-token" not in page.locator("body").inner_text()
    page.get_by_role("button",name="+ New").click()
    expect(page.get_by_role("heading",name="What can I help you build?")).to_be_visible()

    if width<600:
        page.get_by_role("button",name="Toggle navigation").click()
    page.get_by_role("button",name="Tasks",exact=True).click()
    expect(page.get_by_role("heading",name="Tasks",exact=True)).to_be_visible()
    expect(page.get_by_text("workspace.read")).to_be_visible()
    if width<600:
        page.get_by_role("button",name="Toggle navigation").click()
    page.get_by_role("button",name="Plugins",exact=True).click()
    expect(page.locator(".runtime-record").get_by_text("omh-chat", exact=True)).to_be_visible()
    expect(page.locator(".evidence-card .runtime-list-title strong")).to_have_text("OpenMind Jailbreak Lab")
    expect(page.locator(".evidence-card .runtime-status.connected")).to_have_text("connected")
    expect(page.get_by_text("5 read-only tools")).to_be_visible()
    unexpected_dialogs=[]
    def reject_native_dialog(dialog):
        unexpected_dialogs.append(dialog.type)
        dialog.dismiss()
    page.on("dialog",reject_native_dialog)
    def open_action(label, heading, admin=False):
        page.get_by_role("button",name=label,exact=True).click()
        dialog=page.get_by_role("dialog")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("heading",name=heading,exact=True)).to_be_visible()
        field=dialog.locator("#runtime-admin-token")
        if admin:
            expect(field).to_have_attribute("type","password")
            expect(field).to_have_value("")
        else:
            expect(field).to_have_count(0)
        return dialog
    def confirm_action(dialog, endpoint):
        with page.expect_response(lambda r:r.url.endswith(endpoint) and r.request.method=="POST") as response:
            dialog.get_by_role("button",name="Confirm action",exact=True).click()
        expect(dialog).to_have_count(0)
        return response.value
    retry_requests=[]
    def retry_evidence(route):
        retry_requests.append(route.request.method)
        assert route.request.method=="POST"
        assert "x-omh-admin-token" not in route.request.headers
        assert route.request.post_data_json=={}
        assert route.request.headers.get("x-omh-csrf")=="mock-session-token"
        route.fulfill(status=200,json=async_state["evidenceMcp"])
    page.route("**/api/plugins/omjb/retry",retry_evidence)
    dialog=open_action("Retry connection","Retry evidence MCP connection?")
    dialog.get_by_role("button",name="Cancel",exact=True).click()
    expect(dialog).to_have_count(0)
    assert not retry_requests
    dialog=open_action("Retry connection","Retry evidence MCP connection?")
    assert confirm_action(dialog,"/api/plugins/omjb/retry").ok
    assert len(retry_requests)==1
    expect(page.get_by_role("button",name="Retry connection")).to_be_enabled()
    expect(page.locator(".evidence-card .runtime-status.connected")).to_have_text("connected")
    # Unified local controls: confirmation, CSRF and per-action admin credentials.
    async_state["tasks"]=[{"id":"task-queued","kind":"workspace.read","status":"queued","attempts":0}]
    async_state["schedules"]=[{"id":"schedule-1","kind":"workspace.read","enabled":False}]
    async_state["adminActionsAvailable"]=True
    def navigate(label):
        if width<600:
            page.get_by_role("button",name="Toggle navigation").click()
        page.get_by_role("button",name=label,exact=True).click()
        expect(page.get_by_role("heading",name=label,exact=True)).to_be_visible()
    def cancel_task(route):
        assert route.request.headers.get("x-omh-csrf")=="mock-session-token"
        assert "x-omh-admin-token" not in route.request.headers
        assert route.request.post_data_json=={"id":"task-queued"}
        async_state["tasks"][0]["status"]="cancelled"
        route.fulfill(status=200,json={"status":"cancelled"})
    page.route("**/api/tasks/cancel",cancel_task)
    navigate("Tasks")
    page.get_by_role("button",name="Refresh").click()
    dialog=open_action("Cancel queued task","Cancel queued task?")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    assert async_state["tasks"][0]["status"]=="queued"
    dialog=open_action("Cancel queued task","Cancel queued task?")
    assert confirm_action(dialog,"/api/tasks/cancel").ok
    expect(page.locator(".runtime-status.cancelled")).to_be_visible()
    expect(page.get_by_role("button",name="Cancel queued task",exact=True)).to_have_count(0)
    def resume_schedule(route):
        assert route.request.headers.get("x-omh-csrf")=="mock-session-token"
        assert route.request.headers.get("x-omh-admin-token")=="fixture-admin-token"
        assert route.request.post_data_json=={"id":"schedule-1"}
        async_state["schedules"][0]["enabled"]=True
        route.fulfill(status=200,json={"enabled":True})
    page.route("**/api/schedules/resume",resume_schedule)
    navigate("Schedules")
    dialog=open_action("Resume schedule (admin)","Resume schedule (admin)?",admin=True)
    dialog.get_by_label("Local administrator token").fill("fixture-cancelled-token")
    dialog.get_by_role("button",name="Cancel",exact=True).click()
    expect(dialog).to_have_count(0)
    assert not async_state["schedules"][0]["enabled"]
    dialog=open_action("Resume schedule (admin)","Resume schedule (admin)?",admin=True)
    dialog.get_by_label("Local administrator token").fill("fixture-admin-token")
    assert confirm_action(dialog,"/api/schedules/resume").ok
    expect(page.get_by_role("button",name="Pause schedule",exact=True)).to_be_visible()
    expect(page.locator("#runtime-admin-token")).to_have_count(0)
    assert not unexpected_dialogs,"Unexpected native dialog: "+str(unexpected_dialogs)
    assert "fixture-admin-token" not in page.locator("body").inner_text()
    assert not errors,"Browser exceptions: "+str(errors)

with sync_playwright() as pw:
    browser=pw.chromium.launch()
    for width,height in [(390,844),(768,1024),(1440,900)]:
        context=browser.new_context(viewport={"width":width,"height":height},device_scale_factor=1)
        run(context.new_page(),width)
        context.close()
    browser.close()
print("OpenUI responsive smoke: mobile, tablet and desktop passed")
