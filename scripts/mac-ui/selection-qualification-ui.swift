import AppKit
import Foundation
import Darwin
import XCTest

// An isolated, test-owned AppKit app only. This calibration never launches
// OpenMind Harness, performs provider/consent actions, or changes security.
private enum QualificationFailure: Error { case denied }
private struct OwnerReadout: Decodable {
    let version, epoch, mode, phase, sample, sampleTick, callbackCount, callbackEpoch: Int
    let callbackChoice, liveChoice, outcome, delivered: Int
    let flagsExact, senderValid, repeatBlocked: Bool
    let validationCount, validationMask: Int
}
private struct PanelBinding {
    let panel, open, cancel: XCUIElement
    let openQuery, cancelQuery: XCUIElementQuery
    let baselineFields: [XCUIElement]
    let epoch, mode, callbackBefore: Int
}

final class NativeUI: XCTestCase {
    @MainActor func testSelectionQualification() throws {
        continueAfterFailure = false
        let flagNames = [
            "settingsExact", "noSelection", "populatedNoSelection", "textOnly", "roleA", "roleB",
            "wrongFileRejected", "decoyRejected", "multipleRejected", "cancelRejected",
            "ownerBeforeOpen", "ownerActualOpen", "fixtureIntegrity", "ownerExited"
        ]
        var flags = Dictionary(uniqueKeysWithValues: flagNames.map { ($0, false) })
        var stage = "preflight"
        let rootPath = ProcessInfo.processInfo.environment["OMH_UI_ROOT"] ?? ""
        let root = URL(fileURLWithPath: rootPath, isDirectory: true)
        let bundle = root.appendingPathComponent("SelectionQualification.app", isDirectory: true)
        let fixtureA = root.appendingPathComponent("fixtures/main.ts").path
        let fixtureB = root.appendingPathComponent("fixtures/other.ts").path
        let decoy = root.appendingPathComponent("decoy/main.ts").path
        let statePath = root.appendingPathComponent("owner-state.json")
        let app = XCUIApplication(url: bundle)
        var epoch = 0

        func stop(_ fixedStage: String) throws -> Never {
            stage = fixedStage
            throw QualificationFailure.denied
        }
        func check(_ condition: Bool, _ fixedStage: String) throws {
            if !condition { try stop(fixedStage) }
        }
        func pause() { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.12)) }
        func until(_ seconds: TimeInterval, _ f: () -> Bool) -> Bool {
            let t = ProcessInfo.processInfo.systemUptime + seconds
            repeat {
                if f() { return true }
                if ProcessInfo.processInfo.systemUptime < t { pause() }
            } while ProcessInfo.processInfo.systemUptime < t
            return false
        }
        func ready() -> Bool {
            app.state == .runningForeground &&
                NSWorkspace.shared.frontmostApplication?.bundleURL?.resolvingSymlinksInPath().path ==
                bundle.resolvingSymlinksInPath().path
        }
        func active(_ e: XCUIElement) -> Bool {
            e.exists && e.isEnabled && e.isHittable && !e.frame.isEmpty
        }
        func exact(_ name: String) -> NSPredicate {
            NSPredicate(format: "label == %@ OR title == %@", name, name)
        }
        func button(_ name: String) -> XCUIElement? {
            let q = app.buttons.matching(exact(name))
            guard q.count == 1 else { return nil }
            let es = q.allElementsBoundByAccessibilityElement
            return es.count == 1 && active(es[0]) ? es[0] : nil
        }
        func readout() -> OwnerReadout? {
            // Bounded app-owned synthetic state only; never follow a link or
            // read arbitrary UI/filename data. Atomic owner replacement means
            // this descriptor observes one immutable snapshot.
            let fd = statePath.path.withCString { Darwin.open($0,O_RDONLY | O_NOFOLLOW | O_NONBLOCK) }
            guard fd >= 0 else { return nil }
            defer { _ = Darwin.close(fd) }
            var info = stat()
            guard fstat(fd,&info) == 0,
                  (UInt32(info.st_mode) & UInt32(S_IFMT)) == UInt32(S_IFREG),
                  info.st_nlink == 1, info.st_uid == getuid(), info.st_size > 0, info.st_size <= 1024
            else { return nil }
            var bytes = [UInt8](repeating:0,count:Int(info.st_size)+1)
            let n = bytes.withUnsafeMutableBytes { Darwin.read(fd,$0.baseAddress,$0.count) }
            guard n == Int(info.st_size) else { return nil }
            let data = Data(bytes.prefix(n))
            guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  Set(o.keys) == Set(["version","epoch","mode","phase","sample","sampleTick","callbackCount","callbackEpoch",
                                      "callbackChoice","liveChoice","outcome","delivered","flagsExact",
                                      "senderValid","repeatBlocked","validationCount","validationMask"]),
                  let s = try? JSONDecoder().decode(OwnerReadout.self, from: data),
                  s.version == 1, (0...8).contains(s.epoch), (0...2).contains(s.mode),
                  (0...2).contains(s.phase), (0...10000).contains(s.sample), s.sampleTick >= 0,
                  (0...10000).contains(s.callbackCount), (0...8).contains(s.callbackEpoch),
                  (0...5).contains(s.callbackChoice), (0...5).contains(s.liveChoice),
                  (0...3).contains(s.outcome), (0...5).contains(s.delivered),
                  (0...3).contains(s.validationCount), (0...15).contains(s.validationMask)
            else { return nil }
            return s
        }
        func ownerValid(_ r: OwnerReadout, _ p: PanelBinding) -> Bool {
            r.epoch == p.epoch && r.mode == p.mode && r.flagsExact && r.senderValid && !r.repeatBlocked
        }
        func fresh(_ r:OwnerReadout) -> Bool {
            let now = Int(ProcessInfo.processInfo.systemUptime * 1000)
            return r.sample > 0 && r.sampleTick <= now && now-r.sampleTick <= 1500
        }
        func ownerActive(_ p: PanelBinding, choice: Int, newCallback: Bool) -> OwnerReadout? {
            // Two fresh passive samples from the actual test-owned NSOpenPanel,
            // in this epoch, before the physical Open; a stale or absent
            // callback can never authorize a positive classification.
            var firstSample: OwnerReadout?
            var accepted: OwnerReadout?
            let found = until(6) {
                guard let r = readout(), ownerValid(r, p), fresh(r), r.phase == 1,
                      r.outcome == 0, r.delivered == 0, r.validationCount == 0, r.validationMask == 0, r.liveChoice == choice,
                      (!newCallback || (r.callbackEpoch == p.epoch &&
                          r.callbackCount > p.callbackBefore && r.callbackChoice == choice))
                else { firstSample = nil; return false }
                if let first = firstSample, r.sample > first.sample {
                    if r.callbackCount == first.callbackCount && r.callbackEpoch == first.callbackEpoch &&
                       r.callbackChoice == first.callbackChoice { accepted = r; return true }
                    firstSample = r
                }
                if firstSample == nil { firstSample = r }
                return false
            }
            return found ? accepted : nil
        }
        func ownerStill(_ p:PanelBinding, _ before:OwnerReadout, choice:Int) -> Bool {
            guard let r=readout(), ownerValid(r,p),fresh(r),r.phase==1,r.outcome==0,r.delivered==0,
                  r.validationCount==0,r.validationMask==0,r.liveChoice==choice,
                  r.sample>=before.sample,r.sampleTick>=before.sampleTick,r.callbackCount==before.callbackCount,
                  r.callbackEpoch==before.callbackEpoch,r.callbackChoice==before.callbackChoice
            else { return false }
            return true
        }
        func ownerFinished(_ p: PanelBinding, outcome: Int, delivered: Int) -> Bool {
            let validCount = outcome == 1 ? (delivered == 4 ? 2 : 1) : 0
            guard (0...5).contains(delivered) else { return false }
            let validMask = outcome == 1 ? [0,1,2,4,3,8][delivered] : 0
            return until(8) {
                guard let r = readout(), ownerValid(r,p), r.phase == 2,
                      r.outcome == outcome, r.delivered == delivered,
                      r.validationCount == validCount, r.validationMask == validMask else { return false }
                return !p.panel.exists && app.sheets.count == 0 && ready()
            }
        }
        func original(_ p: PanelBinding, openEnabled: Bool) -> Bool {
            ready() && app.sheets.count == 1 && p.panel.exists &&
              p.openQuery.count == 1 && p.cancelQuery.count == 1 &&
              p.open.exists && p.cancel.exists && active(p.cancel) &&
              (openEnabled ? active(p.open) : !p.open.isEnabled)
        }
        func oldBlocked(_ p: PanelBinding) -> Bool {
            !active(p.open) && !active(p.cancel) && p.baselineFields.allSatisfy { !active($0) }
        }
        func begin(_ name: String, mode:Int = 2) throws -> PanelBinding {
            stage = name + "-begin"
            try check(ready() && app.sheets.count == 0, stage)
            guard let b = button(mode == 1 ? "Open fixture sheet" : "Open empty sheet") else { try stop(stage) }
            b.click()
            epoch += 1
            try check(until(8) { app.sheets.count == 1 }, stage)
            let panels = app.sheets.allElementsBoundByAccessibilityElement
            guard panels.count == 1 else { try stop(stage) }
            let panel = panels[0]
            let oq = panel.buttons.matching(exact("Open")), cq = panel.buttons.matching(exact("Cancel"))
            let opens = oq.allElementsBoundByAccessibilityElement, cancels = cq.allElementsBoundByAccessibilityElement
            guard opens.count == 1, cancels.count == 1,
                  app.sheets.textFields.count + app.sheets.searchFields.count <= 12
            else { try stop(stage) }
            let baseline = app.sheets.textFields.allElementsBoundByAccessibilityElement +
                           app.sheets.searchFields.allElementsBoundByAccessibilityElement
            let initial = PanelBinding(panel: panel, open: opens[0], cancel: cancels[0],
                                       openQuery: oq, cancelQuery: cq, baselineFields: baseline,
                                       epoch: epoch, mode: mode, callbackBefore: 0)
            try check(baseline.count <= 12 && original(initial,openEnabled: false), stage)
            guard let r = ownerActive(initial, choice: 0, newCallback: false) else { try stop(stage) }
            flags["settingsExact"] = true
            return PanelBinding(panel: panel, open: opens[0], cancel: cancels[0],
                                openQuery: oq, cancelQuery: cq, baselineFields: baseline,
                                epoch: epoch, mode: mode, callbackBefore: r.callbackCount)
        }
        func goField(_ p: PanelBinding, name: String) throws -> XCUIElement {
            stage = name + "-go"
            try check(original(p,openEnabled: false), stage)
            app.typeKey("g",modifierFlags:[.command,.shift])
            var result: XCUIElement?
            try check(until(8) {
                guard ready(), app.sheets.count <= 3, app.sheets.textFields.count <= 12 else { return false }
                let fields = app.sheets.textFields.allElementsBoundByAccessibilityElement.filter { active($0) }
                if fields.count == 1 && oldBlocked(p) { result = fields[0]; return true }
                return false
            },stage)
            guard let path = result else { try stop(stage) }
            return path
        }
        func typeExact(_ path: XCUIElement, _ p: PanelBinding, _ value: String, name: String) throws {
            stage = name + "-type"
            try check(ready() && active(path) && oldBlocked(p) && app.sheets.textFields.count <= 12 &&
                app.sheets.textFields.allElementsBoundByAccessibilityElement.filter { active($0) }.count == 1,stage)
            path.typeKey("a",modifierFlags:.command)
            try check(ready() && active(path) && oldBlocked(p),stage)
            path.typeText(value)
            try check(ready() && active(path) && oldBlocked(p) && (path.value as? String) == value,stage)
        }
        func navigate(_ p: PanelBinding, to value: String, name: String) throws -> String {
            let path = try goField(p,name:name)
            try typeExact(path,p,value,name:name)
            // Keep actual readback, not merely the requested string, for
            // positive/negative path-binding comparisons.
            guard let observed = path.value as? String, observed == value else { try stop(name+"-type") }
            stage = name + "-return"
            try check(ready() && active(path) && oldBlocked(p),stage)
            app.typeKey(.return,modifierFlags:[])
            try check(path.waitForNonExistence(timeout:5),stage)
            try check(until(8) { original(p,openEnabled:true) && !path.exists }, stage)
            return observed
        }

        // Exact observed #512 candidate shape, strengthened by a unique known
        // browser subtree relation. No role widening, no generic action,
        // no AX setter and no click on either filename representation.
        func projection(_ p: PanelBinding, _ filename: String) -> Bool {
            guard original(p,openEnabled:true) else { return false }
            let pred = NSPredicate(format:"label == %@ OR title == %@ OR value == %@",filename,filename,filename)
            let q = p.panel.descendants(matching:.any).matching(pred)
            guard q.count == 2 else { return false }
            let elems = q.allElementsBoundByAccessibilityElement
            guard elems.count == 2 else { return false }
            let fields = elems.filter { $0.elementType == .textField }
            let staticNames = elems.filter { $0.elementType == .staticText }
            guard fields.count == 1, staticNames.count == 1 else { return false }
            let chosen = fields[0], preview = staticNames[0]
            func valueOnly(_ e:XCUIElement) -> Bool {
                e.exists && (e.value as? String) == filename && e.label != filename &&
                    e.title != filename && e.identifier != filename && !e.frame.isEmpty &&
                    p.panel.frame.intersects(e.frame)
            }
            guard valueOnly(chosen), valueOnly(preview), chosen.isSelected, active(chosen),
                  preview.isEnabled, !preview.isSelected, !preview.isHittable,
                  chosen.frame != preview.frame else { return false }
            let browserQ = p.panel.descendants(matching:.browser)
            guard browserQ.count == 1 else { return false }
            let browsers = browserQ.allElementsBoundByAccessibilityElement
            guard browsers.count == 1, browsers[0].exists, browsers[0].isEnabled,
                  browsers[0].frame.intersects(chosen.frame) else { return false }
            let exactFields = browsers[0].descendants(matching:.textField).matching(pred)
            guard exactFields.count == 1 else { return false }
            let scoped = exactFields.allElementsBoundByAccessibilityElement
            guard scoped.count == 1, valueOnly(scoped[0]), scoped[0].isSelected,
                  active(scoped[0]), scoped[0].frame == chosen.frame else { return false }
            // #512 had zero exact-name table/outline/cell projections.
            let rows:[XCUIElement.ElementType] = [.tableRow,.outlineRow,.cell]
            return rows.allSatisfy { p.panel.descendants(matching:$0).containing(pred).count == 0 }
        }
        func exclusive(_ p:PanelBinding, name:String, other:String) -> Bool {
            guard projection(p,name) else { return false }
            let pred = NSPredicate(format:"value == %@ OR label == %@ OR title == %@",other,other,other)
            let q = p.panel.descendants(matching:.any).matching(pred)
            guard q.count <= 8 else { return false }
            let nodes = q.allElementsBoundByAccessibilityElement
            guard nodes.count <= 8 else { return false }
            // Any selected alternate synthetic item defeats a one-file claim.
            return !projection(p,other) && !nodes.contains { $0.exists && $0.isSelected }
        }
        func completeProof(_ p:PanelBinding, name:String, other:String, requested:String, observed:String) -> Bool {
            observed == requested && exclusive(p,name:name,other:other)
        }
        func clickEnd(_ p:PanelBinding, open:Bool, choice:Int, name:String, proof:() -> Bool = { true }) throws {
            stage = name + "-finish"
            try check(original(p,openEnabled:open),stage)
            if open {
                guard let r = ownerActive(p,choice:choice,newCallback:true),
                      ownerValid(r,p),original(p,openEnabled:true),proof(),ready(),active(p.open),
                      ownerStill(p,r,choice:choice)
                else { try stop(name+"-owner") }
                p.open.click()
            } else {
                guard let r=ownerActive(p,choice:choice,newCallback:false), proof(),
                      ready(),active(p.cancel),ownerStill(p,r,choice:choice) else { try stop(name+"-owner") }
                p.cancel.click()
            }
            try check(ownerFinished(p,outcome:open ? 1 : 2,delivered:open ? choice : 0),stage)
        }
        func choose(_ p:PanelBinding, path:String,name:String,other:String,choice:Int,caseName:String) throws -> String {
            let observed = try navigate(p,to:path,name:caseName)
            stage = caseName+"-projection"
            try check(until(6) { completeProof(p,name:name,other:other,requested:path,observed:observed) },stage)
            stage = caseName+"-owner"
            guard ownerActive(p,choice:choice,newCallback:true) != nil else { try stop(stage) }
            try check(completeProof(p,name:name,other:other,requested:path,observed:observed),stage)
            return observed
        }

        do {
            try check(rootPath.hasPrefix("/") && root.resolvingSymlinksInPath().path == root.path &&
                root.lastPathComponent.hasPrefix("omh-selection.") &&
                FileManager.default.fileExists(atPath:bundle.appendingPathComponent("Contents/MacOS/SelectionQualification").path) &&
                !FileManager.default.fileExists(atPath:statePath.path), "preflight")
            app.launchEnvironment = ["QUALIFICATION_ROOT":root.path]
            app.launch()
            try check(until(12) { ready() && readout()?.epoch == 0 && button("Open empty sheet") != nil },"launch")

            // Negative 1: actual empty directory, no chosen native file.
            let none = try begin("none")
            try check(!projection(none,"main.ts") && !projection(none,"other.ts") &&
                      ownerActive(none,choice:0,newCallback:false) != nil,"none-negative")
            try clickEnd(none,open:false,choice:0,name:"none")
            flags["noSelection"]=true

            // Negative 1b: both actual named synthetic files are visible in
            // the browser, but neither is selected (not merely an absent file).
            let populated = try begin("populated",mode:1)
            func presentUnselected(_ p:PanelBinding,_ file:String) -> Bool {
                guard original(p,openEnabled:false) else { return false }
                let b=p.panel.descendants(matching:.browser)
                guard b.count==1 else { return false }
                let bs=b.allElementsBoundByAccessibilityElement
                guard bs.count==1,bs[0].exists else { return false }
                let pred=NSPredicate(format:"value == %@ OR label == %@ OR title == %@",file,file,file)
                let q=p.panel.descendants(matching:.any).matching(pred)
                let scoped=bs[0].descendants(matching:.any).matching(pred)
                guard 0<q.count,q.count<=8,0<scoped.count,scoped.count<=8 else { return false }
                let all=q.allElementsBoundByAccessibilityElement, names=scoped.allElementsBoundByAccessibilityElement
                guard all.count<=8,names.count<=8 else { return false }
                return !all.contains{ $0.exists && $0.isSelected } &&
                    names.contains{ $0.exists && !$0.isSelected && !$0.frame.isEmpty &&
                        p.panel.frame.intersects($0.frame) && bs[0].frame.intersects($0.frame) }
            }
            try check(until(6){ presentUnselected(populated,"main.ts") && presentUnselected(populated,"other.ts") } &&
                !projection(populated,"main.ts") && !projection(populated,"other.ts") &&
                ownerActive(populated,choice:0,newCallback:false) != nil,"populated-negative")
            try clickEnd(populated,open:false,choice:0,name:"populated") {
                presentUnselected(populated,"main.ts") && presentUnselected(populated,"other.ts")
            }
            flags["populatedNoSelection"]=true

            // Negative 2: genuine active Go to Folder field, exact filename
            // text selected with real Cmd+A replacement evidence, but no file
            // selected. The bound original sheet must remain blocked.
            let text = try begin("text")
            let tf = try goField(text,name:"text")
            try typeExact(tf,text,"main.ts",name:"text")
            try typeExact(tf,text,"other.ts",name:"text")
            try typeExact(tf,text,"main.ts",name:"text")
            stage = "text-negative"
            try check(ready() && active(tf) && oldBlocked(text),stage)
            tf.typeKey("a",modifierFlags:.command)
            try check(ready() && active(tf) && oldBlocked(text) && (tf.value as? String) == "main.ts" &&
                  !projection(text,"main.ts") && !completeProof(text,name:"main.ts",other:"other.ts",requested:fixtureA,observed:"main.ts") &&
                  ownerActive(text,choice:0,newCallback:false) != nil,stage)
            try check(ready() && active(tf) && oldBlocked(text),stage)
            app.typeKey(.escape,modifierFlags:[])
            try check(tf.waitForNonExistence(timeout:5) && until(8) { original(text,openEnabled:false) },"text-return")
            try clickEnd(text,open:false,choice:0,name:"text")
            flags["textOnly"]=true

            // Genuine single A and B in separate modal epochs. Actual owning
            // callback and live URLs precede each actual Open, final URLs agree.
            let a = try begin("a")
            let aPath = try choose(a,path:fixtureA,name:"main.ts",other:"other.ts",choice:1,caseName:"a")
            try check(completeProof(a,name:"main.ts",other:"other.ts",requested:fixtureA,observed:aPath),"a-projection")
            try clickEnd(a,open:true,choice:1,name:"a") {
                completeProof(a,name:"main.ts",other:"other.ts",requested:fixtureA,observed:aPath)
            }
            flags["roleA"]=true

            let b = try begin("b")
            let bPath = try choose(b,path:fixtureB,name:"other.ts",other:"main.ts",choice:2,caseName:"b")
            try check(!exclusive(b,name:"main.ts",other:"other.ts") &&
                !completeProof(b,name:"main.ts",other:"other.ts",requested:fixtureA,observed:bPath),"b-negative")
            try clickEnd(b,open:true,choice:2,name:"b") {
                completeProof(b,name:"other.ts",other:"main.ts",requested:fixtureB,observed:bPath) &&
                !exclusive(b,name:"main.ts",other:"other.ts")
            }
            flags["roleB"]=true
            flags["wrongFileRejected"]=true

            // Same basename, distinct actual canonical path. Require the
            // tempting name-only projection to occur, and the full predicate
            // to reject it; owner confirms the actual decoy, not target A.
            let d = try begin("decoy")
            let dPath = try choose(d,path:decoy,name:"main.ts",other:"other.ts",choice:3,caseName:"decoy")
            try check(exclusive(d,name:"main.ts",other:"other.ts") &&
                !completeProof(d,name:"main.ts",other:"other.ts",requested:fixtureA,observed:dPath),"decoy-negative")
            try clickEnd(d,open:true,choice:3,name:"decoy") {
                completeProof(d,name:"main.ts",other:"other.ts",requested:decoy,observed:dPath) &&
                !completeProof(d,name:"main.ts",other:"other.ts",requested:fixtureA,observed:dPath)
            }
            flags["decoyRejected"]=true

            // Actual multiselect from the restored native file browser. No
            // imagined selection or setter: Cmd+A must produce owner URLs A+B.
            // If AX shows only one selected viable field during A+B, HOLD.
            let both = try begin("both")
            let bothPath = try choose(both,path:fixtureA,name:"main.ts",other:"other.ts",choice:1,caseName:"both")
            stage = "both-select"
            try check(original(both,openEnabled:true) && ready(),stage)
            app.typeKey("a",modifierFlags:.command)
            guard ownerActive(both,choice:4,newCallback:true) != nil else { try stop(stage) }
            try check(original(both,openEnabled:true) &&
                !exclusive(both,name:"main.ts",other:"other.ts") &&
                !exclusive(both,name:"other.ts",other:"main.ts") &&
                !completeProof(both,name:"main.ts",other:"other.ts",requested:fixtureA,observed:bothPath),"both-negative")
            try clickEnd(both,open:true,choice:4,name:"both") {
                !exclusive(both,name:"main.ts",other:"other.ts") && !exclusive(both,name:"other.ts",other:"main.ts")
            }
            flags["multipleRejected"]=true

            // Cancellation after genuine selection never yields delivered URLs.
            let c = try begin("cancel")
            let cPath = try choose(c,path:fixtureA,name:"main.ts",other:"other.ts",choice:1,caseName:"cancel")
            stage = "cancel-finish"
            guard let cancelState=ownerActive(c,choice:1,newCallback:true),original(c,openEnabled:true),
                  completeProof(c,name:"main.ts",other:"other.ts",requested:fixtureA,observed:cPath),
                  ready(),active(c.cancel),ownerStill(c,cancelState,choice:1) else { try stop(stage) }
            c.cancel.click()
            try check(ownerFinished(c,outcome:2,delivered:0), stage)
            flags["cancelRejected"]=true

            flags["ownerBeforeOpen"] = true
            flags["ownerActualOpen"] = true
            // Only the three owned fixture files; exact bytes remain intact.
            try check((try? Data(contentsOf:URL(fileURLWithPath:fixtureA))) == Data("qualification A\n".utf8) &&
                (try? Data(contentsOf:URL(fileURLWithPath:fixtureB))) == Data("qualification B\n".utf8) &&
                (try? Data(contentsOf:URL(fileURLWithPath:decoy))) == Data("qualification decoy\n".utf8),"integrity")
            flags["fixtureIntegrity"]=true
            try check(ready() && app.sheets.count==0,"exit")
            app.terminate()
            try check(until(5) { app.state == .notRunning },"exit")
            flags["ownerExited"]=true
            try check(epoch == 8 && flags.values.allSatisfy { $0 },"end")
            stage="qualified"
        } catch {
            // No raw NSError, path, typed string, UI tree, or screenshot is emitted.
            if app.state != .notRunning && ready() { app.terminate() }
        }
        let report:[String:Any] = ["version":1,"stage":stage,"flags":flags,"startedEpochs":epoch]
        if let data = try? JSONSerialization.data(withJSONObject:report,options:[.sortedKeys]) {
            let e = XCTAttachment(data:data,uniformTypeIdentifier:"public.json")
            e.name = "SelectionQualificationResult"
            e.lifetime = .keepAlways
            add(e)
        }
        XCTAssertTrue(stage == "qualified" && flags.values.allSatisfy { $0 }, "SYNTHETIC_SELECTION_QUALIFICATION_HOLD")
    }
}
