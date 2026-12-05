import Foundation
import CoreGraphics
import ImageIO
import Observation

#if canImport(UIKit)
import UIKit
#endif

public struct ScreenMonitorInfo: Identifiable, Hashable, Sendable {
    public var id: Int { index }
    public let index: Int
    public let name: String
    public let primary: Bool
    public let width: Int
    public let height: Int
}

public struct ScreenDirtyPatch: Sendable {
    public let x: Int
    public let y: Int
    public let width: Int
    public let height: Int
    public let frameWidth: Int
    public let frameHeight: Int
    public let jpegData: Data
}

public enum ScreenSocketState: Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    /// The link dropped; trying again by itself (attempt 1…5).
    case reconnecting(attempt: Int)
    case closed(code: Int, reason: String)
    case error(String)

    public var isConnected: Bool {
        if case .connected = self { return true }
        return false
    }
}

/// The PC's desktop as the helper reports it: Windows keeps the lock, sign-in and administrator-prompt screens (and a
/// secure screen saver) away from every app, so neither the picture nor input reaches them.
public enum ScreenDesktopState: String, Sendable {
    case normal, locked, secure, saver
}

/// The window keyboard input goes to. `blocked`: it refuses input from normal apps (it runs as administrator, or it is a
/// protected app such as an antivirus prompt), so Windows silently drops what this viewer sends it.
public struct ScreenFocusInfo: Equatable, Sendable {
    public let id: Int
    public let app: String?
    public let title: String?
    public let blocked: Bool
    public let reason: String?

    public var displayName: String { app ?? title ?? "The window in front" }
}

/// The PC's cursor (and text caret), 0…1 across the shared display. `onShared` is false when the cursor is on another display (`monitor`).
public struct ScreenCursorInfo: Equatable, Sendable {
    public let x: Double
    public let y: Double
    public let onShared: Bool
    public let monitor: Int
    public let caretX: Double?
    public let caretY: Double?
}

public struct ScreenWindowInfo: Identifiable, Hashable, Sendable {
    public let id: Int
    public let app: String?
    public let title: String
    public let blocked: Bool
    public let active: Bool
    public let minimized: Bool
    public let monitor: Int

    public var displayName: String { app ?? title }
}

public enum ScreenNoticeAction: Equatable, Sendable {
    case switchWindow
    case copyClipboard
}

/// A short message over the picture (the web page's toast): what happened, in plain words, sometimes with one action.
public struct ScreenNotice: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let text: String
    public let isError: Bool
    public let action: ScreenNoticeAction?
}

public enum ScreenQualityPreset: String, CaseIterable, Codable, Sendable {
    case auto, sharp, fast

    public var label: String {
        switch self {
        case .auto: return "Auto quality"
        case .sharp: return "Sharp"
        case .fast: return "Fast"
        }
    }
}

/// Connection quality as people say it, from the round trip of the 2-second ping (and no answer at all for 5 s).
public enum ScreenConnectionQuality: Sendable {
    case checking, excellent, good, fair, poor, notResponding

    public var bars: Int {
        switch self {
        case .excellent: return 4
        case .good, .checking: return 3
        case .fair: return 2
        case .poor: return 1
        case .notResponding: return 0
        }
    }

    public var label: String {
        switch self {
        case .checking: return "Checking"
        case .excellent: return "Excellent"
        case .good: return "Good"
        case .fair: return "Fair"
        case .poor: return "Poor"
        case .notResponding: return "Not responding"
        }
    }
}

/// A Keys-row shortcut (the same catalogue as the web page's SCREEN_CATALOG).
public struct ScreenShortcut: Identifiable, Hashable, Sendable {
    public let id: String
    public let label: String
    public let code: String
    public let mods: [String]
    public let group: String

    public var comboLabel: String {
        let names = ["ctrl": "Ctrl", "alt": "Alt", "shift": "Shift", "win": "Win"]
        var key = code
        for prefix in ["Key", "Digit"] where key.hasPrefix(prefix) { key = String(key.dropFirst(prefix.count)) }
        if key == "MetaLeft" { key = "Win" }
        return (mods.compactMap { names[$0] } + [key]).joined(separator: "+")
    }

