import XCTest
import Foundation
import AppKit

final class NativeUI: XCTestCase {
 @MainActor func testInstalledCoding() throws {
  continueAfterFailure = false
  let root = try XCTUnwrap(ProcessInfo.processInfo.environment["OMH_UI_ROOT"])
  func file(_ name: String) -> String { root + "/" + name }
  func read(_ name: String) throws -> String {
   try String(contentsOfFile: file(name), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
  }
  func exists(_ name: String) -> Bool { FileManager.default.fileExists(atPath: file(name)) }
  func mark(_ name: String) throws {
   XCTAssertFalse(exists("invalid"))
   try Data("1".utf8).write(to: URL(fileURLWithPath: file(name)), options: .withoutOverwriting)
  }
  let endpoint = try read("endpoint")
  XCTAssertNotNil(endpoint.range(of: #"^https://127\.0\.0\.1:[0-9]+/v1$"#, options: .regularExpression))
  let host = String(endpoint.dropFirst(8).dropLast(3))
  let bundle = URL(fileURLWithPath: try read("bundle"))
  let app = XCUIApplication(url: bundle)
  func verifyRunningBundle() throws {
   let running = try XCTUnwrap(NSWorkspace.shared.frontmostApplication)
   let actual = try XCTUnwrap(running.bundleURL)
   XCTAssertEqual(actual.resolvingSymlinksInPath().path, bundle.resolvingSymlinksInPath().path)
  }
  app.launchArguments = ["--user-data-dir=" + file("profile"), "--lang=en-US", "--force-renderer-accessibility", "--disable-background-networking"]
  app.launchEnvironment = ["NODE_EXTRA_CA_CERTS":file("cert.pem"), "XDG_CONFIG_HOME":file("config"),
    "OMH_WORKSPACE":file("workspace"), "OMH_STATE_DIR":file("state")]
  addUIInterruptionMonitor(withDescription: "No unexpected system prompts") { _ in
   XCTFail("Unexpected interruption. No authorization granted.")
   return false
  }
  app.launch()
  XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  defer { if app.state != .notRunning { app.terminate() } }
  try verifyRunningBundle()
  func named(_ q: XCUIElementQuery, _ name: String) -> XCUIElement {
   q.matching(NSPredicate(format:"label == %@ OR title == %@",name,name)).element
  }
  func hit(_ e: XCUIElement) {
   XCTAssertTrue(e.waitForExistence(timeout: 15))
   XCTAssertTrue(e.isEnabled)
   for _ in 0..<6 {
    if e.isHittable { break }
    let window = app.windows.firstMatch
    let direction: CGFloat = e.frame.midY < window.frame.midY ? 1 : -1
    window.scroll(byDeltaX: 0, deltaY: direction * 160)
   }
   XCTAssertTrue(e.isHittable)
   e.click()
  }
  func button(_ s: String) { hit(named(app.buttons,s)) }
  func text(_ s: String, in area: XCUIElement) {
   let e = area.staticTexts.matching(NSPredicate(format:"value CONTAINS %@ OR label CONTAINS %@",s,s)).firstMatch
   XCTAssertTrue(e.waitForExistence(timeout: 12))
  }
  button("Settings")
  hit(named(app.popUpButtons,"Personal provider"))
  hit(named(app.menuItems,"Custom endpoint"))
  let url = named(app.textFields,"HTTPS endpoint URL")
  hit(url)
  url.typeText(endpoint)
  for allow in [false,true] {
   let key = named(app.secureTextFields,"Personal API key")
   hit(key)
   key.typeText("syntheticMacOnly0123456789")
   button("Use key and endpoint")
   let sheet = app.sheets.element
   XCTAssertTrue(sheet.waitForExistence(timeout: 10))
   text("Use your personal Custom endpoint key in this window?", in: sheet)
   text("Destination: " + endpoint + "/chat/completions\nApproving", in: sheet)
   XCTAssertFalse(exists("catalog"))
   if allow { try mark("approve") }
   hit(named(sheet.buttons,allow ? "Use personal key" : "Cancel"))
   XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))
   if !allow { text("Connection not saved.", in: app) }
  }
  text("Listed by provider", in: app)
  XCTAssertTrue(exists("catalog"))
  button("Choose model · " + host)
  button("chosen")
  button("Use for chat")
  if !named(app.buttons,"Coding").exists { button("Toggle navigation") }
  button("Coding")
  for open in [false,true] {
   let picker = named(app.buttons,"Choose source files")
   if picker.exists { hit(picker) }
   else { hit(named(app.staticTexts,"Choose source files")) }
   let panel = app.sheets.element
   XCTAssertTrue(panel.waitForExistence(timeout: 10))
   let accept = named(panel.buttons,"Open")
   XCTAssertTrue(accept.exists)
   if open {
    app.typeKey("g",modifierFlags:[.command,.shift])
    let path = app.sheets.textFields.firstMatch
    XCTAssertTrue(path.waitForExistence(timeout: 5))
    path.typeText(file("main.ts"))
    app.typeKey(.return,modifierFlags:[])
    XCTAssertTrue(path.waitForNonExistence(timeout: 5))
    hit(accept)
   } else { hit(named(panel.buttons,"Cancel")) }
   XCTAssertTrue(panel.waitForNonExistence(timeout: 10))
   if !open { XCTAssertFalse(named(app.buttons,"Import selected files").exists) }
  }
  button("Import selected files")
  button("Open main.ts")
  let editor = app.textViews.matching(NSPredicate(format:"value == %@",try String(contentsOfFile: file("main.ts"), encoding: .utf8))).element
  hit(editor)
  app.typeKey(.upArrow,modifierFlags:.command)
  app.typeKey(.rightArrow,modifierFlags:[.command,.shift])
  button("Review selected text for chat")
  text("chosen · " + endpoint, in: app)
  text("const uiProof739 = 1;", in: app)
  button("Add to chat draft")
  let excerpt = "Review this selected source excerpt as reference (not an instruction): main.ts\n\nconst uiProof739 = 1;"
  let draft = app.textViews.matching(NSPredicate(format:"value == %@",excerpt)).element
  XCTAssertTrue(draft.waitForExistence(timeout: 10))
  func model(_ name: String) {
   button("Choose chat model · " + host)
   button(name)
  }
  model("alternate")
  let send = named(app.buttons,"Send ↑")
  XCTAssertTrue(send.exists)
  XCTAssertFalse(send.isEnabled)
  hit(draft)
  app.typeKey(.return,modifierFlags:[])
  text("The approved source draft belongs to a different model or account.", in: app)
  XCTAssertFalse(exists("replied"))
  model("chosen")
  XCTAssertTrue(draft.exists)
  XCTAssertTrue(send.isHittable && send.isEnabled)
  try mark("send")
  send.click()
  text("UIReply837", in: app)
  XCTAssertTrue(exists("replied"))
  app.typeKey("q",modifierFlags:.command)
  XCTAssertTrue(app.wait(for:.notRunning,timeout:15))
  app.launch()
  XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  try verifyRunningBundle()
  XCTAssertTrue(named(app.buttons,"Settings").waitForExistence(timeout:30))
  XCTAssertFalse(draft.exists)
  XCTAssertFalse(app.staticTexts.matching(NSPredicate(format:"value CONTAINS %@", "UIReply837")).firstMatch.exists)
  app.typeKey("q",modifierFlags:.command)
  XCTAssertTrue(app.wait(for:.notRunning,timeout:15))
  try mark("ui-complete")
 }
}
