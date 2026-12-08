"""Exercise the installed dashboard with a temporary workspace in Chromium or WebKit."""
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CONTENT = {"agents": "reviewer", "workflows": "Depends on", "tasks": "workspace.read",
           "memory": "Build conventions", "skills": "build-review", "plugins": "trace-index",
           "traces": "memory.updated", "sandbox": "sandbox.exec", "schedules": "Every 60 s",
           "workspaces": "reviewer"}
TABS = {"console": "runtime status", "workspaces": "reviewer", "schedules": "Every 60 s",
        "traces": "memory.updated"}


def seed(cli):
    step = {"kind": "workspace.read", "input": {"path": "notes.txt"}}
    cli("task:add", step)
    assert cli("task:run")["status"] == "completed"
    cli("task:add", {"kind": "workspace.read", "input": {"path": "missing.txt"}})
    assert cli("task:run")["status"] == "failed"
    task = cli("task:add", step)
    cli("task:cancel", {"id": task["id"]})
    cli("workflow:submit", {"name": "review", "steps": [step, {"kind": "sandbox.exec", "input": {}}]})
    cli("task:add", {"kind": "agent.run", "input": {"agent": "reviewer", "prompt": "test"}})
    cli("schedule:add", {**step, "everyMs": 60000})
    cli("workspace:create", {"id": "reviewer"})
    cli("memory:add", {"title": "Build conventions", "content": "private-note", "approved": True})
    cli("skill:propose", {"name": "build-review", "description": "Build checks", "instructions": "private-skill"})
    cli("skill:propose", {"name": "approve-check", "description": "Safe review", "instructions": "Validate build output"})
    cli("plugin:register", {"name": "trace-index", "version": "1.0.0", "description": "private-plugin", "approved": True})
    cli("plugin:enable", {"name": "trace-index", "approved": True})


def navigate(page, label, mobile=False):
    if mobile:
        page.get_by_role("button", name="Toggle navigation").click()
    page.get_by_role("button", name=label, exact=True).click()
    expect(page.get_by_role("heading", name=label, exact=True)).to_be_visible()


