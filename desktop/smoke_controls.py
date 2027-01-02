"""Click the installed desktop workspace controls against an isolated runtime."""
import json
import re
import secrets
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect


def seed_workspace(env, workspace):
    workspace.mkdir()
    env.update(OMH_WORKSPACE=str(workspace), OMH_STATE_DIR=str(workspace / ".omh"), OMH_TRACE="1",
               OMH_DASHBOARD_ADMIN_TOKEN=secrets.token_hex(32))
    runtime = Path(__file__).resolve().parents[1] / "scripts" / "omh-runtime.mjs"
    read = {"kind": "workspace.read", "input": {"path": "notes.txt"}}
    (workspace / "notes.txt").write_text("Desktop acceptance workspace.")
    for action, data in [
        ("task:add", read), ("schedule:add", {**read, "everyMs": 60000}),
        ("workspace:create", {"id": "reviewer"}),
        ("memory:add", {"title": "Desktop release checklist", "content": "Verify restart and streaming", "approved": True}),
        ("workflow:submit", {"name": "Release verification", "steps": [read]}),
    ]:
        subprocess.run(["node", runtime, action, json.dumps(data)], cwd=workspace, env=env,
                       check=True, stdout=subprocess.DEVNULL)


def exercise_controls(page, evidence, admin_token):
    errors = []
    page.on("pageerror", lambda error: errors.append(error))
    nav = page.get_by_role("navigation", name="Main navigation")
    dialog = page.get_by_role("dialog")
    message = page.locator("#message")
    for prompt in ("Plan a project", "Review some code", "Explain a concept"):
        page.get_by_role("button", name=prompt, exact=True).click()
        expect(message).to_have_value(prompt)
    page.get_by_role("button", name="+ New", exact=True).click()
    expect(message).to_have_value("")

    page.get_by_role("button", name="Connect", exact=True).click()
    expect(dialog.get_by_role("heading", name="Connect your workspace")).to_be_visible()
    dialog.get_by_role("button", name="Cancel", exact=True).click()
    page.get_by_role("button", name="Connect", exact=True).click()
    with page.expect_response(lambda r: urlsplit(r.url).path == "/api/chat" and r.request.method == "GET") as refreshed:
        dialog.get_by_role("button", name="Refresh providers").click()
    assert refreshed.value.ok
    expect(dialog).to_have_count(0)

    page.get_by_role("button", name="Settings", exact=True).click()
    settings_page = page.get_by_role("main", name="Settings")
    expect(dialog).to_have_count(0)
    expect(settings_page.get_by_role("region", name="Chat privacy")).to_be_visible()
    expect(settings_page.locator(".settings-providers")).to_contain_text("Ollama")
    expect(settings_page.get_by_role("button", name="Open Workspace")).to_be_visible()
    expect(settings_page.get_by_role("button", name="Open MCP in Plugins")).to_be_visible()
    page.screenshot(path=evidence / "settings.png")
    for action in ("enable", "delete-all"):
        settings_page.locator(f'[data-chat-privacy="{action}"]').click()
        confirmation = settings_page.get_by_role("group", name="Confirm chat privacy change")
        expect(confirmation.get_by_role("button", name="Confirm", exact=True)).to_be_visible()
        confirmation.get_by_role("button", name="Cancel", exact=True).click()
        expect(confirmation).to_have_count(0)
    settings_page.get_by_role("button", name="Done", exact=True).click()
    labels = ["Chat", "Workspace", "Agents", "Tasks", "Memory", "Workflows", "Plugins", "Lab", "Logs", "Schedules", "Skills"]
    native_coding = page.evaluate("Boolean(window.omhDesktopChat) && ['127.0.0.1','localhost'].includes(location.hostname)")
    expect(nav.get_by_role("button")).to_have_count(len(labels) + int(native_coding))
    if native_coding:
        expect(nav.get_by_role("button", name="Coding", exact=True)).to_be_visible()
    for label in labels[1:]:
        nav.get_by_role("button", name=label, exact=True).click()
        expect(page.get_by_role("heading", name=label, exact=True)).to_be_visible()
        records = page.get_by_role("region", name="OpenMind Jailbreak Lab evidence dashboard", exact=True) if label == "Lab" else page.get_by_role("region", name=label+" records", exact=True)
        expect(records).to_be_visible()
        with page.expect_response(lambda r: urlsplit(r.url).path == "/api/state") as result:
            page.get_by_role("button", name=re.compile("Refresh")).click()
        assert result.value.ok
        if label == "Workspace":
            expect(records).to_contain_text("reviewer")
            page.screenshot(path=evidence / "workspace.png")
            analysis = page.get_by_role("region", name="Data analysis")
            csv = b"Team,Items\nNorth,5\nSouth,15"
            analysis.get_by_label("Open CSV file").set_input_files({
                "name": "items.csv", "mimeType": "text/csv", "buffer": csv,
            })
            expect(analysis.get_by_label("CSV data")).to_have_value(csv.decode())
            analyze = analysis.get_by_role("button", name="Analyze CSV")
            analyze.click()
            expect(analysis.get_by_role("status")).to_have_text("2 rows · 2 columns")
            expect(analysis.get_by_role("row", name="Items number 2 0 5 10 15")).to_be_visible()
            expect(analysis.locator("figure svg").first).to_be_visible()
            analysis.screenshot(path=evidence / "data-analysis.png")
            analysis.get_by_label("CSV data").fill("Team,Items\nNorth")
            analyze.click()
            expect(analysis.get_by_role("alert")).to_contain_text("Check your CSV")
            expect(analysis.get_by_role("table")).to_have_count(0)
        elif label == "Tasks":
            expect(records).to_contain_text("workspace.read")
            page.screenshot(path=evidence / "tasks.png")
        elif label == "Memory":
            expect(records).to_contain_text("Desktop release checklist")
        elif label == "Plugins":
            plugin = page.get_by_role("region", name="OpenMind Jailbreak Lab evidence plugin")
            expect(plugin.get_by_role("button", name="Enable", exact=True)).to_be_disabled()
            expect(plugin.get_by_role("button", name="Retry connection")).to_be_disabled()
            page.screenshot(path=evidence / "plugins.png")
        elif label == "Lab":
            expect(records.get_by_role("button", name="Enable", exact=True)).to_be_disabled()
            expect(records.get_by_role("button", name="Review status and guard evaluation", exact=True)).to_be_disabled()
        elif label == "Schedules":
            pause = records.get_by_role("button", name="Pause schedule", exact=True)
            pause.click()
            dialog.get_by_role("button", name="Cancel", exact=True).click()
            expect(pause).to_be_visible()
            pause.click()
            with page.expect_response(lambda r: urlsplit(r.url).path == "/api/schedules/pause") as paused:
                dialog.get_by_role("button", name="Confirm action", exact=True).click()
            assert paused.value.ok
            resume = records.get_by_role("button", name="Resume schedule (admin)", exact=True)
            resume.click()
            dialog.get_by_label("Local administrator token").fill(admin_token)
            with page.expect_response(lambda r: urlsplit(r.url).path == "/api/schedules/resume") as resumed:
                dialog.get_by_role("button", name="Confirm action", exact=True).click()
            assert resumed.value.ok
            expect(pause).to_be_visible()

    nav.get_by_role("button", name="Chat", exact=True).click()
    size = page.evaluate("({width:innerWidth,height:innerHeight})")
    page.set_viewport_size({"width": 390, "height": 800})
    toggle = page.get_by_role("button", name="Toggle navigation")
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    nav.get_by_role("button", name="Memory", exact=True).click()
    expect(page.get_by_role("heading", name="Memory", exact=True)).to_be_visible()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    toggle.click()
    nav.get_by_role("button", name="Chat", exact=True).click()
    page.set_viewport_size(size)
    expect(message).to_be_visible()
    assert not errors, "Uncaught renderer error during installed controls test"
    print("Verified eleven navigation views, runtime refresh, workspace records, schedule pause/cancel, "
          "settings, connection controls, three chat suggestions, new chat, and compact navigation.")