    public static let catalog: [ScreenShortcut] = [
        .init(id: "copy", label: "Copy", code: "KeyC", mods: ["ctrl"], group: "Editing"),
        .init(id: "paste", label: "Paste", code: "KeyV", mods: ["ctrl"], group: "Editing"),
        .init(id: "cut", label: "Cut", code: "KeyX", mods: ["ctrl"], group: "Editing"),
        .init(id: "undo", label: "Undo", code: "KeyZ", mods: ["ctrl"], group: "Editing"),
        .init(id: "redo", label: "Redo", code: "KeyY", mods: ["ctrl"], group: "Editing"),
        .init(id: "selectAll", label: "Select all", code: "KeyA", mods: ["ctrl"], group: "Editing"),
        .init(id: "save", label: "Save", code: "KeyS", mods: ["ctrl"], group: "Editing"),
        .init(id: "find", label: "Find", code: "KeyF", mods: ["ctrl"], group: "Editing"),
        .init(id: "refresh", label: "Refresh", code: "F5", mods: [], group: "Editing"),
        .init(id: "newTab", label: "New tab", code: "KeyT", mods: ["ctrl"], group: "Editing"),
        .init(id: "closeTab", label: "Close tab", code: "KeyW", mods: ["ctrl"], group: "Editing"),
        .init(id: "zoomIn", label: "Zoom in", code: "Equal", mods: ["ctrl"], group: "Editing"),
        .init(id: "zoomOut", label: "Zoom out", code: "Minus", mods: ["ctrl"], group: "Editing"),
        .init(id: "switchApp", label: "Switch app", code: "Tab", mods: ["alt"], group: "Windows"),
        .init(id: "desktop", label: "Desktop", code: "KeyD", mods: ["win"], group: "Windows"),
        .init(id: "close", label: "Close", code: "F4", mods: ["alt"], group: "Windows"),
        .init(id: "taskManager", label: "Task Manager", code: "Escape", mods: ["ctrl", "shift"], group: "Windows"),
        .init(id: "start", label: "Start", code: "MetaLeft", mods: [], group: "Windows"),
        .init(id: "taskView", label: "Task view", code: "Tab", mods: ["win"], group: "Windows"),
        .init(id: "run", label: "Run", code: "KeyR", mods: ["win"], group: "Windows"),
        .init(id: "explorer", label: "Files", code: "KeyE", mods: ["win"], group: "Windows"),
        .init(id: "settings", label: "Settings", code: "KeyI", mods: ["win"], group: "Windows"),
        .init(id: "snapLeft", label: "Snap left", code: "ArrowLeft", mods: ["win"], group: "Windows"),
        .init(id: "snapRight", label: "Snap right", code: "ArrowRight", mods: ["win"], group: "Windows"),
        .init(id: "maximize", label: "Maximize", code: "ArrowUp", mods: ["win"], group: "Windows"),
        .init(id: "minimize", label: "Minimize", code: "ArrowDown", mods: ["win"], group: "Windows"),
        .init(id: "snip", label: "Screenshot", code: "KeyS", mods: ["win", "shift"], group: "Windows"),
        .init(id: "emoji", label: "Emoji", code: "Period", mods: ["win"], group: "Windows"),
        .init(id: "clipHistory", label: "Clipboard history", code: "KeyV", mods: ["win"], group: "Windows"),
        .init(id: "notifications", label: "Notifications", code: "KeyN", mods: ["win"], group: "Windows"),
        .init(id: "printScreen", label: "PrtSc", code: "PrintScreen", mods: [], group: "Keys"),
        .init(id: "insert", label: "Ins", code: "Insert", mods: [], group: "Keys"),
        .init(id: "space", label: "Space", code: "Space", mods: [], group: "Keys"),
        .init(id: "contextMenu", label: "Menu key", code: "ContextMenu", mods: [], group: "Keys"),
        .init(id: "volDown", label: "Volume −", code: "AudioVolumeDown", mods: [], group: "Keys"),
        .init(id: "volUp", label: "Volume +", code: "AudioVolumeUp", mods: [], group: "Keys"),
        .init(id: "mute", label: "Mute", code: "AudioVolumeMute", mods: [], group: "Keys"),
        .init(id: "playPause", label: "Play/Pause", code: "MediaPlayPause", mods: [], group: "Keys"),
    ]

    /// The Keys row's shortcuts until the user picks their own: the eleven the web page always had.
    public static let defaultKeyset = ["copy", "paste", "cut", "undo", "selectAll", "save", "find", "switchApp", "desktop", "close", "taskManager"]

    public static func find(_ id: String) -> ScreenShortcut? { catalog.first { $0.id == id } }
}

/// Screen settings, saved like the web page's `omp-screen` (same keys) in UserDefaults.
public struct ScreenPreferences: Codable, Equatable, Sendable {
    public var quality: ScreenQualityPreset = .auto
    public var monitor: Int = -1
    public var viewOnly = false
    public var trackpad = false
    public var keys = false
    public var keyset: [String] = ScreenShortcut.defaultKeyset
    public var follow = true
    public var loupe = true
    public var clipAuto = false
    public var hintSeen = false

