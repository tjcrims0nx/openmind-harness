"""Offline browser QA: real production App, fixtures only; needs built dist + installed Chromium."""
import hashlib
import json
import mimetypes
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "http://127.0.0.1:5181"
MARKDOWN = "# Notes\n\n**Ready** and `stamp`.\n\n- One\n- Two"
TEXT = "Before $$x_1 + y$$ after. Cost $5.\n\n$$\nx_1 = 3\ny_2 = 4\n$$"
STRUCTURED = "\n".join((
    "root = Stack([note, rows])",
    "note = TextContent(" + json.dumps(TEXT) + ")",
    'rows = Table([Col("Task", ["Build"]), Col("Result", ["Ready"])])',
))
CASES = {"ordinary fixture": MARKDOWN, "catalog fixture": STRUCTURED}
TIP = "TeX source (typesetting unavailable)"


def verify(page, context):
    served, denied, errors, posted = {}, [], [], []

    def reject(route):
        denied.append((route.request.method, urlsplit(route.request.url).path))
        route.abort()

    def serve(route):
        req = route.request
        url = urlsplit(req.url)
        path = url.path
        if (url.scheme, url.netloc) != ("http", "127.0.0.1:5181"):
            return reject(route)
        if path == "/api/chat" and req.method == "GET":
            return route.fulfill(json={"providers": [
                {"id": "openai", "label": "Fixture", "model": "fixture", "available": True}
            ]})
        if path == "/api/session" and req.method == "GET":
            return route.fulfill(json={"csrf": "local-test-only"})
        if path == "/api/chat" and req.method == "POST":
            body = req.post_data_json
            last = body["messages"][-1]
            if body["provider"] != "openai" or last["role"] != "user" or last["content"] not in CASES:
                return reject(route)
            posted.append(last["content"])
            return route.fulfill(json={"model": "fixture", "text": CASES[last["content"]]})
        if req.method != "GET" or (path not in {"/", "/app-icon.webp"} and not path.startswith("/assets/")):
            return reject(route)
        f = (DIST / (path.lstrip("/") or "index.html")).resolve()
        if not f.is_relative_to(DIST) or not f.is_file():
            return reject(route)
        data = f.read_bytes()
        served[f.relative_to(DIST).as_posix()] = hashlib.sha256(data).hexdigest()
        return route.fulfill(body=data, content_type=mimetypes.guess_type(f.name)[0] or "application/octet-stream")

    def block_socket(ws):
        denied.append(("WS", urlsplit(ws.url).path))
        ws.close()

    context.route("**/*", serve)
    context.route_web_socket("**/*", block_socket)
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto(ORIGIN + "/", wait_until="domcontentloaded")
    page.locator("#chat-provider").select_option("openai")
    replies = page.locator(".message.assistant > .message-body")

    def send(prompt, count):
        page.locator("#message").fill(prompt)
        page.get_by_role("button", name="Send ↑").click()
        expect(replies).to_have_count(count)
        return replies.nth(count - 1)

    ordinary = send("ordinary fixture", 1)
    expect(ordinary.get_by_role("heading", name="Notes", exact=True)).to_be_visible()
    expect(ordinary.locator("strong")).to_have_text("Ready")
    expect(ordinary.locator("code")).to_have_text("stamp")
    expect(ordinary.locator("li")).to_have_text(["One", "Two"])
    expect(ordinary.locator(".omh-tex-source")).to_have_count(0)

    catalog = send("catalog fixture", 2)
    inline = catalog.locator("p > code.omh-tex-source")
    block = catalog.locator("pre > code.omh-tex-source")
    expect(catalog.locator("code.omh-tex-source")).to_have_count(2)
    for elem, value in [(inline, "x_1 + y"), (block, "x_1 = 3\ny_2 = 4")]:
        expect(elem).to_be_visible()
        expect(elem).to_have_attribute("title", TIP)
        if elem.text_content() != value:
            raise AssertionError("TeX source changed, including whitespace")
    expect(catalog).to_contain_text("Cost $5.")
    table = catalog.get_by_role("table")
    expect(table).to_be_visible()
    expect(table.get_by_role("cell", name="Build", exact=True)).to_be_visible()
    expect(table.get_by_role("cell", name="Ready", exact=True)).to_be_visible()
    expect(catalog.locator(".katex, .katex-display, math")).to_have_count(0)

    lazy_fallback = [name for name in served if Path(name).name.startswith("rehype-tex-source-") and name.endswith(".js")]
    if not lazy_fallback:
        raise AssertionError("Production fallback chunk was not requested")
    if posted != list(CASES) or denied or errors:
        raise AssertionError({"posted": posted, "blocked": denied, "errors": errors})
    return {"loaded_artifacts_sha256": served, "fixtures": posted}


if __name__ == "__main__":
    if not (DIST / "index.html").is_file():
        raise SystemExit("Build the production frontend first (dist/index.html missing)")
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            context = browser.new_context(service_workers="block", viewport={"width": 1280, "height": 900})
            receipt = verify(context.new_page(), context)
            print(json.dumps({"chromium_version": browser.version, **receipt}, sort_keys=True))
        finally:
            browser.close()
