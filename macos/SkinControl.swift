import AppKit
import UniformTypeIdentifiers

private final class PanelSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private final class SettingsView: NSView {
    override var isFlipped: Bool { true }
}

final class SkinControl: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let fileManager = FileManager.default
    private let codex = Bundle.main.object(forInfoDictionaryKey: "SkinTarget") as? String == "codex"
    private let resources = Bundle.main.resourceURL!
    private var window: NSWindow!
    private let status = NSTextField(wrappingLabelWithString: "")
    private let filename = NSTextField(labelWithString: "")
    private let opacity = NSSlider(value: 0.48, minValue: 0.08, maxValue: 1, target: nil, action: nil)
    private let blur = NSSlider(value: 0, minValue: 0, maxValue: 24, target: nil, action: nil)
    private let fit = NSPopUpButton()
    private var sliders: [(String, NSSlider, NSTextField)] = []
    private var switches: [(String, NSButton)] = []
    private var colors: [(String, NSColorWell)] = []
    private var options: [String: Any] = [:]
    private var pauseButton: NSButton!
    private var wallpaper: URL?
    private var statusTimer: Timer?
    private var workerAvailable = false
    private var wallpaperActive = false
    private var checkingAntigravity = false
    private lazy var statusSession = URLSession(configuration: .ephemeral, delegate: PanelSessionDelegate(), delegateQueue: nil)

    private var host: HostLaunch { HostLaunch(codex: codex) }
    private var hostName: String { host.name }
    private var node: URL? {
        let paths = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
        let candidates = paths + ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]
        return candidates.map { URL(fileURLWithPath: $0).appendingPathComponent("node") }.first { candidate in
            guard fileManager.isExecutableFile(atPath: candidate.path) else { return false }
            let process = Process()
            let output = Pipe()
            process.executableURL = candidate
            process.arguments = ["--version"]
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            guard (try? process.run()) != nil else { return false }
            process.waitUntilExit()
            let version = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            let major = version.dropFirst().split(separator: ".").first.flatMap { Int($0) } ?? 0
            return process.terminationStatus == 0 && major >= 22
        }
    }

    private var configDirectory: URL {
        fileManager.homeDirectoryForCurrentUser.appendingPathComponent(".gemini/config", isDirectory: true)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let title = "皮肤控制台 · " + hostName
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        let show = appMenu.addItem(withTitle: "显示皮肤控制台", action: #selector(showConsole), keyEquivalent: "")
        show.target = self
        let close = appMenu.addItem(withTitle: "收起窗口", action: #selector(closeConsole), keyEquivalent: "w")
        close.target = self
        appMenu.addItem(.separator())
        if !codex {
            let install = appMenu.addItem(withTitle: "安装后台服务", action: #selector(installPlugin), keyEquivalent: "")
            install.target = self
            appMenu.addItem(.separator())
        }
        appMenu.addItem(withTitle: "退出皮肤控制台", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)
        NSApp.mainMenu = mainMenu

        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 25, weight: .semibold)
        status.textColor = .secondaryLabelColor
        status.maximumNumberOfLines = 0
        filename.lineBreakMode = .byTruncatingMiddle

        let content = NSStackView()
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 15
        content.addArrangedSubview(heading)
        fit.addItems(withTitles: codex ? ["填满窗口", "完整显示", "毛玻璃补边"] : ["填满窗口", "完整显示"])
        content.addArrangedSubview(row([button("选择本地壁纸…", #selector(pickWallpaper)),
                                        button("导入预设…", #selector(choosePreset)), filename]))
        filename.widthAnchor.constraint(lessThanOrEqualToConstant: 240).isActive = true
        let apply = button("应用壁纸", #selector(applyWallpaper))
        apply.keyEquivalent = "\r"
        pauseButton = button("暂停视频", #selector(togglePause))
        content.addArrangedSubview(row([apply, pauseButton, button("恢复原样", #selector(removeWallpaper))]))
        status.stringValue = "已保存的皮肤会随 \(hostName) 自动恢复。"
        content.addArrangedSubview(status)
        opacity.setAccessibilityLabel("壁纸不透明度")
        blur.setAccessibilityLabel("壁纸模糊")
        for control in [opacity, blur, fit] as [NSControl] {
            control.target = self
            control.action = #selector(adjustWallpaper)
        }
        opacity.isContinuous = false
        blur.isContinuous = false
        content.addArrangedSubview(parameterRow("显示方式", fit))
        content.addArrangedSubview(parameterRow("壁纸不透明度", opacity))
        content.addArrangedSubview(parameterRow("壁纸模糊（px）", blur))
        opacity.widthAnchor.constraint(equalToConstant: 235).isActive = true
        blur.widthAnchor.constraint(equalToConstant: 235).isActive = true
        addSlider("亮度", "brightness", 1, 0...2, to: content)
        addSlider("对比度", "contrast", 1, 0...2, to: content)
        addSlider("饱和度", "saturation", 1, 0...3, to: content)
        addSlider("暗色遮罩", "dim", codex ? 0 : 0.1, 0...1, to: content)
        let appearance = NSTextField(labelWithString: "局部玻璃")
        appearance.font = .systemFont(ofSize: 16, weight: .semibold)
        content.addArrangedSubview(appearance)
        if codex {
            addSlider("面板强度", "surface", 0.24, 0...1, to: content)
            addSwitch("用户消息气泡毛玻璃", "glassEnabled", false, to: content)
            addSlider("气泡雾化（px）", "glassBlur", 9, 0...40, to: content)
            addSlider("气泡透明度", "transparency", 0.4, 0...1, to: content)
            addSlider("气泡保真度", "glassFidelity", 0, 0...1, to: content)
            addColor("气泡颜色", "tint", "#0d1524", to: content)
            let fillHeading = NSTextField(labelWithString: "毛玻璃补边")
            fillHeading.font = .systemFont(ofSize: 16, weight: .semibold)
            content.addArrangedSubview(fillHeading)
            addSlider("补边浓度", "fillOpacity", 0.65, 0...1, to: content)
            addSlider("补边模糊（px）", "fillBlur", 12, 0...40, to: content)
        } else {
            addSlider("边框白色权重（%）", "border", 35, 0...100, to: content)
            addSlider("透明度（%）", "transparency", 40, 0...100, to: content)
            addSlider("雾化（px）", "blur", 9, 0...40, to: content)
            addSlider("侧栏保真度（%）", "fidelity", 20, 0...100, to: content)
            addSlider("气泡保真度（%）", "chatFidelity", 0, 0...100, to: content)
            addSlider("左栏圆角（px）", "leftRadius", 20, 0...40, to: content)
            addSlider("右栏圆角（px）", "rightRadius", 20, 0...40, to: content)
            addSwitch("侧栏玻璃", "sidebarGlass", true, to: content)
            addColor("玻璃色", "tint", "#0d1524", to: content)
            addColor("强调色", "accent", "#67dce7", to: content)
            addColor("对话文字色", "chatColor", "#ffffff", to: content)
        }
        if codex { loadCodexSettings() } else { loadAntigravitySettings() }
        updatePauseButton()
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        let document = SettingsView()
        scroll.documentView = document
        document.translatesAutoresizingMaskIntoConstraints = false
        content.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(content)
        NSLayoutConstraint.activate([
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            content.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: 24),
            content.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -24),
            content.topAnchor.constraint(equalTo: document.topAnchor, constant: 24),
            content.bottomAnchor.constraint(equalTo: document.bottomAnchor, constant: -24),
            status.widthAnchor.constraint(equalTo: content.widthAnchor)
        ])
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 585, height: 690),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        window.contentMinSize = NSSize(width: 565, height: 405)
        window.title = title
        window.delegate = self
        window.contentView = scroll
        window.center()
        showConsole()
        NSApp.activate(ignoringOtherApps: true)
        startLaunchObserver()
        if codex {
            if wallpaperActive { adjustWallpaper() }
            else { _ = startWorker() }
        } else {
            refreshInstalledPlugin()
            refreshAntigravityStatus()
            statusTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                guard let self, self.window.isVisible else { return }
                self.refreshAntigravityStatus()
            }
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--import-preset"),
           CommandLine.arguments.indices.contains(flag + 1) {
            importPreset(URL(fileURLWithPath: CommandLine.arguments[flag + 1]))
        }
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        NSButton(title: title, target: self, action: action)
    }

    private func row(_ views: [NSView]) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .horizontal
        stack.spacing = 12
        stack.alignment = .centerY
        return stack
    }

    private var commonKeys: [String] { ["brightness", "contrast", "saturation", "dim"] }

    private func parameterRow(_ title: String, _ control: NSControl, _ value: NSTextField? = nil) -> NSStackView {
        let label = NSTextField(labelWithString: title)
        label.widthAnchor.constraint(equalToConstant: 135).isActive = true
        control.setAccessibilityLabel(title)
        if let value {
            control.widthAnchor.constraint(equalToConstant: 235).isActive = true
            value.widthAnchor.constraint(equalToConstant: 55).isActive = true
            return row([label, control, value])
        }
        return row([label, control])
    }

    private func addSlider(_ title: String, _ key: String, _ initial: Double,
                           _ range: ClosedRange<Double>, to content: NSStackView) {
        let slider = NSSlider(value: initial, minValue: range.lowerBound, maxValue: range.upperBound,
                              target: self, action: #selector(adjustWallpaper))
        slider.isContinuous = false
        let value = NSTextField(labelWithString: "")
        value.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        sliders.append((key, slider, value))
        options[key] = initial
        content.addArrangedSubview(parameterRow(title, slider, value))
    }

    private func addSwitch(_ title: String, _ key: String, _ initial: Bool, to content: NSStackView) {
        let control = NSButton(checkboxWithTitle: title, target: self, action: #selector(adjustWallpaper))
        switches.append((key, control))
        options[key] = initial
        content.addArrangedSubview(control)
    }

    private func addColor(_ title: String, _ key: String, _ initial: String, to content: NSStackView) {
        let well = NSColorWell()
        well.target = self
        well.action = #selector(adjustWallpaper)
        colors.append((key, well))
        options[key] = initial
        content.addArrangedSubview(parameterRow(title, well))
    }

    private func showOptions() {
        for (key, slider, value) in sliders {
            if let number = options[key] as? Double { slider.doubleValue = number }
            value.stringValue = displayValue(slider)
        }
        for (key, control) in switches { control.state = options[key] as? Bool == true ? .on : .off }
        for (key, well) in colors {
            guard let hex = options[key] as? String, hex.count == 7, hex.hasPrefix("#"),
                  let rgb = Int(hex.dropFirst(), radix: 16) else { continue }
            well.color = NSColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                                 blue: CGFloat(rgb & 255) / 255, alpha: 1)
        }
    }

    private func displayValue(_ slider: NSSlider) -> String {
        slider.maxValue == 1 ? String(format: "%.0f%%", slider.doubleValue * 100)
            : String(format: slider.maxValue <= 3 ? "%.2f" : "%.1f", slider.doubleValue)
    }

    private func readOptions() {
        for (key, slider, value) in sliders {
            options[key] = slider.doubleValue
            value.stringValue = displayValue(slider)
        }
        for (key, control) in switches { options[key] = control.state == .on }
        for (key, well) in colors {
            guard let color = well.color.usingColorSpace(.sRGB) else { continue }
            options[key] = String(format: "#%02x%02x%02x", Int((color.redComponent * 255).rounded()),
                                  Int((color.greenComponent * 255).rounded()), Int((color.blueComponent * 255).rounded()))
        }
    }

    private var selectedFit: String { ["cover", "contain", "glass"][max(0, fit.indexOfSelectedItem)] }

    private func selectFit(_ value: String?) {
        let index = value == "glass" && codex ? 2 : (value == "contain" ? 1 : 0)
        fit.selectItem(at: index)
    }

    private func updatePauseButton() {
        pauseButton.title = options["paused"] as? Bool == true ? "继续播放" : "暂停视频"
    }

    @objc private func togglePause() {
        options["paused"] = options["paused"] as? Bool != true
        updatePauseButton()
        adjustWallpaper()
    }

    @objc private func choosePreset() {
        let panel = NSOpenPanel()
        panel.message = "选择预设 JSON，素材应保留在预设指定的相对路径。"
        panel.allowedContentTypes = [.json]
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let url = panel.url else { return }
            self?.importPreset(url)
        }
    }

    private func importPreset(_ url: URL) {
        do {
            let data = try Data(contentsOf: url)
            guard let preset = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let settings = preset["wallpaper"] as? [String: Any],
                  let path = settings[codex ? "path" : "url"] as? String, !path.isEmpty, !path.hasPrefix("/") else {
                throw CocoaError(.fileReadCorruptFile)
            }
            let directory = url.deletingLastPathComponent().resolvingSymlinksInPath()
            let media = directory.appendingPathComponent(path).standardizedFileURL.resolvingSymlinksInPath()
            guard media.path.hasPrefix(directory.path + "/"), fileManager.isReadableFile(atPath: media.path) else {
                throw CocoaError(.fileNoSuchFile)
            }
            for key in commonKeys + ["playbackRate", "pauseOnHidden"] {
                if let value = settings[key] { options[key] = value }
            }
            if codex {
                let glass = preset["userMessageGlass"] as? [String: Any] ?? [:]
                let fill = preset["glassFill"] as? [String: Any] ?? [:]
                options["surface"] = settings["surface"]
                options["glassEnabled"] = glass["enabled"]
                options["glassBlur"] = glass["blurPx"]
                options["transparency"] = glass["transparency"]
                options["glassFidelity"] = glass["fidelity"]
                options["tint"] = glass["tint"]
                options["fillOpacity"] = fill["opacity"]
                options["fillBlur"] = fill["blurPx"]
                options["storedGlassFidelity"] = preset["storedGlassFidelity"]
                options["behavior"] = preset["behavior"]
            } else {
                options["floatingPreset"] = preset["floating"]
                if let appearance = preset["appearance"] as? [String: Any] { options.merge(appearance) { _, new in new } }
            }
            options["paused"] = false
            showOptions()
            opacity.doubleValue = settings["opacity"] as? Double ?? 1
            blur.doubleValue = settings[codex ? "blurPx" : "blur"] as? Double ?? 0
            selectFit(settings["fit"] as? String)
            wallpaper = media
            filename.stringValue = media.lastPathComponent
            updatePauseButton()
            applyWallpaper()
        } catch {
            statusHoldUntil = Date().addingTimeInterval(8)
            status.stringValue = "无法导入预设：\(error.localizedDescription)"
        }
    }

    private func loadCodexSettings() {
        let defaults = UserDefaults.standard
        let config = (try? readSettings(workerSettings)) ?? [:]
        options.merge(config["appearance"] as? [String: Any] ?? [:]) { _, new in new }
        showOptions()
        if let path = config["file"] as? String, fileManager.isReadableFile(atPath: path) {
            wallpaper = URL(fileURLWithPath: path)
        } else {
            wallpaper = defaults.url(forKey: "wallpaper") ?? resources.appendingPathComponent("halloween-manor-final.png")
        }
        filename.stringValue = wallpaper?.lastPathComponent ?? "万圣夜庄园（内置）"
        opacity.doubleValue = config["opacity"] as? Double ?? defaults.object(forKey: "opacity") as? Double ?? 0.48
        blur.doubleValue = config["blur"] as? Double ?? defaults.double(forKey: "blur")
        wallpaperActive = config["enabled"] as? Bool ?? defaults.bool(forKey: "wallpaperEnabled")
        selectFit(config["fit"] as? String ?? (defaults.bool(forKey: "contain") ? "contain" : "cover"))
    }

    @objc private func pickWallpaper() {
        let panel = NSOpenPanel()
        panel.message = "选择一张图片或一个视频"
        var extensions = ["jpg", "jpeg", "png", "webp", "gif", "avif", "mp4", "m4v", "webm"]
        if !codex { extensions += ["mov", "bmp"] }
        panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let url = panel.url else { return }
            self?.wallpaper = url
            self?.filename.stringValue = url.lastPathComponent
            self?.adjustWallpaper()
        }
    }

    private var workerDirectory: URL {
        fileManager.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/SkinControl")
    }

    private var workerSettings: URL { workerDirectory.appendingPathComponent("codex.json") }
    private var workerStatus: URL { workerDirectory.appendingPathComponent("codex-status.txt") }

    private func launchctl(_ arguments: [String]) throws -> Int32 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        return process.terminationStatus
    }

    private func ensureLaunchAgent(_ label: String, arguments: [String]) throws {
        let domain = "gui/\(getuid())"
        let service = domain + "/" + label
        let agents = fileManager.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents")
        let plist = agents.appendingPathComponent(label + ".plist")
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        try fileManager.createDirectory(at: agents, withIntermediateDirectories: true)
        let config: [String: Any] = [
            "Label": label, "ProgramArguments": arguments + ["--build", build], "KeepAlive": true, "RunAtLoad": true
        ]
        let encoded = try PropertyListSerialization.data(fromPropertyList: config, format: .xml, options: 0)
        let loaded = try launchctl(["print", service]) == 0
        let changed = (try? Data(contentsOf: plist)) != encoded
        if changed {
            if loaded { _ = try launchctl(["bootout", service]) }
            try encoded.write(to: plist, options: .atomic)
        }
        if !loaded || changed {
            for attempt in 0..<5 {
                if try launchctl(["bootstrap", domain, plist.path]) == 0 { return }
                if attempt < 4 { Thread.sleep(forTimeInterval: 0.25) }
            }
            throw NSError(domain: "SkinControl", code: 3,
                userInfo: [NSLocalizedDescriptionKey: "无法启动后台服务。请重新打开控制台。"])
        }
    }

    private func startLaunchObserver() {
        guard let executable = Bundle.main.executableURL else { return }
        let target = codex ? "codex" : "antigravity"
        do {
            try ensureLaunchAgent("com.hyxs.skin-control." + target + "-startup",
                                  arguments: [executable.path, "--watch-host-launches"])
        } catch {
            status.stringValue = error.localizedDescription
        }
    }

    private func startWorker() -> Bool {
        if workerAvailable { return true }
        guard let node else {
            status.stringValue = "需要 Node.js 22 或更新版本。请将 node 安装到 Homebrew 或系统路径。"
            return false
        }
        do {
            try fileManager.createDirectory(at: workerDirectory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
            try ensureLaunchAgent("com.hyxs.skin-control.codex-wallpaper",
                                  arguments: [node.path, resources.appendingPathComponent("codex-wallpaper.mjs").path,
                                              host.dataDirectory.path, workerSettings.path, workerStatus.path])
            workerAvailable = true
            statusTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
                guard let self, self.window.isVisible, Date() >= self.statusHoldUntil,
                      let message = try? String(contentsOf: self.workerStatus, encoding: .utf8) else { return }
                self.status.stringValue = message
            }
            return true
        } catch {
            status.stringValue = error.localizedDescription
            return false
        }
    }

    private func saveWorkerSettings(_ config: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: config, options: [.sortedKeys])
        try data.write(to: workerSettings, options: .atomic)
    }

    @objc private func applyWallpaper() {
        guard let wallpaper else {
            status.stringValue = "请先选择本地壁纸。"
            return
        }
        readOptions()
        if !codex {
            saveAntigravitySettings(wallpaper)
            return
        }
        guard startWorker() else { return }
        updateWallpaper(wallpaper)
    }

    @objc private func adjustWallpaper() {
        readOptions()
        if wallpaperActive { applyWallpaper() }
    }

    private func updateWallpaper(_ wallpaper: URL) {
        do {
            let cached = try cacheWallpaper(wallpaper)
            try saveWorkerSettings(["enabled": true, "file": cached.path, "opacity": opacity.doubleValue,
                                    "blur": blur.doubleValue, "fit": selectedFit, "appearance": options])
            self.wallpaper = cached
            UserDefaults.standard.set(cached, forKey: "wallpaper")
            wallpaperActive = true
            status.stringValue = "正在应用壁纸…"
        } catch {
            statusHoldUntil = Date().addingTimeInterval(8)
            status.stringValue = error.localizedDescription
        }
    }

    private func cacheWallpaper(_ source: URL) throws -> URL {
        let defaults = UserDefaults.standard
        if defaults.url(forKey: "cachedWallpaperSource") == source,
           let cached = defaults.url(forKey: "cachedWallpaper"),
           fileManager.fileExists(atPath: cached.path) {
            return cached
        }
        let directory = workerDirectory.appendingPathComponent("wallpapers", isDirectory: true)
        if source.path.hasPrefix(directory.path + "/"), fileManager.isReadableFile(atPath: source.path) {
            return source
        }
        let cached = try copyWallpaper(source, to: directory, limitMB: 192)
        defaults.set(source, forKey: "cachedWallpaperSource")
        defaults.set(cached, forKey: "cachedWallpaper")
        return cached
    }

    private func copyWallpaper(_ source: URL, to directory: URL, limitMB: Int) throws -> URL {
        let size = try source.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard size.isRegularFile == true, let bytes = size.fileSize, (1...(limitMB * 1024 * 1024)).contains(bytes) else {
            throw NSError(domain: "SkinControl", code: 2,
                userInfo: [NSLocalizedDescriptionKey: "请选择 \(limitMB) MB 以内的图片或视频。"])
        }
        let folder = directory.appendingPathComponent(UUID().uuidString.lowercased())
        let cached = folder.appendingPathComponent(source.lastPathComponent)
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true,
                                        attributes: [.posixPermissions: 0o700])
        do {
            try fileManager.copyItem(at: source, to: cached)
        } catch {
            try? fileManager.removeItem(at: folder)
            throw error
        }
        return cached
    }

    @objc private func removeWallpaper() {
        if !codex {
            saveAntigravitySettings(nil)
            return
        }
        guard startWorker() else { return }
        do {
            var config = try readSettings(workerSettings)
            config["enabled"] = false
            try saveWorkerSettings(config)
            wallpaperActive = false
        } catch {
            statusHoldUntil = Date().addingTimeInterval(8)
            status.stringValue = error.localizedDescription
        }
    }

    private func refreshInstalledPlugin() {
        let plugin = configDirectory.appendingPathComponent("plugins/theme-control-center")
        let bundled = resources.appendingPathComponent("plugin")
        guard fileManager.fileExists(atPath: plugin.appendingPathComponent(".skin-control-macos").path) else { return }
        let files = ["plugin.json", "sidecars/control/server.mjs", "sidecars/control/index.html", "sidecars/control/wallpaper-only.css"]
        if files.contains(where: { relativePath in
            (try? Data(contentsOf: plugin.appendingPathComponent(relativePath))) !=
                (try? Data(contentsOf: bundled.appendingPathComponent(relativePath)))
        }) {
            installPlugin()
        }
    }

    @objc private func installPlugin() {
        guard let node else {
            status.stringValue = "安装插件需要 Node.js 22 或更新版本。请将 node 安装到 Homebrew 或系统路径。"
            return
        }
        let plugins = configDirectory.appendingPathComponent("plugins", isDirectory: true)
        let destination = plugins.appendingPathComponent("theme-control-center", isDirectory: true)
        let staging = plugins.appendingPathComponent(".skin-install-\(UUID().uuidString)")
        let marker = ".skin-control-macos"
        let updating = fileManager.fileExists(atPath: destination.path)
        if updating && !fileManager.fileExists(atPath: destination.appendingPathComponent(marker).path) {
            status.stringValue = "已找到已有的 theme-control-center，请备份并移开原插件后再安装。"
            return
        }
        defer { try? fileManager.removeItem(at: staging) }
        do {
            try fileManager.createDirectory(at: plugins, withIntermediateDirectories: true)
            try fileManager.copyItem(at: resources.appendingPathComponent("plugin"), to: staging)
            let manifest = staging.appendingPathComponent("sidecars/control/sidecar.json")
            let raw = try Data(contentsOf: manifest)
            guard var config = try JSONSerialization.jsonObject(with: raw) as? [String: Any] else {
                status.stringValue = "安装包内的 sidecar.json 无法读取。"
                return
            }
            config["command"] = node.path
            config["has_web_ui"] = false
            config.removeValue(forKey: "ui_config")
            try JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys])
                .write(to: manifest, options: .atomic)
            try Data().write(to: staging.appendingPathComponent(marker))
            if updating {
                _ = try fileManager.replaceItemAt(destination, withItemAt: staging)
            } else {
                try fileManager.moveItem(at: staging, to: destination)
            }
            try enableSidecar()
            statusHoldUntil = Date().addingTimeInterval(8)
            status.stringValue = "后台服务已安装并启用。请退出 Antigravity，再从原图标打开。"
        } catch {
            status.stringValue = error.localizedDescription
        }
    }

    private func enableSidecar() throws {
        let url = configDirectory.appendingPathComponent("config.json")
        var config: [String: Any] = [:]
        if fileManager.fileExists(atPath: url.path) {
            let current = try Data(contentsOf: url)
            guard let parsed = try JSONSerialization.jsonObject(with: current) as? [String: Any] else {
                throw CocoaError(.fileReadCorruptFile)
            }
            config = parsed
        }
        let id = "theme-control-center/control"
        var sidecars = config["sidecars"] as? [String: Any] ?? [:]
        var settings = sidecars[id] as? [String: Any] ?? [:]
        if settings["enabled"] as? Bool == true { return }
        settings["enabled"] = true
        sidecars[id] = settings
        config["sidecars"] = sidecars
        try JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys])
            .write(to: url, options: .atomic)
    }

    private var antigravityDirectory: URL {
        configDirectory.appendingPathComponent("wallpaper-engine-control", isDirectory: true)
    }

    private var antigravitySettings: URL { antigravityDirectory.appendingPathComponent("theme-config.json") }
    private var antigravityImports: URL { antigravityDirectory.appendingPathComponent("imported-wallpapers", isDirectory: true) }
    private var statusHoldUntil = Date.distantPast

    private func readSettings(_ url: URL) throws -> [String: Any] {
        guard fileManager.fileExists(atPath: url.path) else { return [:] }
        let data = try Data(contentsOf: url)
        guard let config = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return config
    }

    private func loadAntigravitySettings() {
        let config = (try? readSettings(antigravitySettings)) ?? [:]
        let settings = config["wallpaper"] as? [String: Any] ?? [:]
        wallpaperActive = (config["injection"] as? [String: Any])?["enabled"] as? Bool == true
        if let path = settings["url"] as? String, path.hasPrefix("/") {
            wallpaper = URL(fileURLWithPath: path)
        }
        filename.stringValue = wallpaper?.lastPathComponent ?? "尚未选择壁纸"
        opacity.doubleValue = settings["opacity"] as? Double ?? 1
        blur.doubleValue = settings["blur"] as? Double ?? 0
        selectFit(settings["fit"] as? String)
        options.merge(config["appearance"] as? [String: Any] ?? [:]) { _, new in new }
        for key in commonKeys + ["paused", "playbackRate", "pauseOnHidden"] {
            if let value = settings[key] { options[key] = value }
        }
        showOptions()
    }

    private func saveAntigravitySettings(_ source: URL?) {
        do {
            var config = try readSettings(antigravitySettings)
            var settings = config["wallpaper"] as? [String: Any] ?? [:]
            var injection = config["injection"] as? [String: Any] ?? [:]
            let chosen: URL?
            if let source {
                let file = source.path.hasPrefix(antigravityImports.path + "/") && fileManager.isReadableFile(atPath: source.path)
                    ? source
                    : try copyWallpaper(source, to: antigravityImports, limitMB: 256)
                chosen = file
                let videos = ["mp4", "m4v", "webm", "mov"]
                settings["url"] = file.path
                settings["type"] = videos.contains(file.pathExtension.lowercased()) ? "video" : "image"
                settings["opacity"] = opacity.doubleValue
                settings["blur"] = blur.doubleValue
                settings["fit"] = selectedFit
                for key in commonKeys + ["paused", "playbackRate", "pauseOnHidden"] {
                    if let value = options[key] { settings[key] = value }
                }
                var appearance = config["appearance"] as? [String: Any] ?? [:]
                let common = Set(commonKeys)
                for key in sliders.map({ $0.0 }).filter({ !common.contains($0) })
                    + switches.map({ $0.0 }) + colors.map({ $0.0 }) {
                    appearance[key] = options[key]
                }
                config["appearance"] = appearance
                if let preset = options["floatingPreset"] as? [String: Any] {
                    var floating = config["floating"] as? [String: Any] ?? [:]
                    floating.merge(preset) { _, new in new }
                    config["floating"] = floating
                }
            } else {
                chosen = nil
            }
            settings["enabled"] = chosen != nil
            injection["enabled"] = chosen != nil
            injection.removeValue(forKey: "lastError")
            config["wallpaper"] = settings
            config["injection"] = injection
            try fileManager.createDirectory(at: antigravityDirectory, withIntermediateDirectories: true,
                                            attributes: [.posixPermissions: 0o700])
            let data = try JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys])
            try data.write(to: antigravitySettings, options: .atomic)
            if let chosen {
                wallpaper = chosen
                filename.stringValue = chosen.lastPathComponent
            }
            wallpaperActive = chosen != nil
            statusHoldUntil = Date().addingTimeInterval(2)
            status.stringValue = chosen == nil ? "已保存恢复原样设置。" : "皮肤已保存，后台会自动应用。"
        } catch {
            statusHoldUntil = Date().addingTimeInterval(8)
            status.stringValue = error.localizedDescription
        }
    }

    private func refreshAntigravityStatus() {
        guard !checkingAntigravity, Date() >= statusHoldUntil else { return }
        let manifest = configDirectory.appendingPathComponent("plugins/theme-control-center/sidecars/control/sidecar.json")
        if !fileManager.fileExists(atPath: manifest.path) {
            status.stringValue = "首次使用时，从应用菜单选择「安装后台服务」。"
            return
        }
        if !wallpaperActive {
            status.stringValue = "选择壁纸后点击「应用壁纸」。"
            return
        }
        let info = antigravityDirectory.appendingPathComponent("sidecar-info.json")
        let offline = "皮肤已保存。从原图标重开 Antigravity 后会应用。"
        guard let data = try? Data(contentsOf: info),
              let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let port = fields["port"] as? Int, (1...65535).contains(port),
              let url = URL(string: "http://127.0.0.1:\(port)/api/status") else {
            status.stringValue = offline
            return
        }
        checkingAntigravity = true
        var request = URLRequest(url: url)
        request.timeoutInterval = 2
        statusSession.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                self.checkingAntigravity = false
                guard Date() >= self.statusHoldUntil, self.wallpaperActive else { return }
                guard (response as? HTTPURLResponse)?.statusCode == 200, response?.url == url,
                      let data,
                      let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    self.status.stringValue = offline
                    return
                }
                let host = state["hostState"] as? [String: Any]
                let video = host?["video"] as? [String: Any]
                if let error = video?["error"] as? Int {
                    self.status.stringValue = "视频播放失败（错误 \(error)）。"
                } else if host?["wallpaperReady"] as? Bool == true {
                    self.status.stringValue = self.options["paused"] as? Bool == true ? "视频已暂停。" : "壁纸已应用。"
                } else {
                    self.status.stringValue = state["cdpConnected"] as? Bool == true ? "正在应用壁纸…" : offline
                }
            }
        }.resume()
    }

    @objc private func showConsole() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }

    @objc private func closeConsole() {
        window.performClose(nil)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showConsole()
        if !codex { refreshAntigravityStatus() }
        return false
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if !codex { refreshAntigravityStatus() }
    }

    func applicationWillTerminate(_ notification: Notification) {
        statusTimer?.invalidate()
    }
}

@main
struct SkinApplication {
    static func main() {
        if CommandLine.arguments.contains("--watch-host-launches") {
            let observer = HostStartupObserver(
                codex: Bundle.main.object(forInfoDictionaryKey: "SkinTarget") as? String == "codex"
            )
            observer.start()
            withExtendedLifetime(observer) { RunLoop.main.run() }
            return
        }
        let app = NSApplication.shared
        let delegate = SkinControl()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }
}
