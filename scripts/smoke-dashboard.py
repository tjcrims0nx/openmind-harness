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


def navigate(page, label):
    if page.viewport_size["width"] <= 600:
        page.get_by_role("button", name="Toggle navigation").click()
    page.get_by_role("button", name=label, exact=True).click()
    if label == "Chat":
        expect(page.locator("#message")).to_be_visible()
    else:
        expect(page.get_by_role("heading", name=label, exact=True)).to_be_visible()


def exercise(page, url, mobile):
    page.goto(url)
    expect(page.locator("#message")).to_be_visible()
    expect(page.locator("#chat-provider")).to_be_visible()
    assert page.locator(".composer").evaluate("el => el.getBoundingClientRect().bottom <= innerHeight + 2")
    for label, content in [("Workspace","reviewer"),("Agents","reviewer"),("Tasks","workspace.read"),
                           ("Memory","Build conventions"),("Skills","build-review"),("Plugins","trace-index"),
                           ("Logs","memory.updated"),("Workflows","sandbox.exec"),("Schedules","workspace.read")]:
        navigate(page, label)
        expect(page.get_by_role("region", name=label+" records", exact=True)).to_contain_text(content)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    navigate(page, "Chat")


def run(root):
    home = root / "home"
    config = home / ".config"
    config.mkdir(parents=True)
    install = root / "native-runtime"
    env = {**os.environ, "HOME": str(home), "XDG_CONFIG_HOME": str(config), "OMH_NATIVE_INSTALL_DIR": str(install), "OMH_STATE_DIR": str(root / "state"),
           "OMH_WORKSPACE": str(root), "OMH_TRACE": "1", "OMH_DASHBOARD_PORT": "0",
           "OMH_DASHBOARD_ADMIN_TOKEN": "test-only-admin-token-00000000000000000000"}
    installer = ["node", ROOT / "scripts/install-native-runtime.mjs"]
    subprocess.run(installer, env=env, check=True)
    subprocess.run([*installer, "--check"], env=env, check=True)
    assert not (config / "opencode").exists()
    scripts = install / "scripts"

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
            assert page.request.get(url + "/classic").status == 404
            assert page.request.get(url + "/dashboard.js").status == 404
            page.goto(url)
            navigate(page, "Tasks")
            expect(page.locator(".runtime-empty")).to_have_text("No records match this view.")
            navigate(page, "Plugins")
            evidence = page.get_by_role("region", name="OpenMind Jailbreak Lab evidence plugin")
            expect(evidence).to_contain_text("provision-native-evidence.mjs")
            expect(evidence.get_by_role("button", name="Enable", exact=True)).to_be_disabled()
            page.emulate_media(reduced_motion="reduce")
            navigate(page, "Workspace")
            analysis = page.get_by_role("region", name="Data analysis")
            analysis.get_by_label("Open CSV file").set_input_files({"name":"sales.csv","mimeType":"text/csv","buffer":b"Region,Revenue\nEast,10\nWest,30"})
            expect(analysis.get_by_label("CSV data")).to_have_value("Region,Revenue\nEast,10\nWest,30")
            analysis.get_by_role("button", name="Analyze CSV").click()
            expect(analysis.get_by_role("status")).to_have_text("2 rows · 2 columns")
            expect(analysis.get_by_role("row", name="Revenue number 2 0 10 20 30")).to_be_visible()
            expect(analysis.locator("figure svg").first).to_be_visible()
            if os.environ.get("OMH_SCREENSHOT_DIR"):
                page.set_viewport_size({"width":1280,"height":1080})
                analysis.scroll_into_view_if_needed()
                analysis.screenshot(path=Path(os.environ["OMH_SCREENSHOT_DIR"]) / "omh-data-analysis.png")
                page.set_viewport_size({"width":1280,"height":720})
            analysis.get_by_label("CSV data").fill("a,b\n1")
            analysis.get_by_role("button", name="Analyze CSV").click()
            expect(analysis.get_by_role("alert")).to_contain_text("Check your CSV")
            expect(analysis.get_by_role("table")).to_have_count(0)
            seed(cli)
            for label, width, height in [("desktop",1280,720),("mobile",390,844)]:
                page.set_viewport_size({"width":width,"height":height})
                exercise(page,url,label=="mobile")
                output=os.environ.get("OMH_SCREENSHOT_DIR")
                if output:
                    page.screenshot(path=Path(output)/f"omh-dashboard-{label}.png",full_page=True)
            for width in [320,720,768,930,1024,1440]:
                page.set_viewport_size({"width":width,"height":800})
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), width
            page.set_viewport_size({"width":1280,"height":720})
            # Browser-native prompt/confirm are unsupported in Electron. The
            # real OpenUI controls must use the same in-app dialog everywhere.
            unexpected_dialogs=[]
            def reject_native_dialog(dialog):
                unexpected_dialogs.append(dialog.type)
                dialog.dismiss()
            page.on("dialog",reject_native_dialog)
            def action(label, endpoint, record=None, token=None, expected=200):
                scope=record if record is not None else page
                button=scope.get_by_role("button",name=label,exact=True)
                expect(button).to_be_visible()
                button.click()
                dialog=page.get_by_role("dialog")
                expect(dialog).to_be_visible()
                if "(admin)" in label:
                    field=dialog.get_by_label("Local administrator token")
                    expect(field).to_have_attribute("type","password")
                    field.fill(token if token is not None else "test-only-admin-token-00000000000000000000")
                with page.expect_response(lambda response: response.url.endswith(endpoint) and response.request.method=="POST") as response:
                    dialog.get_by_role("button",name="Confirm action").click()
                assert response.value.status == expected, response.value.status
                expect(dialog).to_have_count(0)
                assert not unexpected_dialogs
            navigate(page,"Tasks")
            failed=next(t for t in cli("task:list") if t["status"]=="failed")
            record=page.locator(".runtime-record").filter(has_text=failed["id"])
            action("Retry read","/api/tasks/retry",record)
            action("Cancel queued task","/api/tasks/cancel",record)
            assert next(t for t in cli("task:list") if t["id"]==failed["id"])["status"]=="cancelled"
            # Exercise the real installed approval store from another Node
            # process. No intercepted HTTP responses or fabricated decisions.
            approval_region=page.get_by_role("region",name="Native read approvals")
            admin=env["OMH_DASHBOARD_ADMIN_TOKEN"]
            def approval_action(label, endpoint, token=admin, expected=200, cancel=False, exact_contents=None):
                approval_region.get_by_role("button",name=label,exact=True).click()
                dialog=page.get_by_role("dialog")
                field=dialog.get_by_label("Local administrator token")
                expect(field).to_have_attribute("type","password")
                expect(field).to_have_value("")
                field.fill(token)
                if exact_contents is not None:
                    expect(dialog.get_by_label("Exact proposed file contents")).to_have_text(exact_contents)
                if cancel:
                    dialog.get_by_role("button",name="Cancel",exact=True).click()
                else:
                    with page.expect_response(lambda response: response.url.endswith(endpoint) and response.request.method=="POST") as result:
                        dialog.get_by_role("button",name="Confirm",exact=True).click()
                    assert result.value.status==expected,result.value.status
                expect(dialog).to_have_count(0)
                expect(page.locator("#native-admin-token, #native-create-admin-token")).to_have_count(0)
            worker_code = """
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const {NativeReadApprovals}=await import(pathToFileURL(process.argv[1]).href);
const store=new NativeReadApprovals(process.argv[2],{ttlMs:60000,pollMs:50});
const result=store.authorize({agent:'reviewer',name:'workspace_read',args:{path:'notes.txt'}});
for(let i=0;i<100;i++){
 if((await store.list()).length){console.log('READY');break;}
 await delay(50);
}
console.log(JSON.stringify(await result));
"""
            for decision, button in [(True,"Allow read once"),(False,"Deny read")]:
                worker=subprocess.Popen(["node","--input-type=module","-e",worker_code,
                    str(scripts.parent/"modules/native-read-approvals.mjs"),env["OMH_STATE_DIR"]],
                    env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
                try:
                    assert worker.stdout.readline().strip()=="READY"
                    approval_action("Review pending approvals","/api/native/approvals/list",token="wrong-token",expected=403)
                    expect(approval_region.get_by_role("alert")).to_contain_text("Administrator authorization required")
                    approval_action("Review pending approvals","/api/native/approvals/list")
                    expect(approval_region).to_contain_text("notes.txt")
                    approval_action(button,"/api/native/approvals/decide",cancel=True)
                    assert worker.poll() is None
                    approval_action(button,"/api/native/approvals/decide")
                    output,stderr=worker.communicate(timeout=10)
                    assert worker.returncode==0,stderr
                    assert json.loads(output.strip()) is decision
                    expect(approval_region).to_contain_text("No pending native read approvals.")
                    assert not unexpected_dialogs
                finally:
                    if worker.poll() is None:
                        worker.kill()
                        worker.communicate(timeout=10)
            approval_region=page.get_by_role("region",name="Native file creation approvals")
            create_worker_code = worker_code.replace("NativeReadApprovals","NativeCreateApprovals").replace(
                "{agent:'reviewer',name:'workspace_read',args:{path:'notes.txt'}}",
                r"{agent:'implementer',name:'workspace_create',args:{path:'new.txt',content:'first\n\u202e<example>\n'}}")
            exact_contents=json.dumps("first\n\u202e<example>\n",ensure_ascii=True)
            for decision,button in [(True,"Allow creation once"),(False,"Deny creation")]:
                worker=subprocess.Popen(["node","--input-type=module","-e",create_worker_code,
                    str(scripts.parent/"modules/native-read-approvals.mjs"),env["OMH_STATE_DIR"]],
                    env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
                try:
                    assert worker.stdout.readline().strip()=="READY"
                    approval_action("Review pending file creations","/api/native/create-approvals/list",token="wrong-token",expected=403)
                    expect(approval_region.get_by_role("alert")).to_contain_text("Administrator authorization required")
                    approval_action("Review pending file creations","/api/native/create-approvals/list")
                    expect(approval_region).to_contain_text("new.txt")
                    approval_action(button,"/api/native/create-approvals/decide",cancel=True,exact_contents=exact_contents)
                    assert worker.poll() is None
                    approval_action(button,"/api/native/create-approvals/decide",exact_contents=exact_contents)
                    output,stderr=worker.communicate(timeout=10)
                    assert worker.returncode==0,stderr
                    assert json.loads(output.strip()) is decision
                    expect(approval_region).to_contain_text("No pending native file creations.")
                    assert not unexpected_dialogs
                finally:
                    if worker.poll() is None:
                        worker.kill()
                        worker.communicate(timeout=10)
            navigate(page,"Schedules")
            action("Pause schedule","/api/schedules/pause")
            assert cli("schedule:list")[0]["enabled"] is False
            page.get_by_role("button",name="Resume schedule (admin)",exact=True).click()
            dialog=page.get_by_role("dialog")
            dialog.get_by_label("Local administrator token").fill("synthetic-cancelled-token")
            dialog.get_by_role("button",name="Cancel").click()
            expect(dialog).to_have_count(0)
            assert cli("schedule:list")[0]["enabled"] is False
            action("Resume schedule (admin)","/api/schedules/resume",token="invalid-test-admin-token",expected=403)
            assert cli("schedule:list")[0]["enabled"] is False
            action("Resume schedule (admin)","/api/schedules/resume")
            assert cli("schedule:list")[0]["enabled"] is True
            navigate(page,"Plugins")
            record=page.locator(".runtime-record").filter(has_text="trace-index")
            action("Disable plugin","/api/plugins/disable",record)
            assert cli("plugin:list")[0]["enabled"] is False
            action("Enable plugin (admin)","/api/plugins/enable",record)
            assert cli("plugin:list")[0]["enabled"] is True
            navigate(page,"Skills")
            action("Reject proposal","/api/skills/reject",page.locator(".runtime-record").filter(has_text="build-review"))
            assert any(p["status"]=="rejected" for p in cli("skill:proposals"))
            action("Accept proposal (admin)","/api/skills/accept",page.locator(".runtime-record").filter(has_text="approve-check"))
            assert any(p["status"]=="accepted" for p in cli("skill:proposals"))
            navigate(page,"Workspace")
            path=root/"state/tasks.json"
            previous=path.read_bytes()
            path.write_text("{")
            page.get_by_role("button",name="Refresh").click()
            expect(page.get_by_role("alert")).to_contain_text("tasks.json")
            assert sum(page.request.get(url+"/api/state").json()["counts"].values())==0
            quarantined=list((root/"state").glob("tasks.json.corrupt-*"))
            assert len(quarantined)==1 and quarantined[0].read_bytes()==b"{"
            path.write_bytes(previous)
            page.get_by_role("button",name="Refresh").click()
            expect(page.get_by_role("alert")).to_contain_text("State recovered")
            assert sum(page.request.get(url+"/api/state").json()["counts"].values())==6
            for q in quarantined:
                q.unlink()
            page.get_by_role("button",name="Refresh").click()
            expect(page.get_by_role("alert")).to_have_count(0)
            assert not errors, errors
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="omh-dashboard-") as tmp:
        run(Path(tmp))
    print("Installed OpenUI passed navigation, real runtime actions, responsive layout and recovery checks.")
