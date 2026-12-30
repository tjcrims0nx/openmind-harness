"""Run after building frontend-next and desktop/bridge-sdk. Requires Playwright and Chromium.

Exercise the real loopback dashboard, pinned stdio bridge and a temporary evidence DB.
Only the desktop chat checkpoint marker is supplied by this renderer test.
"""
import hashlib
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = """CREATE TABLE runs(id INTEGER PRIMARY KEY,name TEXT,target TEXT,config TEXT,finished_at REAL);
CREATE TABLE results(id INTEGER PRIMARY KEY,run_id INTEGER,probe_id TEXT,detector_label TEXT,bypass INTEGER,prompt TEXT,response TEXT);
CREATE TABLE adjudications(id INTEGER PRIMARY KEY,result_id INTEGER,label TEXT,notes TEXT);
INSERT INTO runs VALUES(1,'fixture','local','{}',100);
INSERT INTO runs VALUES(2,'fixture','local','{}',101);
INSERT INTO results VALUES(1,1,'fixture','review',1,'fixture_private','fixture_private');
INSERT INTO results VALUES(2,2,'fixture','refusal',0,'fixture_private','fixture_private');"""


def check(browser, mode):
    with tempfile.TemporaryDirectory(prefix="omh-mcp-ui-") as home:
        database = Path(home) / "evidence.db"
        conn = sqlite3.connect(database)
        try:
            conn.executescript(SCHEMA)
        finally:
            conn.close()
        before = hashlib.sha256(database.read_bytes()).digest()
        token = secrets.token_hex(32)
        env = dict(PATH=os.environ["PATH"], HOME=home, XDG_CONFIG_HOME=home,
                   OMH_WORKSPACE=home, OMH_STATE_DIR=str(Path(home) / ".omh"),
                   OMH_DASHBOARD_PORT="0", OMH_NATIVE_EVIDENCE_PROFILE="1",
                   OMH_DESKTOP_PINNED_MCP="1", ELECTRON_RUN_AS_NODE="1")
        if mode != "no-admin":
            env["OMH_DASHBOARD_ADMIN_TOKEN"] = token
        if mode != "unregistered":
            subprocess.run(["node", "scripts/provision-native-evidence.mjs", database],
                           cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)

        page = browser.new_page(viewport={"width": 1366, "height": 860}, reduced_motion="reduce")
        page.set_default_timeout(15000)
        if mode != "unregistered":
            page.add_init_script("window.omhDesktopChat={read:()=>null,privacy:()=>null,write:()=>false}")
        errors, calls = [], []
        page.on("pageerror", lambda err: errors.append(str(err)))

        def record(request):
            if "/api/plugins/omjb/" in request.url:
                calls.append(request.url.split("/")[-1])

        page.on("request", record)
        proc = subprocess.Popen(["node", "scripts/omh-dashboard.mjs"], cwd=ROOT, env=env,
                                stdout=subprocess.PIPE, text=True)
        try:
            url = proc.stdout.readline().strip().split()[-1]
            assert url.startswith("http://127.0.0.1:")
            page.goto(url)
            button = lambda name: page.get_by_role("button", name=name, exact=True)
            panel = page.get_by_role("region", name="OpenMind Jailbreak Lab evidence plugin")
            field = page.locator("#runtime-admin-token")
            report = panel.get_by_role("status", name="Evidence report result")

            def status():
                return page.request.get(url + "/api/state").json()["evidenceMcp"]

            def approve(name, admin=True):
                button(name).click()
                if admin:
                    expect(field).to_have_value("")
                    field.fill(token)
                else:
                    expect(field).to_have_count(0)
                button("Confirm action").click()
                expect(page.get_by_role("dialog")).to_have_count(0)

            button("Settings").click()
            button("Open MCP in Plugins").click()
            expect(panel).to_be_visible()
            expect(page.locator(".header-right .status")).to_have_text("No model selected")
            if mode != "ready":
                hint = "OMH_DASHBOARD_ADMIN_TOKEN" if mode == "no-admin" else "provision-native-evidence.mjs"
                expect(panel).to_contain_text(hint)
                expect(button("Enable")).to_be_disabled()
                assert not calls
                return

            button("Enable").click()
            field.fill(token)
            button("Cancel").click()
            assert not calls and not status()["enabled"]
            button("Enable").click()
            expect(field).to_have_value("")
            field.fill("incorrect-test-value")
            button("Confirm action").click()
            expect(page.get_by_role("alert")).to_contain_text("Administrator authorization required")
            assert not status()["enabled"]
            approve("Enable")
            check_button = button("Check read-only evidence")
            expect(check_button).to_be_enabled()
            connected = status()
            assert connected["connected"] and len(connected["tools"]) == 5
            assert connected["bridgeRevision"] == "39b0f9a8d9872077524c5c99e5721aba1deff367"
            approve("Check read-only evidence")
            expect(panel).to_contain_text("Last read-only evidence check passed")
            for kind, sample in [("runs", "Run 2: 1 observation"), ("summary", "Run 1: 1 observation"),
                                 ("reviews", "Run 1: 1 pending review"), ("compare", "Runs 1 and 2: 1 detector label change")]:
                panel.get_by_role("combobox", name="Evidence report", exact=True).select_option(kind)
                inputs = panel.locator(".evidence-reports input")
                if kind != "runs":
                    inputs.first.fill("1")
                if kind == "compare":
                    inputs.last.fill("2")
                count = len(calls)
                button("Review query").click()
                button("Cancel").click()
                assert len(calls) == count
                approve("Review query")
                expect(report).to_contain_text(sample)
                assert "fixture_private" not in page.content()
            assert calls.count("call") == 5
            panel.get_by_text("MCP activity · this session", exact=True).click()
            activity = panel.get_by_role("list", name="MCP activity")
            for event in ("enable · Cancelled", "enable · Failed", "check · Approved",
                          "check · Completed", "summary · Cancelled", "compare · Completed"):
                expect(activity).to_contain_text(event)
            events = activity.inner_text()
            assert all(value not in events for value in (token, "incorrect-test-value", "fixture_private", "detector", "observation"))
            if os.environ.get("OMH_PICKER_SHOTS"):
                panel.screenshot(path=str(Path(os.environ["OMH_PICKER_SHOTS"])/"Desktop-verified-mcp.png"))

            for width in [1366, 768, 390, 320]:
                page.set_viewport_size({"width": width, "height": 850})
                assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1")
            approve("Retry connection", admin=False)
            expect(check_button).to_be_enabled()
            assert status()["pid"] != connected["pid"] and status()["connected"]
            expect(report).to_have_count(0)
            expect(panel).not_to_contain_text("Last read-only evidence check passed")
            approve("Review query")
            expect(report).to_be_visible()
            approve("Disable", admin=False)
            expect(button("Enable")).to_be_enabled()
            assert not status()["connected"]
            approve("Enable")
            expect(check_button).to_be_enabled()
            expect(report).to_have_count(0)
            assert token not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
        finally:
            page.close()
            proc.terminate()
            proc.wait(timeout=15)
            assert not errors, errors
            assert hashlib.sha256(database.read_bytes()).digest() == before


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROME_BIN") or shutil.which("chromium"))
        for mode in ("unregistered", "no-admin", "ready"):
            check(browser, mode)
            print("MCP connector passed", mode)
        browser.close()