    public static let defaultsKey = "omp-screen"

    public init() {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        quality = (try? c.decodeIfPresent(ScreenQualityPreset.self, forKey: .quality)) ?? .auto
        monitor = (try? c.decodeIfPresent(Int.self, forKey: .monitor)) ?? -1
        viewOnly = (try? c.decodeIfPresent(Bool.self, forKey: .viewOnly)) ?? false
        trackpad = (try? c.decodeIfPresent(Bool.self, forKey: .trackpad)) ?? false
        keys = (try? c.decodeIfPresent(Bool.self, forKey: .keys)) ?? false
        follow = (try? c.decodeIfPresent(Bool.self, forKey: .follow)) ?? true
        loupe = (try? c.decodeIfPresent(Bool.self, forKey: .loupe)) ?? true
        clipAuto = (try? c.decodeIfPresent(Bool.self, forKey: .clipAuto)) ?? false
        hintSeen = (try? c.decodeIfPresent(Bool.self, forKey: .hintSeen)) ?? false
        if let ids = try? c.decodeIfPresent([String].self, forKey: .keyset) {
            var seen = Set<String>()
            keyset = ids.filter { ScreenShortcut.find($0) != nil && seen.insert($0).inserted }
        }
    }

    public static func load() -> ScreenPreferences {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey),
              let prefs = try? JSONDecoder().decode(ScreenPreferences.self, from: data) else { return ScreenPreferences() }
        return prefs
    }

    public func save() {
        if let data = try? JSONEncoder().encode(self) { UserDefaults.standard.set(data, forKey: Self.defaultsKey) }
    }
}

/// WebSocket client for `/api/screen/ws` (`companion/screen.mjs` + `companion/screen-helper.mjs`), with the same messages,
/// states and controls as the web page's Screen view: ticket negotiation, JPEG patch compositing with frame-credit acks,
/// pointer/key/text injection with latched modifiers, the PC's reports (desktop state, the window in front, dropped input,
/// cursor and caret, clipboard, windows), a 2-second ping for the quality indicator and the helper's dead-man release, and
/// automatic reconnects.
@Observable
@MainActor
public final class ScreenSocketClient {
    public static let modifierOrder = ["ctrl", "alt", "shift", "win"]
    public static let modifierCodes = ["ctrl": "ControlLeft", "alt": "AltLeft", "shift": "ShiftLeft", "win": "MetaLeft"]
    public static let modifierLabels = ["ctrl": "Ctrl", "alt": "Alt", "shift": "Shift", "win": "Win"]

    public private(set) var state: ScreenSocketState = .disconnected
    public private(set) var monitors: [ScreenMonitorInfo] = []
    public private(set) var selectedMonitor: Int = -1
    public private(set) var frameWidth: Int = 0
    public private(set) var frameHeight: Int = 0
    public private(set) var currentFrame: CGImage?
    public private(set) var fpsEstimate: Double = 0
    public private(set) var kbps: Int = 0
    public private(set) var desktop: ScreenDesktopState = .normal
    public private(set) var focus: ScreenFocusInfo?
    public private(set) var cursor: ScreenCursorInfo?
    public private(set) var rtt: Int = 0
    public private(set) var stale = false
    public private(set) var windows: [ScreenWindowInfo]?
    public private(set) var clipboardText: String?
    public private(set) var clipboardBusy = false
    public private(set) var statusNote = ""
    public var notice: ScreenNotice?
    /// Ctrl/Alt/Shift/Win latched from the Keys row: they wrap the next key, click or typed character, then clear.
    public private(set) var latchedMods: Set<String> = []
    /// The blocked-window banner hidden for this window id until another window comes in front.
    public var hiddenBlockID = 0
    public var prefs: ScreenPreferences = .load() {
        didSet { prefs.save() }
    }
    /// The surface's width in pixels, for Auto quality.
    public var viewWidthPixels: Int = 1280
    /// False while the app is in the background: no reconnect attempts then.
    public var isAppActive = true
    /// Bumped when the PC's cursor or caret should be followed or found; the surface reads `cursor`.
    public private(set) var cursorRevision = 0
    /// Set when Find cursor switched displays and should pan once the cursor reports from the new one.
    public private(set) var findRequest = 0
    public var onHaptic: ((HapticKind) -> Void)?
    /// Sharing was turned off on the PC (4002): the view checks GET /api/screen again.
    public var onSharingOff: (() -> Void)?

