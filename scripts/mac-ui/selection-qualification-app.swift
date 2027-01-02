import AppKit
import Foundation
import Darwin

// This app is a disposable, standalone test owner. It has no OMH, network,
// provider, consent, credential, receipt, or production code. All reported
// state is fixed enum/count/Boolean data about an app-owned synthetic panel.
private struct OwnerState: Codable {
    var version = 1
    var epoch = 0
    var mode = 0       // 1 fixture directory, 2 empty directory
    var phase = 0      // 0 idle, 1 active sheet, 2 completion
    var sample = 0
    var sampleTick = 0 // monotonic milliseconds, scratch only
    var callbackCount = 0
    var callbackEpoch = 0
    var callbackChoice = 0
    var liveChoice = 0 // 0 none, 1 A, 2 B, 3 same-name decoy, 4 A+B, 5 other
    var outcome = 0    // 0 pending, 1 actual Open, 2 actual Cancel, 3 invalid
    var delivered = 0  // populated only from the owner's actual OK completion URLs
    var flagsExact = false
    var senderValid = true
    var repeatBlocked = false
    var validationCount = 0
    var validationMask = 0 // 1 A, 2 B, 4 decoy, 8 unknown
}

@MainActor private final class QualificationOwner: NSObject, NSApplicationDelegate, NSOpenSavePanelDelegate {
    private let root: URL
    private let fixtureA: String
    private let fixtureB: String
    private let decoy: String
    private var state = OwnerState()
    private var window: NSWindow!
    private var owned: NSOpenPanel?
    private var clock: Timer?
    private var reportOK = true
    private var invalidSender = false

    init(root: URL) {
        self.root = root
        fixtureA = root.appendingPathComponent("fixtures/main.ts").path
        fixtureB = root.appendingPathComponent("fixtures/other.ts").path
        decoy = root.appendingPathComponent("decoy/main.ts").path
    }

    private func choice(_ urls: [URL]) -> Int {
        // Compare only exact fixture paths; never serialize an actual URL.
        if urls.isEmpty { return 0 }
        guard urls.count <= 2, urls.allSatisfy({ $0.isFileURL }) else { return 5 }
        let paths = urls.map { $0.path }.sorted()
        if paths == [fixtureA] { return 1 }
        if paths == [fixtureB] { return 2 }
        if paths == [decoy] { return 3 }
        if paths == [fixtureA, fixtureB].sorted() { return 4 }
        return 5
    }

