"""Exercise the user-facing file picker, ZIP inspection and provider submission."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from playwright.sync_api import expect


def archive(entries):
    data = BytesIO()
    with ZipFile(data, "w", ZIP_DEFLATED) as zip_file:
        for path, value in entries.items():
            zip_file.writestr(path, value)
    return data.getvalue()


def choose(page, action, files):
    page.get_by_role("button", name="Add photos or files").click()
    with page.expect_file_chooser() as shown:
        page.get_by_role("group", name="Add attachments").get_by_role("button", name=action).click()
    shown.value.set_files(files)


def exercise_files(page, evidence, provider):
    page.get_by_role("button", name="Add photos or files").click()
    menu = page.get_by_role("group", name="Add attachments")
    for label in ("Camera", "Photos", "Files"):
        expect(menu.get_by_role("button", name=label)).to_be_visible()
    page.screenshot(path=evidence / "attachment-menu.png")
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0)
    zip_payload = {"name": "example.zip", "mimeType": "application/zip",
                   "buffer": archive({"notes/selected.md": "inside the ZIP", "private.txt": "never selected"})}
    choose(page, "Files", zip_payload)
    dialog = page.get_by_role("dialog", name="Inspect ZIP")
    expect(dialog.get_by_text("private.txt")).to_be_visible()
    dialog.get_by_role("checkbox", name="notes/selected.md").check()
    page.screenshot(path=evidence / "zip-inspection.png")
    dialog.get_by_role("button", name="Attach selected").click()
    expect(page.get_by_role("button", name="Remove selected.md")).to_be_visible()
    # A separately attached local file keeps its download action and exact bytes.
    selected_file = page.get_by_role("list", name="Ready to send").get_by_role("button", name="selected.md", exact=True)
    expect(selected_file).to_have_attribute("title", "Download selected.md")
    with page.expect_download() as saved:
        selected_file.click()
    assert saved.value.suggested_filename == "selected.md"
    # save_as also works with the installed app's CDP connection.
    with TemporaryDirectory() as directory:
        downloaded = Path(directory) / "selected.md"
        saved.value.save_as(downloaded)
        assert downloaded.read_bytes() == b"inside the ZIP"
    docx = {"name":"memo.docx","mimeType":"application/octet-stream","buffer":archive({
        "word/document.xml":'<w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>Word selection</w:t></w:r></w:p></w:body></w:document>'})}
    xlsx = {"name":"amounts.xlsx","mimeType":"application/octet-stream","buffer":archive({
        "xl/worksheets/sheet1.xml":'<worksheet><row><c r="A1"><v>42</v></c></row></worksheet>'})}
    pptx = {"name":"slides.pptx","mimeType":"application/octet-stream","buffer":archive({
        "ppt/slides/slide1.xml":'<slide><p><t>Slide selection</t></p></slide>'})}
    choose(page, "Files", [docx, xlsx, pptx])
    expect(page.get_by_role("button", name="Remove slides.pptx")).to_be_visible()
    page.get_by_role("button", name="Remove slides.pptx").click()
    # Submit file-only and require exact extracted contents at the provider.
    provider.prompt = "\n\n".join(["File: selected.md\ninside the ZIP", "File: memo.docx\nWord selection",
                                  "File: amounts.xlsx\nxl/worksheets/sheet1.xml\nA1=42"])
    provider.release.set()
    page.get_by_role("button", name="Send ↑").click()
    expect(page.locator(".message.assistant")).to_contain_text("First chunk finished", timeout=25000)
    expect(page.get_by_role("button", name="Copy reply", exact=True)).to_be_visible()
    page.get_by_role("button", name="+ New").click()
    expect(page.get_by_role("list", name="Sent files")).to_have_count(0)
    provider.release.clear()