    @ObservationIgnored private var client: CompanionClient?
    @ObservationIgnored private var task: URLSessionWebSocketTask?
    @ObservationIgnored private var receiveLoop: Task<Void, Never>?
    @ObservationIgnored private var pingLoop: Task<Void, Never>?
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var compositeContext: CGContext?
    @ObservationIgnored private var lastFrameTimes: [CFAbsoluteTime] = []
    @ObservationIgnored private var byteLog: [(CFAbsoluteTime, Int)] = []
    @ObservationIgnored private var retries = 0
    @ObservationIgnored private var userClosed = false
    @ObservationIgnored private var pingID = 0
    @ObservationIgnored private var pings: [Int: CFAbsoluteTime] = [:]
    @ObservationIgnored private var lastPong: CFAbsoluteTime = 0
    @ObservationIgnored private var lastDropNotice: CFAbsoluteTime = 0
    @ObservationIgnored private var pasteAfterSet = false
    @ObservationIgnored private var findPending = false

    public init() {}

    public var quality: ScreenConnectionQuality {
        if stale { return .notResponding }
        if rtt == 0 { return .checking }
        return rtt < 90 ? .excellent : rtt < 200 ? .good : rtt < 450 ? .fair : .poor
    }

    public var canControl: Bool { state.isConnected && !prefs.viewOnly }

    // MARK: - Connection

    public func connect(using client: CompanionClient) async {
        disconnect()
        self.client = client
        userClosed = false
        retries = 0
        await open()
    }

    private func open() async {
        guard let client else { return }
        if case .reconnecting = state {} else { state = .connecting }
        resetSession()
        do {
            let ticketResp = try await client.requestScreenTicket()
            guard !userClosed else { return }
            guard let wsURL = makeWebSocketURL(baseURL: client.host.baseURL, ticket: ticketResp.ticket) else {
                state = .error("Invalid WebSocket URL for host.")
                return
            }
            var request = URLRequest(url: wsURL)
            request.setValue(nil, forHTTPHeaderField: "Origin")
            let wsTask = client.session.webSocketTask(with: request)
            wsTask.maximumMessageSize = 64 * 1024 * 1024
            self.task = wsTask
            wsTask.resume()
            lastPong = CFAbsoluteTimeGetCurrent()
            sendConfig()
            send(["t": "caret", "on": prefs.follow])
            if prefs.clipAuto && !prefs.viewOnly { send(["t": "clipboard", "op": "watch", "on": true]) }
            startReceiveLoop(wsTask)
            startPingLoop()
        } catch {
            guard !userClosed else { return }
            state = .error(Self.reachability(error))
        }
    }

    private func resetSession() {
        desktop = .normal
        focus = nil
        cursor = nil
        rtt = 0
        stale = false
        windows = nil
        statusNote = ""
        pings = [:]
        latchedMods = []
    }

    public func disconnect() {
        userClosed = true
        retryTask?.cancel()
        retryTask = nil
        stopSocket(sayRelease: true)
        state = .disconnected
    }

    private func stopSocket(sayRelease: Bool) {
        receiveLoop?.cancel()
        receiveLoop = nil
        pingLoop?.cancel()
        pingLoop = nil
        if let task {
            // The companion lets go of held keys and buttons when the viewer goes; this says so first in case the close is lost.
            if sayRelease { task.send(.string("{\"t\":\"release\"}")) { _ in } }
            task.cancel(with: .normalClosure, reason: nil)
        }
        task = nil
        latchedMods = []
    }

    /// The app came back to the foreground: reconnect a link that dropped meanwhile, unless another device took over or capture failed.
    public func resumeIfDropped() {
        guard let client else { return }
        switch state {
        case .error, .closed(code: 1001, _), .closed(code: 1006, _):
            Task { await connect(using: client) }
        default:
            break
        }
    }

