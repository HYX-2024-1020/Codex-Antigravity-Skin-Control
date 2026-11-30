import AppKit

struct HostLaunch {
    let codex: Bool

    var name: String { codex ? "Codex" : "Antigravity" }
    var bundleID: String { codex ? "com.openai.codex" : "com.google.antigravity" }
    var dataDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/\(name)", isDirectory: true)
    }

    func open(_ completed: @escaping (Error?) -> Void) {
        let workspace = NSWorkspace.shared
        guard let url = workspace.urlForApplication(withBundleIdentifier: bundleID) else {
            completed(NSError(domain: "SkinControl", code: 1,
                userInfo: [NSLocalizedDescriptionKey: "请先安装 \(name) 桌面版。"]))
            return
        }
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first,
           let started = running.launchDate, Date().timeIntervalSince(started) > 3 {
            let portFile = dataDirectory.appendingPathComponent("DevToolsActivePort")
            let modified = try? portFile.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            if (modified ?? .distantPast) < started.addingTimeInterval(-1) {
                completed(NSError(domain: "SkinControl", code: 2,
                    userInfo: [NSLocalizedDescriptionKey: "请先在 \(name) 中按 ⌘Q，再从原来的图标打开。"]))
                return
            }
        }
        let config = NSWorkspace.OpenConfiguration()
        config.arguments = ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"]
        if codex { config.arguments += ["--user-data-dir=\(dataDirectory.path)"] }
        workspace.openApplication(at: url, configuration: config) { _, error in completed(error) }
    }
}

final class HostStartupObserver: NSObject {
    private let host: HostLaunch
    private var relaunching = false

    init(codex: Bool) {
        host = HostLaunch(codex: codex)
    }

    func start() {
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(hostStarted(_:)),
            name: NSWorkspace.didLaunchApplicationNotification, object: nil
        )
    }

    private var wallpaperEnabled: Bool {
        let root = FileManager.default.homeDirectoryForCurrentUser
        let path = host.codex ? "Library/Application Support/SkinControl/codex.json"
            : ".gemini/config/wallpaper-engine-control/theme-config.json"
        guard let data = try? Data(contentsOf: root.appendingPathComponent(path)),
              let settings = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        if host.codex { return settings["enabled"] as? Bool == true }
        return (settings["injection"] as? [String: Any])?["enabled"] as? Bool == true
    }

    @objc private func hostStarted(_ notification: Notification) {
        guard let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.bundleIdentifier == host.bundleID, !relaunching, wallpaperEnabled,
              let started = app.launchDate, abs(started.timeIntervalSinceNow) < 3,
              isNormalLaunch(app) else { return }
        relaunching = true
        if app.terminate() { reopen(after: app, retries: 80) }
        else { relaunching = false }
    }

    private func isNormalLaunch(_ app: NSRunningApplication) -> Bool {
        guard let executable = app.executableURL?.path else { return false }
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/ps")
        process.arguments = ["-ww", "-p", String(app.processIdentifier), "-o", "command="]
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return false }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return false }
        let command = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        if command == executable { return true }
        guard command.hasPrefix(executable + " ") else { return false }
        return command.dropFirst(executable.count + 1).range(of: "^-psn_[0-9]+_[0-9]+$", options: .regularExpression) != nil
    }

    private func reopen(after app: NSRunningApplication, retries: Int) {
        if app.isTerminated {
            host.open { [weak self] _ in
                DispatchQueue.main.async { self?.relaunching = false }
            }
        } else if retries > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                self?.reopen(after: app, retries: retries - 1)
            }
        } else {
            relaunching = false
        }
    }
}