def exercise(page, url, mobile):
    page.goto(url)
    expect(page.get_by_role("heading", name="Chat", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Send ↑")).to_be_disabled()
    expect(page.locator("#chat-provider")).to_be_visible()
    expect(page.locator("#message")).to_be_visible()
    assert page.locator(".composer").evaluate("el => el.getBoundingClientRect().bottom <= innerHeight + 2")
    if mobile:
        toggle = page.get_by_role("button", name="Toggle navigation")
        toggle.focus()
        page.keyboard.press("Enter")
        expect(page.get_by_role("button", name="Chat", exact=True)).to_be_focused()
        page.keyboard.press("Escape")
        expect(toggle).to_be_focused()
    for label, expected in {"Workspace":"reviewer","Agents":"reviewer","Tasks":"workspace.read",
                            "Memory":"Build conventions","Workflows":"sandbox.exec",
                            "Schedules":"workspace.read","Skills":"build-review",
                            "Sandbox":"sandbox.exec","Plugins":"trace-index","Logs":"memory.updated"}.items():
        navigate(page, label, mobile)
        records = page.get_by_role("region", name=label+" records")
        expect(records).to_contain_text(expected)
        assert "private-note" not in records.inner_text()
        assert "private-skill" not in records.inner_text()
        assert "private-plugin" not in records.inner_text()
    navigate(page, "Memory", mobile)
    search = page.get_by_role("searchbox")
    search.fill("BUILD CONVENTIONS")
    expect(page.locator(".runtime-record")).to_have_count(1)
    search.fill("no-such-record")
    expect(page.get_by_text("No records match this view.")).to_be_visible()
    search.fill("")
    navigate(page, "Tasks", mobile)
    for status in ["queued","cancelled","completed","failed"]:
        page.get_by_label("Status", exact=True).select_option(status)
        assert page.locator(".runtime-record").count() > 0
        for actual in page.locator(".runtime-record .runtime-status").all_text_contents():
            assert actual == status
    page.get_by_label("Status", exact=True).select_option("all")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


def run(root):
    home = root / "home"
    config = home / ".config/opencode"
    config.mkdir(parents=True)
    shutil.copy(ROOT / "opencode.json", config)
    env = {**os.environ, "HOME": str(home), "XDG_CONFIG_HOME": str(home / ".config"), "OMH_STATE_DIR": str(root / "state"),
           "OMH_WORKSPACE": str(root), "OMH_TRACE": "1", "OMH_DASHBOARD_PORT": "0",
           "OMH_DASHBOARD_ADMIN_TOKEN": "test-only-admin-token-00000000000000000000"}
    subprocess.run(["npm", "install", "--no-audit", "--no-fund"], cwd=ROOT / "frontend-next", check=True)
    subprocess.run(["npm", "run", "build"], cwd=ROOT / "frontend-next", check=True)
    subprocess.run(["node", ROOT / "scripts/install-omh-runtime.mjs"], env=env, check=True, capture_output=True)
    scripts = config / "omh-runtime/scripts"

    def cli(action, data=None):
        return json.loads(subprocess.check_output(["node", scripts / "omh-runtime.mjs", action, json.dumps(data or {})], env=env))

    (root / "notes.txt").write_text("Smoke-test workspace.")
    server = subprocess.Popen(["node", scripts / "omh-dashboard.mjs"], env=env, stdout=subprocess.PIPE, text=True)
    try:
        url = server.stdout.readline().strip().split()[-1]
        with sync_playwright() as playwright:
            engine = os.environ.get("OMH_SMOKE_BROWSER", "chromium")
            if engine == "webkit":
                browser = playwright.webkit.launch()
            elif engine == "chromium":
                chrome = os.environ.get("CHROME_BIN") or shutil.which("chromium") or shutil.which("google-chrome")
                browser = playwright.chromium.launch(executable_path=chrome)
            else:
                raise ValueError(f"Unsupported dashboard smoke browser: {engine}")
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(url)
            assert page.request.get(url + "/classic").status == 404
            navigate(page, "Tasks")
            expect(page.get_by_text("No records match this view.")).to_be_visible()
            seed(cli)
            for label, width, height in [("desktop", 1280, 720), ("mobile", 390, 844)]:
                page.set_viewport_size({"width": width, "height": height})
                exercise(page, url, label == "mobile")
                output = os.environ.get("OMH_SCREENSHOT_DIR")
                if output:
                    page.evaluate("document.fonts.ready")
                    page.screenshot(path=Path(output) / f"omh-dashboard-{label}.png", full_page=True)
            for width in [320, 720, 768, 930, 1024, 1440]:
                page.set_viewport_size({"width": width, "height": 800})
                assert page.evaluate("document.documentElement.scrollWidth === innerWidth"), width

            # Dashboard actions are wired to the real queue and retain confirmation gates.
            page.set_viewport_size({"width": 1280, "height": 720})
            navigate(page, "Tasks")
            page.on("dialog", lambda dialog: dialog.accept("test-only-admin-token-00000000000000000000" if dialog.type == "prompt" else None))
            retry = page.get_by_role("button", name="retry", exact=True).first
            expect(retry).to_be_visible()
            retry_id = retry.locator("..").get_attribute("data-record-id")
            assert retry_id
            with page.expect_response(lambda response: response.url.endswith("/api/tasks/retry") and response.request.method == "POST") as action_response:
                retry.click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            cancel = page.locator(".runtime-record").filter(has=page.get_by_role("button", name="cancel", exact=True)).and_(page.locator("[data-record-id='" + retry_id + "']")).get_by_role("button", name="cancel", exact=True)
            expect(cancel).to_be_visible()
            with page.expect_response(lambda response: response.url.endswith("/api/tasks/cancel") and response.request.method == "POST") as action_response:
                cancel.click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert cli("task:list") and next(t for t in cli("task:list") if t["id"] == retry_id)["status"] == "cancelled"
            navigate(page, "Schedules")
            with page.expect_response(lambda response: response.url.endswith("/api/schedules/pause") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="pause", exact=True).click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert cli("schedule:list")[0]["enabled"] is False
            navigate(page, "Plugins")
            with page.expect_response(lambda response: response.url.endswith("/api/plugins/disable") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="disable", exact=True).click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert cli("plugin:list")[0]["enabled"] is False
            navigate(page, "Skills")
            with page.expect_response(lambda response: response.url.endswith("/api/skills/reject") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="reject", exact=True).first.click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert any(p["status"] == "rejected" for p in cli("skill:proposals"))
            # An admin token is needed for restoring paused or disabled capabilities.
            navigate(page, "Schedules")
            with page.expect_response(lambda response: response.url.endswith("/api/schedules/resume") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="resume", exact=True).click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert cli("schedule:list")[0]["enabled"] is True
            navigate(page, "Plugins")
            with page.expect_response(lambda response: response.url.endswith("/api/plugins/enable") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="enable", exact=True).click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert cli("plugin:list")[0]["enabled"] is True
            navigate(page, "Skills")
            with page.expect_response(lambda response: response.url.endswith("/api/skills/accept") and response.request.method == "POST") as action_response:
                page.get_by_role("button", name="accept", exact=True).click()
            assert action_response.value.ok, action_response.value.status
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            assert any(p["status"] == "accepted" for p in cli("skill:proposals"))
            navigate(page, "Workspace")
            page.get_by_role("button", name="↻ Refresh").click()
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()

            # A damaged store is quarantined and the dashboard recovers
            # automatically (Connected, empty queue), preserving the corrupt
            # file aside — but it must show a recovery warning, not imply
            # a healthy empty queue. The warning persists until the
            # quarantined file is cleared; restoring the tasks file and
            # clearing the quarantine brings the tasks back and clears it.
            path = root / "state/tasks.json"
            expected_counts = page.locator(".runtime-metric strong").all_text_contents()
            assert sum(map(int, expected_counts)) == len(cli("task:list"))
            assert sum(map(int, expected_counts)) > 0
            previous = path.read_bytes()
            path.write_text("{")
            page.get_by_role("button", name="↻ Refresh").click()
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            expect(page.locator(".runtime-metric strong")).to_have_text(["0"]*5)
            expect(page.get_by_role("alert")).to_contain_text("State recovered")
            expect(page.get_by_role("alert")).to_contain_text("tasks.json")
            quarantined = list((root / "state").glob("tasks.json.corrupt-*"))
            assert len(quarantined) == 1, quarantined
            assert quarantined[0].read_bytes() == b"{"
            path.write_bytes(previous)
            page.get_by_role("button", name="↻ Refresh").click()
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            expect(page.locator(".runtime-metric strong")).to_have_text(expected_counts)
            # Warning persists while the quarantined file is still on disk.
            expect(page.get_by_role("alert")).to_contain_text("State recovered")
            for q in quarantined:
                q.unlink()
            page.get_by_role("button", name="↻ Refresh").click()
            expect(page.get_by_role("button", name="↻ Refresh")).to_be_enabled()
            expect(page.locator(".runtime-metric strong")).to_have_text(expected_counts)
            expect(page.get_by_role("alert")).to_be_hidden()
            assert not errors, errors
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="omh-dashboard-") as tmp:
        run(Path(tmp))
    print("Installed dashboard passed navigation, feature, filter, keyboard, responsive layout and recovery checks.")