    private func report() {
        guard reportOK else { return }
        state.senderValid = !invalidSender
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            let bytes = try encoder.encode(state)
            guard bytes.count <= 1024 else { reportOK = false; return }
            // This is an app-owned diagnostic status, not an approval receipt.
            // It contains neither paths nor a secret and is never uploaded.
            try bytes.write(to: root.appendingPathComponent("owner-state.json"), options: [.atomic])
        } catch { reportOK = false }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSRect(x: 0, y: 0, width: 1320, height: 870)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Synthetic selection qualification"
        window.level = .normal
        window.isReleasedWhenClosed = false
        window.center()
        let label = NSTextField(labelWithString: "Synthetic selection qualification")
        let fixtures = NSButton(title: "Open fixture sheet", target: self, action: #selector(openFixtures(_:)))
        let empty = NSButton(title: "Open empty sheet", target: self, action: #selector(openEmpty(_:)))
        let stack = NSStackView(views: [label, fixtures, empty])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        let view = NSView()
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        window.contentView = view
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        report()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    @objc private func openFixtures(_ sender: Any?) { begin(mode: 1) }
    @objc private func openEmpty(_ sender: Any?) { begin(mode: 2) }

    private func flagsExact(_ panel: NSOpenPanel) -> Bool {
        panel.allowsMultipleSelection && panel.canChooseFiles && !panel.canChooseDirectories &&
            panel.allowsOtherFileTypes && panel.allowedFileTypes == nil && panel.accessoryView == nil &&
            window.styleMask.contains(.titled) && window.level == .normal
    }

    private func begin(mode: Int) {
        guard owned == nil, clock == nil, reportOK, !invalidSender, state.epoch < 8,
              state.phase == 0 || state.phase == 2, mode == 1 || mode == 2 else { return }
        let next = state.epoch + 1
        state = OwnerState()
        state.epoch = next
        state.mode = mode
        let panel = NSOpenPanel()
        // Electron v45.4.1 file_select_helper.cc SELECT_OPEN_MULTI_FILE;
        // Chromium 156.0.8078.100 select_file_dialog_bridge.mm exact all-types,
        // no-accessory native open-sheet configuration. No name is preset.
        panel.allowsMultipleSelection = true
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsOtherFileTypes = true
        panel.allowedFileTypes = nil
        // Only the initial directory is constrained to disposable fixtures.
        // No selection, filename, favorite, view mode, or system preference is set.
        panel.directoryURL = root.appendingPathComponent(mode == 1 ? "fixtures" : "empty", isDirectory: true)
        state.flagsExact = flagsExact(panel)
        guard state.flagsExact else { state.outcome = 3; state.phase = 2; report(); return }
        owned = panel
        state.phase = 1
        panel.delegate = self
        state.liveChoice = choice(panel.urls)
        state.sampleTick = tick()
        report()
        panel.beginSheetModal(for: window) { [weak self, weak panel] result in
            guard let self = self, let panel = panel, self.owned === panel,
                  self.state.epoch == next, self.state.phase == 1 else { return }
            self.clock?.invalidate()
            self.clock = nil
            // This is the same documented owning panel API used in Chromium's
            // genuine Open completion. A Cancel is never counted as delivered.
            self.state.flagsExact = self.state.flagsExact && self.flagsExact(panel)
            self.state.liveChoice = self.choice(panel.urls)
            if result == .OK {
                self.state.outcome = 1
                self.state.delivered = self.choice(panel.urls)
            } else if result == .cancel {
                self.state.outcome = 2
                self.state.delivered = 0
            } else { self.state.outcome = 3 }
            self.state.phase = 2
            self.state.sample += 1
            self.state.sampleTick = self.tick()
            panel.delegate = nil
            self.owned = nil
            self.report()
        }
        let timer = Timer(timeInterval: 0.2, target: self, selector: #selector(sample(_:)),
                          userInfo: next, repeats: true)
        clock = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func tick() -> Int { Int(ProcessInfo.processInfo.systemUptime * 1000) }

    @objc private func sample(_ sender: Timer) {
        guard let panel = owned, clock === sender, let next = sender.userInfo as? Int,
              state.epoch == next, state.phase == 1 else { return }
        // Passive, app-owned read-only snapshot for pre-Open correlation;
        // no selection APIs, control actions, or cross-process AX setters.
        state.flagsExact = state.flagsExact && flagsExact(panel)
        state.liveChoice = choice(panel.urls)
        state.sample += 1
        state.sampleTick = tick()
        report()
    }

    func panelSelectionDidChange(_ sender: Any?) {
        guard let panel = sender as? NSOpenPanel, owned === panel, state.phase == 1 else {
            invalidSender = true
            report()
            return
        }
        state.flagsExact = state.flagsExact && flagsExact(panel)
        state.callbackCount += 1
        state.callbackEpoch = state.epoch
        state.callbackChoice = choice(panel.urls)
        state.liveChoice = state.callbackChoice
        report()
    }

    func panel(_ sender: Any, validate url: URL) throws {
        guard let panel = sender as? NSOpenPanel, owned === panel, state.phase == 1 else {
            invalidSender = true; report()
            throw NSError(domain: "SelectionQualification", code: 2)
        }
        // Mirror Chromium SelectFileDialogDelegate::validateURL's key-repeat
        // rejection. Do not filter or rewrite any URL.
        if let event = NSApp.currentEvent, event.type == .keyDown, event.isARepeat {
            state.repeatBlocked = true
            report()
            throw NSError(domain: "SelectionQualification", code: 1)
        }
        // Apple documents this callback once per selected item when the
        // genuine Open button is clicked; corroborate, never filter the URLs.
        state.validationCount += 1
        switch choice([url]) {
        case 1: state.validationMask |= 1
        case 2: state.validationMask |= 2
        case 3: state.validationMask |= 4
        default: state.validationMask |= 8
        }
        report()
    }
}

@main private struct SelectionQualificationMain {
    @MainActor static func main() {
        let env = ProcessInfo.processInfo.environment
        guard let input = env["QUALIFICATION_ROOT"], !input.isEmpty,
              input.hasPrefix("/"), !input.contains("\n") else { exit(71) }
        let root = URL(fileURLWithPath: input, isDirectory: true)
        guard root.resolvingSymlinksInPath().path == root.path,
              root.lastPathComponent.hasPrefix("omh-selection."),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("fixtures/main.ts").path),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("fixtures/other.ts").path),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("decoy/main.ts").path),
              FileManager.default.fileExists(atPath: root.appendingPathComponent("empty").path),
              !FileManager.default.fileExists(atPath: root.appendingPathComponent("owner-state.json").path)
        else { exit(71) }
        let app = NSApplication.shared
        let owner = QualificationOwner(root: root)
        app.setActivationPolicy(.regular)
        app.delegate = owner
        withExtendedLifetime(owner) { app.run() }
    }
}