    private func handleClose(code: Int, reason: String, error: Error) {
        stopSocket(sayRelease: false)
        guard !userClosed else { return }
        let retryable = ![4001, 4002, 1011, 1002, 1009].contains(code)
        if code == 4002 {
            state = .closed(code: code, reason: reason.isEmpty ? "Screen sharing was turned off on this PC." : reason)
            onSharingOff?()
            return
        }
        if retryable && retries < 5 && isAppActive {
            retries += 1
            let attempt = retries
            state = .reconnecting(attempt: attempt)
            retryTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(1_500_000_000 * Double(attempt)))
                guard let self, !Task.isCancelled, !self.userClosed else { return }
                await self.open()
            }
            return
        }
        if retryable && retries >= 5 {
            state = .error("Can't reach the PC anymore. It may have gone to sleep, been shut down or lost its network.")
        } else if code != 0 {
            state = .closed(code: code, reason: reason.isEmpty ? Self.reachability(error) : reason)
        } else {
            state = .error(Self.reachability(error))
        }
    }

    private static func reachability(_ error: Error) -> String {
        if let u = error as? URLError, [.notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .timedOut, .networkConnectionLost].contains(u.code) {
            return "Can't reach the PC. It may be asleep, shut down or off the network."
        }
        return error.localizedDescription
    }

    // MARK: - Settings

    public func sendConfig() {
        let (width, q): (Int, Int)
        switch prefs.quality {
        case .sharp: (width, q) = (7680, 80)
        case .fast: (width, q) = (960, 40)
        case .auto: (width, q) = (max(640, min(1920, viewWidthPixels)), 60)
        }
        send(["t": "config", "monitor": prefs.monitor, "width": width, "quality": q])
    }

    public func setMonitor(_ index: Int) {
        prefs.monitor = index
        sendConfig()
    }

    public func setQuality(_ preset: ScreenQualityPreset) {
        prefs.quality = preset
        sendConfig()
    }

    public func setViewOnly(_ on: Bool) {
        letGo()
        prefs.viewOnly = on
    }

    public func setFollow(_ on: Bool) {
        prefs.follow = on
        send(["t": "caret", "on": on])
        post(on ? "While zoomed in, the view follows the PC's cursor and text caret." : "The zoomed view stays where you put it.")
    }

    public func setClipAuto(_ on: Bool) {
        prefs.clipAuto = on
        send(["t": "clipboard", "op": "watch", "on": on])
        post(on ? "Text the PC copies now comes here by itself." : "The PC's clipboard now comes here only when you ask.")
    }

    public func requestRefresh() {
        send(["t": "refresh"])
    }

    /// Leaving the view in any way (background, lock, another tab) lets go of everything on the PC: held keys, a drag's
    /// button, latched modifiers. The helper also does this by itself once pings stop for 5 s.
    public func letGo() {
        latchedMods = []
        guard task != nil else { return }
        send(["t": "release"])
    }

    // MARK: - Input

    public func sendMove(normalizedX: Double, normalizedY: Double) {
        send(["t": "move", "x": max(0, min(1, normalizedX)), "y": max(0, min(1, normalizedY))])
    }

    public func sendButton(_ button: Int, down: Bool, normalizedX: Double? = nil, normalizedY: Double? = nil) {
        var payload: [String: Any] = ["t": "button", "b": button, "down": down]
        if let x = normalizedX, let y = normalizedY {
            payload["x"] = max(0, min(1, x))
            payload["y"] = max(0, min(1, y))
        }
        send(payload)
    }

    public func sendWheel(dx: Int = 0, dy: Int = 0) {
        guard dx != 0 || dy != 0 else { return }
        send(["t": "wheel", "dx": max(-2400, min(2400, dx)), "dy": max(-2400, min(2400, dy))])
    }

    public func sendKey(code: String, down: Bool) {
        send(["t": "key", "code": code, "down": down])
    }

    /// Runs `body` with the latched modifiers (and `extra`) held, then lets them go and clears the latch.
    public func withMods(_ extra: [String] = [], _ body: () -> Void) {
        var mods: [String] = []
        for m in extra + Self.modifierOrder.filter({ latchedMods.contains($0) }) where !mods.contains(m) { mods.append(m) }
        let codes = mods.compactMap { Self.modifierCodes[$0] }
        for code in codes { sendKey(code: code, down: true) }
        body()
        for code in codes.reversed() { sendKey(code: code, down: false) }
        latchedMods = []
    }

    public func tapKey(code: String, extra: [String] = []) {
        withMods(extra) {
            sendKey(code: code, down: true)
            sendKey(code: code, down: false)
        }
    }

    public func shortcut(_ s: ScreenShortcut) {
        tapKey(code: s.code, extra: s.mods)
    }

    public func click(_ button: Int, x: Double, y: Double, count: Int = 1) {
        withMods {
            for _ in 0..<count {
                sendButton(button, down: true, normalizedX: x, normalizedY: y)
                sendButton(button, down: false, normalizedX: x, normalizedY: y)
            }
        }
    }

    /// Tapping a latched modifier again presses it on its own (Win opens Start).
    public func toggleMod(_ m: String) {
        if latchedMods.contains(m) {
            latchedMods.remove(m)
            if let code = Self.modifierCodes[m] {
                sendKey(code: code, down: true)
                sendKey(code: code, down: false)
            }
        } else {
            latchedMods.insert(m)
            onHaptic?(.selection)
        }
    }

    /// Soft-keyboard text: with a latched modifier a single letter or digit is a shortcut (Ctrl+C); line breaks press Enter.
    public func typed(_ text: String) {
        guard canControl, !text.isEmpty else { return }
        if !latchedMods.isEmpty, text.count == 1, let code = Self.charCode(text.lowercased()) {
            tapKey(code: code)
            return
        }
        if text == "\n" { tapKey(code: "Enter"); return }
        send(["t": "text", "text": text])
    }

    public func sendText(_ text: String) {
        guard !text.isEmpty else { return }
        send(["t": "text", "text": text])
    }

    private static func charCode(_ ch: String) -> String? {
        guard let c = ch.unicodeScalars.first, ch.unicodeScalars.count == 1 else { return nil }
        if ("a"..."z").contains(Character(c)) { return "Key" + ch.uppercased() }
        if ("0"..."9").contains(Character(c)) { return "Digit" + ch }
        if ch == " " { return "Space" }
        return nil
    }

    // MARK: - Clipboard, windows

    public func requestClipboard() {
        clipboardBusy = true
        send(["t": "clipboard", "op": "get"])
    }

    public func sendClipboard(_ text: String, paste: Bool) {
        guard !text.isEmpty else { post("Type or paste the text to send first.", error: true); return }
        guard text.utf16.count <= 16000 else { post("That's more than 16,000 characters. Send a shorter piece.", error: true); return }
        pasteAfterSet = paste
        send(["t": "clipboard", "op": "set", "text": text])
    }

    public func requestWindows() {
        windows = nil
        send(["t": "windows"])
    }

    public func windowAction(_ op: String, id: Int) {
        send(["t": "window", "op": op, "id": id])
        onHaptic?(.lightTap)
    }

    public func minimizeFocused() {
        if let id = focus?.id, id > 0 { windowAction("minimize", id: id) }
    }

    /// Find cursor: when the PC's cursor is on another display, switch to it first; true when the surface can pan now.
    public func prepareFindCursor() -> Bool {
        guard let cursor else { post("Waiting for the PC to report its cursor…"); return false }
        if !cursor.onShared && cursor.monitor >= 0 && cursor.monitor != selectedMonitor {
            findPending = true
            setMonitor(cursor.monitor)
            post("The cursor is on display \(cursor.monitor + 1); switching to it.")
            return false
        }
        if !cursor.onShared { post("The cursor isn't on any display right now."); return false }
        onHaptic?(.lightTap)
        return true
    }

    public func post(_ text: String, error: Bool = false, action: ScreenNoticeAction? = nil) {
        guard !text.isEmpty else { return }
        notice = ScreenNotice(text: text, isError: error, action: action)
    }

    // MARK: - Wire

    /// View only drops input; acks, config, refresh, pings and the reports the picture needs keep coming.
    private func send(_ object: [String: Any]) {
        guard let task else { return }
        if prefs.viewOnly, let t = object["t"] as? String, !["ack", "config", "refresh", "ping", "caret", "release"].contains(t) { return }
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { _ in }
    }

    private func startPingLoop() {
        pingLoop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.pingTick()
                try? await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
    }

    private func pingTick() {
        pingID += 1
        let now = CFAbsoluteTimeGetCurrent()
        pings[pingID] = now
        pings = pings.filter { now - $0.value < 20 }
        send(["t": "ping", "id": pingID])
        let isStale = state.isConnected && now - lastPong > 5
        if isStale != stale { stale = isStale }
        byteLog.removeAll { now - $0.0 > 2 }
        kbps = byteLog.reduce(0) { $0 + $1.1 } / 2048
    }

    private func startReceiveLoop(_ wsTask: URLSessionWebSocketTask) {
        receiveLoop = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await wsTask.receive()
                    guard let self, self.task === wsTask else { return }
                    switch message {
                    case .data(let data):
                        self.byteLog.append((CFAbsoluteTimeGetCurrent(), data.count))
                        if let patch = Self.decodeBinaryPatch(data) {
                            self.applyPatch(patch)
                            if self.isAppActive { self.send(["t": "ack"]) } else { self.unacked += 1 }
                        }
                    case .string(let text):
                        self.handleTextMessage(text)
                    @unknown default:
                        break
                    }
                } catch {
                    guard let self, self.task === wsTask, !Task.isCancelled else { return }
                    let closeCode = wsTask.closeCode.rawValue
                    let closeReason = wsTask.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                    self.handleClose(code: closeCode, reason: closeReason, error: error)
                    return
                }
            }
        }
    }

    @ObservationIgnored private var unacked = 0

    /// Frames received while the app was in the background are acked when it returns, so the PC starts sending again.
    public func flushAcks() {
        while unacked > 0 { unacked -= 1; send(["t": "ack"]) }
    }

    private func handleTextMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let m = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let t = m["t"] as? String else { return }
        func num(_ key: String) -> Double? { (m[key] as? NSNumber)?.doubleValue }
        func str(_ key: String) -> String? { (m[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        switch t {
        case "pong":
            lastPong = CFAbsoluteTimeGetCurrent()
            if let id = m["id"] as? Int, let at = pings.removeValue(forKey: id) {
                let ms = Int((lastPong - at) * 1000)
                rtt = rtt == 0 ? ms : Int(Double(rtt) * 0.6 + Double(ms) * 0.4)
            }
            if stale { stale = false }
            if !state.isConnected { state = .connected; retries = 0 }
        case "monitors":
            let list = (m["list"] as? [[String: Any]]) ?? []
            monitors = list.enumerated().map { idx, item in
                ScreenMonitorInfo(index: idx, name: "Display \(idx + 1)", primary: (item["primary"] as? Bool) ?? false,
                                  width: (item["w"] as? Int) ?? 0, height: (item["h"] as? Int) ?? 0)
            }
            if let current = m["current"] as? Int { selectedMonitor = current }
            if !state.isConnected { state = .connected; retries = 0 }
        case "status":
            statusNote = (m["text"] as? String) ?? ""
        case "desktop":
            let was = desktop
            desktop = ScreenDesktopState(rawValue: (m["state"] as? String) ?? "normal") ?? .normal
            if was != .normal && desktop == .normal {
                post("The PC is back. You can control it again.")
                onHaptic?(.success)
                requestRefresh()
            }
        case "focus":
            let was = focus?.blocked ?? false
            let id = (m["id"] as? Int) ?? 0
            focus = id == 0 ? nil : ScreenFocusInfo(id: id, app: str("app"), title: str("title"), blocked: (m["blocked"] as? Bool) ?? false, reason: str("reason"))
            if was && !(focus?.blocked ?? false) && desktop == .normal {
                post("Control is back: the window in front accepts taps and keys again.")
                onHaptic?(.success)
            }
            if focus?.id != hiddenBlockID { hiddenBlockID = 0 }
        case "dropped":
            dropped(what: str("what") ?? "", reason: str("reason") ?? "", app: str("app"), title: str("title"), id: (m["id"] as? Int) ?? 0, detail: str("detail"))
        case "cursor":
            cursor = ScreenCursorInfo(x: num("x") ?? 0.5, y: num("y") ?? 0.5, onShared: (m["on"] as? Bool) ?? false, monitor: (m["m"] as? Int) ?? -1, caretX: num("cx"), caretY: num("cy"))
            if findPending && (cursor?.onShared ?? false) { findPending = false; findRequest += 1 }
            cursorRevision += 1
        case "clipboard":
            clipboardBusy = false
            let op = str("op") ?? ""
            if op == "set" {
                if (m["ok"] as? Bool) == true {
                    if pasteAfterSet { tapKey(code: "KeyV", extra: ["ctrl"]); post("Pasted on the PC.") }
                    else { post("On the PC's clipboard. Paste it there with Ctrl+V.") }
                } else {
                    post(str("error") ?? "Couldn't put the text on the PC's clipboard.", error: true)
                }
                pasteAfterSet = false
            } else if let err = str("error") {
                if op != "auto" { post(err, error: true) }
            } else if let value = m["text"] as? String {
                clipboardText = value
                if (m["truncated"] as? Bool) == true { post("The PC's clipboard holds more than 100,000 characters; only the start came over.", error: true) }
                if op == "auto" { post("The PC copied text.", action: .copyClipboard) } else { onHaptic?(.lightTap) }
            }
        case "windows":
            windows = ((m["list"] as? [[String: Any]]) ?? []).compactMap { w in
                guard let id = w["id"] as? Int else { return nil }
                return ScreenWindowInfo(id: id, app: (w["app"] as? String).flatMap { $0.isEmpty ? nil : $0 }, title: (w["title"] as? String) ?? "",
                                        blocked: (w["blocked"] as? Bool) ?? false, active: (w["active"] as? Bool) ?? false,
                                        minimized: (w["min"] as? Bool) ?? false, monitor: (w["monitor"] as? Int) ?? -1)
            }
        case "window":
            post(str("text") ?? "", error: !((m["ok"] as? Bool) ?? false))
            if windows != nil { requestWindows() }
        default:
            break
        }
    }

    /// A press the PC dropped: said at once, in words, with a buzz; one notice per couple of seconds while taps keep coming.
    private func dropped(what: String, reason: String, app: String?, title: String?, id: Int, detail: String?) {
        if (reason == "elevated" || reason == "protected") && !(focus?.blocked ?? false) && id > 0 {
            focus = ScreenFocusInfo(id: id, app: app, title: title, blocked: true, reason: reason)
            hiddenBlockID = 0
        }
        let now = CFAbsoluteTimeGetCurrent()
        guard now - lastDropNotice >= 2.5 else { return }
        lastDropNotice = now
        onHaptic?(.warning)
        let words = ["key": "key press", "typing": "typing", "click": "tap", "right-click": "right-click", "middle-click": "middle click", "scroll": "scroll"]
        let w = words[what] ?? "input"
        let who = app ?? title ?? "The window in front"
        let text: String
        switch reason {
        case "locked": text = "Your \(w) didn't reach the PC: it's locked. Unlock it at the PC."
        case "secure": text = "Your \(w) didn't reach the PC: Windows is showing a protected screen (an administrator prompt or sign-in). Answer it at the PC."
        case "refused": text = "Windows refused your \(w)\(detail.map { " (\($0.hasSuffix(".") ? String($0.dropLast()) : $0))" } ?? ""). Try again in a moment."
        default: text = "Your \(w) didn't reach \(who): it doesn't accept remote control."
        }
        post(text, error: true, action: reason == "elevated" || reason == "protected" ? .switchWindow : nil)
    }

    private func applyPatch(_ patch: ScreenDirtyPatch) {
        guard patch.frameWidth > 0, patch.frameHeight > 0 else { return }
        if frameWidth != patch.frameWidth || frameHeight != patch.frameHeight || compositeContext == nil {
            frameWidth = patch.frameWidth
            frameHeight = patch.frameHeight
            let colorSpace = CGColorSpaceCreateDeviceRGB()
            compositeContext = CGContext(
                data: nil,
                width: patch.frameWidth,
                height: patch.frameHeight,
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )
        }
        guard let ctx = compositeContext,
              let source = CGImageSourceCreateWithData(patch.jpegData as CFData, nil),
              let tile = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
            return
        }
        // CoreGraphics origin is bottom-left while screen coordinates are top-left.
        let cgY = CGFloat(patch.frameHeight - patch.y - patch.height)
        let rect = CGRect(x: CGFloat(patch.x), y: cgY, width: CGFloat(patch.width), height: CGFloat(patch.height))
        ctx.draw(tile, in: rect)
        currentFrame = ctx.makeImage()
        if !state.isConnected { state = .connected; retries = 0 }

        let now = CFAbsoluteTimeGetCurrent()
        lastFrameTimes.append(now)
        lastFrameTimes.removeAll { now - $0 > 2.0 }
        if lastFrameTimes.count >= 2, let first = lastFrameTimes.first, now > first {
            fpsEstimate = Double(lastFrameTimes.count - 1) / (now - first)
        }
    }

    public static func decodeBinaryPatch(_ data: Data) -> ScreenDirtyPatch? {
        guard data.count > 13, data[data.startIndex] == 1 else { return nil }
        func readU16LE(_ offset: Int) -> Int {
            let idx = data.startIndex + offset
            return Int(data[idx]) | (Int(data[idx + 1]) << 8)
        }
        let x = readU16LE(1)
        let y = readU16LE(3)
        let w = readU16LE(5)
        let h = readU16LE(7)
        let fw = readU16LE(9)
        let fh = readU16LE(11)
        let jpeg = data.subdata(in: (data.startIndex + 13)..<data.endIndex)
        return ScreenDirtyPatch(x: x, y: y, width: w, height: h, frameWidth: fw, frameHeight: fh, jpegData: jpeg)
    }

    private func makeWebSocketURL(baseURL: String, ticket: String) -> URL? {
        let normalized = HostProfile.normalizeBaseURL(baseURL)
        guard var comps = URLComponents(string: normalized) else { return nil }
        comps.scheme = comps.scheme?.lowercased() == "https" ? "wss" : "ws"
        let basePath = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        comps.path = basePath.isEmpty ? "/api/screen/ws" : "/\(basePath)/api/screen/ws"
        comps.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
        return comps.url
    }
}
