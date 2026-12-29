import SwiftUI
import UIKit

enum ScreenSheet: String, Identifiable {
    case help, clipboard, windows, keys
    var id: String { rawValue }
}

/// Gestures, word for word the web page's (SCREEN_GESTURES in local-dist/tools/screen.js), so both teach the same thing.
enum ScreenGestures {
    static let direct: [(String, String)] = [
        ("Tap", "Click where you tap. Tap twice to double-click."),
        ("Touch and hold", "Right-click (the ring fills, then it clicks)."),
        ("Drag one finger", "Drag and select (or scroll, with One finger scrolls on)."),
        ("Two-finger tap", "Right-click."),
        ("Two-finger drag", "Scroll. While zoomed in, it moves the picture."),
        ("Pinch", "Zoom in and out."),
        ("Three-finger tap", "Show or hide the keyboard."),
    ]
    static let trackpad: [(String, String)] = [
        ("Drag one finger", "Move the pointer, faster the faster you move."),
        ("Tap", "Click where the pointer is. Tap twice to double-click."),
        ("Tap, then touch and drag", "Drag and select."),
        ("Touch and hold", "Right-click."),
        ("Two-finger tap", "Right-click."),
        ("Two-finger drag", "Scroll."),
        ("Pinch", "Zoom in and out."),
        ("Three-finger tap", "Show or hide the keyboard."),
    ]
    static let why = [
        "elevated": "It runs as administrator, and Windows doesn't let normal apps (like this remote control) send it taps or keys.",
        "protected": "It's a protected app, such as security software, and Windows doesn't let other apps send it taps or keys.",
    ]
}

/// The live remote control, full screen: picture, toolbar, Keys rows, and what the PC reports (blocked windows, Windows'
/// protected screens, a silent PC, dropped input) said right away in plain words.
struct ScreenRemoteView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Bindable var store: AppStore
    @Bindable var socket: ScreenSocketClient
    let onReconnect: () -> Void
    let onClose: () -> Void

    @State private var keyboardShown = false
    @State private var scrollMode = false
    @State private var fnRow = false
    @State private var sheet: ScreenSheet?
    @State private var findTick = 0
    @State private var fitTick = 0

    var body: some View {
        VStack(spacing: 0) {
            topBar
            ZStack {
                Color.black
                ScreenSurface(
                    socket: socket,
                    image: socket.currentFrame,
                    trackpad: socket.prefs.trackpad,
                    scrollMode: scrollMode,
                    loupe: socket.prefs.loupe,
                    follow: socket.prefs.follow,
                    canControl: socket.canControl,
                    keyboardShown: keyboardShown,
                    active: sheet == nil,
                    reduceMotion: reduceMotion,
                    accent: UIColor(palette.accent),
                    cursorRevision: socket.cursorRevision,
                    findTick: findTick,
                    findRequest: socket.findRequest,
                    fitTick: fitTick,
                    onToggleKeyboard: { keyboardShown.toggle() },
                    onHaptic: { store.notificationManager.triggerHaptic($0) }
                )
                if socket.currentFrame == nil || !socket.state.isConnected {
                    stateCard
                }
                VStack(spacing: 8) {
                    blockBanner
                    Spacer(minLength: 0)
                    noticeView
                }
                .padding(8)
            }
            .clipped()
            if socket.canControl && socket.prefs.keys {
                keysRows
            }
        }
        .background(palette.background.ignoresSafeArea())
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: socket.notice)
        .sheet(item: $sheet) { which in
            Group {
                switch which {
                case .help:
                    ScreenHelpSheet(socket: socket) { sheet = nil }
                case .clipboard:
                    ScreenClipboardSheet(socket: socket)
                case .windows:
                    ScreenWindowsSheet(socket: socket)
                case .keys:
                    ScreenKeysSheet(socket: socket)
                }
            }
            .environment(\.ompPalette, palette)
            .presentationDetents([.medium, .large])
        }
        .onAppear {
            // Keep the phone awake while the PC is live; let go of nothing here: the picture needs no input.
            UIApplication.shared.isIdleTimerDisabled = true
            socket.onHaptic = { store.notificationManager.triggerHaptic($0) }
            if !socket.prefs.hintSeen { sheet = .help }
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                socket.isAppActive = true
                UIApplication.shared.isIdleTimerDisabled = true
                socket.flushAcks()
                socket.resumeIfDropped()
            } else {
                // Backgrounded or locked: nothing stays held on the PC.
                socket.isAppActive = false
                socket.letGo()
            }
        }
        .onChange(of: socket.canControl) { _, can in
            if !can { keyboardShown = false }
        }
    }

    // MARK: - Toolbar

    private var topBar: some View {
        HStack(spacing: 2) {
            Button(action: onClose) {
                Text("Done")
                    .font(.body.weight(.semibold))
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityHint("Disconnects and lets go of everything held on the PC.")
            qualityIndicator
            Spacer(minLength: 0)
            barButton("scope", label: "Find the PC's cursor") { findTick += 1 }
            if socket.canControl {
                barButton(keyboardShown ? "keyboard.chevron.compact.down" : "keyboard",
                          label: keyboardShown ? "Hide keyboard" : "Show keyboard", on: keyboardShown) { keyboardShown.toggle() }
                barButton("command", label: socket.prefs.keys ? "Hide the Keys row" : "Show the Keys row", on: socket.prefs.keys) {
                    socket.prefs.keys.toggle()
                }
            }
            moreMenu
        }
        .padding(.horizontal, 6)
        .background(palette.raised)
        .overlay(alignment: .bottom) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    private func barButton(_ systemImage: String, label: String, on: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.medium))
                .frame(width: 44, height: 44)
                .background(on ? palette.accentSoft : .clear, in: RoundedRectangle(cornerRadius: 8))
        }
        .foregroundStyle(on ? palette.accent : palette.foreground)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var qualityColor: Color {
        let bars = socket.quality.bars
        return bars >= 3 ? palette.green : bars == 2 ? palette.amber : palette.red
    }

    private var qualityIndicator: some View {
        let q = socket.quality
        return HStack(spacing: 6) {
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(0..<4, id: \.self) { i in
                    RoundedRectangle(cornerRadius: 1)
                        .fill(i < q.bars ? qualityColor : palette.muted.opacity(0.35))
                        .frame(width: 3, height: CGFloat(4 + i * 3))
                }
            }
            if horizontalSizeClass == .regular || q == .notResponding {
                Text(q.label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(q == .notResponding ? palette.red : palette.muted)
            }
            if horizontalSizeClass == .regular, socket.fpsEstimate > 0 {
                Text("\(Int(socket.fpsEstimate.rounded())) fps · \(socket.kbps) KB/s")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(palette.muted)
            }
        }
        .frame(minHeight: 44)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Connection: \(q.label)")
        .accessibilityValue(socket.rtt > 0 ? "\(socket.rtt) milliseconds round trip, \(Int(socket.fpsEstimate.rounded())) frames per second" : "")
    }

    private var moreMenu: some View {
        Menu {
            if socket.monitors.count > 1 {
                Picker("Display", selection: Binding(get: { socket.selectedMonitor }, set: { socket.setMonitor($0) })) {
                    ForEach(socket.monitors) { m in
                        Text("\(m.name)\(m.primary ? " (main)" : "") · \(m.width)×\(m.height)").tag(m.index)
                    }
                }
                .pickerStyle(.menu)
            }
            Picker("Quality", selection: Binding(get: { socket.prefs.quality }, set: { socket.setQuality($0) })) {
                ForEach(ScreenQualityPreset.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.menu)
            Section("Touch") {
                Picker("Touch mode", selection: $socket.prefs.trackpad) {
                    Text("Direct touch").tag(false)
                    Text("Trackpad").tag(true)
                }
                .pickerStyle(.menu)
                Toggle("One finger scrolls", isOn: $scrollMode)
                Toggle("Magnifier", isOn: $socket.prefs.loupe)
                Toggle("Follow cursor and caret", isOn: Binding(get: { socket.prefs.follow }, set: { socket.setFollow($0) }))
                Button { fitTick += 1 } label: { Label("Show the whole screen", systemImage: "arrow.down.right.and.arrow.up.left") }
            }
            Toggle("View only", isOn: Binding(get: { socket.prefs.viewOnly }, set: { socket.setViewOnly($0) }))
            Section {
                if socket.canControl {
                    Button { sheet = .clipboard } label: { Label("Clipboard", systemImage: "doc.on.clipboard") }
                    Button { sheet = .windows } label: { Label("Windows on the PC", systemImage: "macwindow.on.rectangle") }
                    Button { sheet = .keys } label: { Label("Edit the Keys row", systemImage: "keyboard.badge.ellipsis") }
                }
                Button { sheet = .help } label: { Label("Gestures", systemImage: "hand.tap") }
                Button { socket.requestRefresh() } label: { Label("Refresh the picture", systemImage: "arrow.clockwise") }
            }
            Button(role: .destructive, action: onClose) { Label("Disconnect", systemImage: "xmark.circle") }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.body.weight(.medium))
                .frame(width: 44, height: 44)
        }
        .foregroundStyle(palette.foreground)
        .accessibilityLabel("More")
    }

    // MARK: - States over the picture

    private var stateCard: some View {
        VStack(spacing: 10) {
            switch socket.state {
            case .connecting, .disconnected:
                ProgressView()
                Text("Connecting to the PC…")
            case .reconnecting(let attempt):
                ProgressView()
                Text("Connection lost. Reconnecting (try \(attempt) of 5)…")
                Text("Nothing is held down on the PC meanwhile.")
                    .font(.footnote)
                    .foregroundStyle(palette.muted)
                cardButton("Reconnect now", prominent: false, action: onReconnect)
            case .error(let message):
                Image(systemName: "wifi.exclamationmark")
                    .font(.title2)
                    .foregroundStyle(palette.amber)
                    .accessibilityHidden(true)
                Text(message)
                cardButton("Reconnect", prominent: true, action: onReconnect)
            case .closed(let code, let reason):
                Image(systemName: code == 4001 ? "person.2.fill" : "display.trianglebadge.exclamationmark")
                    .font(.title2)
                    .foregroundStyle(palette.amber)
                    .accessibilityHidden(true)
                Text(reason)
                if code == 4002 {
                    cardButton("Close", prominent: true, action: onClose)
                } else {
                    cardButton(code == 4001 ? "Take back control" : "Reconnect", prominent: true, action: onReconnect)
                }
            case .connected:
                ProgressView()
                Text("Waiting for the first picture…")
            }
        }
        .font(.callout)
        .foregroundStyle(palette.foreground)
        .multilineTextAlignment(.center)
        .padding(16)
        .frame(maxWidth: 340)
        .background(palette.raised.opacity(0.97), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(palette.border, lineWidth: 1))
        .padding(16)
        .accessibilityElement(children: .contain)
    }

    private func cardButton(_ title: String, prominent: Bool, action: @escaping () -> Void) -> some View {
        Group {
            if prominent {
                Button(action: action) { Text(title).frame(minHeight: 44).padding(.horizontal, 6) }
                    .buttonStyle(.borderedProminent)
                    .tint(palette.accent)
            } else {
                Button(action: action) { Text(title).frame(minHeight: 44).padding(.horizontal, 6) }
                    .buttonStyle(.bordered)
            }
        }
    }

    private struct BlockInfo {
        let title: String
        let message: String
        let warn: Bool
        let windowActions: Bool
        let reconnect: Bool
    }

    private var blockInfo: BlockInfo? {
        guard socket.state.isConnected else { return nil }
        switch socket.desktop {
        case .locked:
            return BlockInfo(title: "This PC is locked", message: "Windows keeps the lock screen away from remote apps, so the picture and your input pause here. Unlock it at the PC; control comes back by itself.", warn: true, windowActions: false, reconnect: false)
        case .secure:
            return BlockInfo(title: "Windows is showing a protected screen", message: "An administrator prompt (User Account Control), Ctrl+Alt+Del or the sign-in screen is open. Windows doesn't let remote apps see or answer it. Answer it at the PC; control comes back by itself.", warn: true, windowActions: false, reconnect: false)
        case .saver:
            return BlockInfo(title: "The screen saver is on", message: "It asks for sign-in when it ends, and Windows keeps it away from remote apps. Move the mouse or press a key at the PC.", warn: true, windowActions: false, reconnect: false)
        case .normal:
            break
        }
        if socket.stale {
            return BlockInfo(title: "The PC isn't answering", message: "It may have gone to sleep or lost its network. Waiting for it… Nothing you tap now reaches it.", warn: true, windowActions: false, reconnect: true)
        }
        if !socket.prefs.viewOnly, let f = socket.focus, f.blocked, socket.hiddenBlockID != f.id {
            var message = ScreenGestures.why[f.reason ?? ""] ?? ScreenGestures.why["elevated"]!
            if let title = f.title, let app = f.app, title != app { message = "“\(title)”. " + message }
            message += " Keys and taps on it are dropped; you'll be told each time. Answer it at the PC, or move it out of the way: clicks on other windows still work."
            return BlockInfo(title: "\(f.displayName) doesn't accept remote control", message: message, warn: false, windowActions: true, reconnect: false)
        }
        return nil
    }

    @ViewBuilder
    private var blockBanner: some View {
        if let b = blockInfo {
            VStack(alignment: .leading, spacing: 6) {
                Label {
                    Text(b.title).font(.subheadline.weight(.semibold))
                } icon: {
                    Image(systemName: b.warn ? "lock.fill" : "hand.raised.fill")
                        .foregroundStyle(b.warn ? palette.amber : palette.red)
                }
                .accessibilityAddTraits(.isHeader)
                Text(b.message)
                    .font(.footnote)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if b.windowActions {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 6) { blockButtons }
                        VStack(alignment: .leading, spacing: 6) { blockButtons }
                    }
                } else if b.reconnect {
                    cardButton("Reconnect", prominent: false, action: onReconnect)
                }
            }
            .padding(12)
            .frame(maxWidth: 560, alignment: .leading)
            .background(palette.raised.opacity(0.97), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(b.warn ? palette.amber : palette.red, lineWidth: 1))
            .accessibilityElement(children: .contain)
            .onAppear { UIAccessibility.post(notification: .announcement, argument: b.title) }
        }
    }

    @ViewBuilder
    private var blockButtons: some View {
        cardButton("Switch window", prominent: false) { sheet = .windows }
        cardButton("Minimize it", prominent: false) { socket.minimizeFocused() }
        Button { socket.hiddenBlockID = socket.focus?.id ?? 0 } label: { Text("Hide").frame(minWidth: 44, minHeight: 44) }
            .accessibilityLabel("Hide this notice")
    }

    @ViewBuilder
    private var noticeView: some View {
        if let n = socket.notice {
            HStack(spacing: 6) {
                Image(systemName: n.isError ? "exclamationmark.triangle.fill" : "info.circle.fill")
                    .foregroundStyle(n.isError ? palette.amber : palette.accent)
                    .accessibilityHidden(true)
                Text(n.text)
                    .font(.footnote)
                    .foregroundStyle(palette.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let action = n.action {
                    Button {
                        switch action {
                        case .switchWindow: sheet = .windows
                        case .copyClipboard:
                            UIPasteboard.general.string = socket.clipboardText ?? ""
                            store.notificationManager.triggerHaptic(.success)
                        }
                        socket.notice = nil
                    } label: {
                        Text(action == .switchWindow ? "Switch window" : "Copy here")
                            .font(.footnote.weight(.semibold))
                            .frame(minHeight: 44)
                    }
                }
                Button { socket.notice = nil } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44)
                }
                .foregroundStyle(palette.muted)
                .accessibilityLabel("Dismiss")
            }
            .padding(.leading, 12)
            .frame(maxWidth: 560)
            .background(palette.raised.opacity(0.97), in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(n.isError ? palette.amber : palette.border, lineWidth: 1))
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .onAppear { UIAccessibility.post(notification: .announcement, argument: n.text) }
            .task(id: n.id) {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                if socket.notice?.id == n.id { socket.notice = nil }
            }
        }
    }

    // MARK: - Keys rows

    private var keysRows: some View {
        VStack(spacing: 4) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    ForEach(ScreenSocketClient.modifierOrder, id: \.self) { m in
                        let label = ScreenSocketClient.modifierLabels[m] ?? m
                        let on = socket.latchedMods.contains(m)
                        chip(label, on: on, a11y: label, hint: on ? "Latched for the next key or click. Tap again to press it on its own." : "Holds it for the next key or click.") {
                            socket.toggleMod(m)
                            if !on { return }
                            store.notificationManager.triggerHaptic(.lightTap)
                        }
                    }
                    Rectangle().fill(palette.border).frame(width: 1, height: 28).accessibilityHidden(true)
                    key("Esc", "Escape", a11y: "Escape")
                    key("Tab", "Tab")
                    key("←", "ArrowLeft", a11y: "Left arrow")
                    key("↑", "ArrowUp", a11y: "Up arrow")
                    key("↓", "ArrowDown", a11y: "Down arrow")
                    key("→", "ArrowRight", a11y: "Right arrow")
                    key("⏎", "Enter", a11y: "Enter")
                    key("⌫", "Backspace", a11y: "Backspace")
                    key("Del", "Delete", a11y: "Delete")
                    key("Home", "Home")
                    key("End", "End")
                    key("PgUp", "PageUp", a11y: "Page up")
                    key("PgDn", "PageDown", a11y: "Page down")
                }
                .padding(.horizontal, 6)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    chip("Fn", on: fnRow, a11y: fnRow ? "Hide F1 to F12" : "Show F1 to F12") { fnRow.toggle() }
                    if fnRow {
                        ForEach(1...12, id: \.self) { i in key("F\(i)", "F\(i)") }
                    } else {
                        chip("✎", on: false, a11y: "Edit the Keys row") { sheet = .keys }
                        ForEach(socket.prefs.keyset, id: \.self) { id in
                            if let s = ScreenShortcut.find(id) {
                                chip(s.label, on: false, a11y: s.label, hint: s.comboLabel) {
                                    socket.shortcut(s)
                                    store.notificationManager.triggerHaptic(.lightTap)
                                }
                            }
                        }
                        if socket.prefs.keyset.isEmpty {
                            Text("Add shortcuts with ✎")
                                .font(.footnote)
                                .foregroundStyle(palette.muted)
                                .frame(minHeight: 44)
                        }
                    }
                }
                .padding(.horizontal, 6)
            }
        }
        .padding(.vertical, 4)
        .background(palette.raised)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    private func key(_ label: String, _ code: String, a11y: String? = nil) -> some View {
        chip(label, on: false, a11y: a11y ?? label) {
            socket.tapKey(code: code)
            store.notificationManager.triggerHaptic(.lightTap)
        }
    }

    private func chip(_ title: String, on: Bool, a11y: String, hint: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.callout.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(minWidth: 44, minHeight: 44)
                .background(on ? palette.accentSoft : palette.codeBackground, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(on ? palette.accent : palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .foregroundStyle(on ? palette.accent : palette.foreground)
        .accessibilityLabel(a11y)
        .accessibilityHint(hint ?? "")
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

// MARK: - Sheets

struct ScreenHelpSheet: View {
    @Bindable var socket: ScreenSocketClient
    let done: () -> Void

    var body: some View {
        NavigationStack {
            List {
                Section(socket.prefs.trackpad ? "Trackpad" : "Direct touch") {
                    ForEach(socket.prefs.trackpad ? ScreenGestures.trackpad : ScreenGestures.direct, id: \.0) { g in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(g.0).font(.subheadline.weight(.semibold))
                            Text(g.1).font(.footnote).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                Section {
                    Text(socket.prefs.trackpad
                         ? "Trackpad moves a pointer for small targets. Switch to Direct touch to tap right where you want to click."
                         : "For small targets, use the magnifier that appears above your finger, zoom in, or switch to Trackpad.")
                    Text("The scope button finds the PC's cursor. With an iPad keyboard, trackpad or mouse, keys go straight to the PC, the pointer moves it, clicks and right-clicks work, and two-finger scrolling scrolls.")
                    Text("Holding a key or button never outlasts this screen: leave it, lock the phone or lose the network, and the PC lets go.")
                }
                .font(.footnote)
                Section {
                    Button(socket.prefs.trackpad ? "Use Direct touch" : "Use Trackpad") { socket.prefs.trackpad.toggle() }
                        .frame(minHeight: 44)
                }
            }
            .navigationTitle("Gestures")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Got it") {
                        socket.prefs.hintSeen = true
                        done()
                    }
                }
            }
        }
    }
}

struct ScreenClipboardSheet: View {
    @Bindable var socket: ScreenSocketClient
    @Environment(\.dismiss) private var dismiss
    @State private var outText = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextEditor(text: $outText)
                        .font(.callout.monospaced())
                        .frame(minHeight: 88)
                        .accessibilityLabel("Text for the PC")
                    Text("\(outText.utf16.count) of 16,000 characters")
                        .font(.caption)
                        .foregroundStyle(outText.utf16.count > 16000 ? Color.red : Color.secondary)
                    Button("Paste from this phone") {
                        if let text = UIPasteboard.general.string, !text.isEmpty { outText = text } else { socket.post("This phone's clipboard has no text.", error: true) }
                    }
                    .frame(minHeight: 44)
                    Button("Send to the PC's clipboard") { socket.sendClipboard(outText, paste: false) }
                        .frame(minHeight: 44)
                    Button("Send and paste") {
                        socket.sendClipboard(outText, paste: true)
                        if !outText.isEmpty && outText.utf16.count <= 16000 { dismiss() }
                    }
                    .frame(minHeight: 44)
                } header: {
                    Text("Text for the PC")
                }
                Section {
                    if socket.clipboardBusy {
                        HStack(spacing: 8) { ProgressView(); Text("Getting it…") }
                    } else if let text = socket.clipboardText {
                        ScrollView {
                            Text(text.isEmpty ? "(The PC's clipboard has no text.)" : text)
                                .font(.callout.monospaced())
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 160)
                        if !text.isEmpty {
                            Button("Copy to this phone") {
                                UIPasteboard.general.string = text
                                socket.post("Copied to this phone.")
                            }
                            .frame(minHeight: 44)
                        }
                    } else {
                        Text("Nothing fetched yet.").foregroundStyle(.secondary)
                    }
                    Button("Get the PC's clipboard") { socket.requestClipboard() }
                        .frame(minHeight: 44)
                } header: {
                    Text("The PC's clipboard")
                }
                Section {
                    Toggle("Bring text the PC copies here automatically", isOn: Binding(get: { socket.prefs.clipAuto }, set: { socket.setClipAuto($0) }))
                        .frame(minHeight: 44)
                } footer: {
                    Text("Off, text only moves when you tap. The PC shows a notice when its clipboard is read.")
                }
            }
            .navigationTitle("Clipboard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}

struct ScreenWindowsSheet: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var socket: ScreenSocketClient
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let list = socket.windows {
                    if list.isEmpty {
                        ContentUnavailableView("No windows", systemImage: "macwindow", description: Text("No windows are open on the PC."))
                    } else {
                        List {
                            Section {
                                ForEach(list) { w in row(w) }
                            } footer: {
                                Text("Windows marked “No remote control” run as administrator or are protected (like antivirus prompts): answer them at the PC, or switch to another window.")
                            }
                        }
                    }
                } else {
                    ProgressView("Listing the PC's windows…")
                }
            }
            .navigationTitle("Windows on the PC")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { socket.requestWindows() } label: { Image(systemName: "arrow.clockwise") }
                        .accessibilityLabel("Refresh the list")
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { socket.requestWindows() }
        }
    }

    private func row(_ w: ScreenWindowInfo) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(w.displayName).font(.subheadline.weight(.semibold)).lineLimit(1)
            if w.app != nil, !w.title.isEmpty {
                Text(w.title).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            HStack(spacing: 4) {
                if w.active { tag("In front", palette.accent) }
                if w.minimized { tag("Minimized", palette.muted) }
                if w.blocked { tag("No remote control", palette.red) }
                if w.monitor >= 0 && socket.monitors.count > 1 { tag("Display \(w.monitor + 1)", palette.muted) }
            }
            HStack(spacing: 6) {
                if !w.active {
                    Button { socket.windowAction("focus", id: w.id); dismiss() } label: { Text("Switch").frame(minHeight: 30) }
                        .accessibilityLabel("Switch to \(w.displayName)")
                }
                if !w.minimized {
                    Button { socket.windowAction("minimize", id: w.id) } label: { Text("Minimize").frame(minHeight: 30) }
                        .accessibilityLabel("Minimize \(w.displayName)")
                }
                Button(role: .destructive) { socket.windowAction("close", id: w.id) } label: { Text("Close").frame(minHeight: 30) }
                    .accessibilityLabel("Close \(w.displayName)")
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
        }
        .padding(.vertical, 4)
    }

    private func tag(_ text: String, _ color: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .foregroundStyle(color)
            .background(color.opacity(0.14), in: Capsule())
    }
}

struct ScreenKeysSheet: View {
    @Bindable var socket: ScreenSocketClient
    @Environment(\.dismiss) private var dismiss
    private let groups = ["Editing", "Windows", "Keys"]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if socket.prefs.keyset.isEmpty {
                        Text("No shortcuts yet. Add some below.").foregroundStyle(.secondary)
                    }
                    ForEach(socket.prefs.keyset, id: \.self) { id in
                        if let s = ScreenShortcut.find(id) {
                            HStack {
                                Text(s.label)
                                Spacer()
                                Text(s.comboLabel).font(.footnote.monospaced()).foregroundStyle(.secondary)
                            }
                            .frame(minHeight: 44)
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .onMove { socket.prefs.keyset.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { socket.prefs.keyset.remove(atOffsets: $0) }
                } header: {
                    Text("Keys row, in order")
                } footer: {
                    Text("Drag to reorder, tap − to remove. Saved on this device.")
                }
                ForEach(groups, id: \.self) { group in
                    let items = ScreenShortcut.catalog.filter { $0.group == group && !socket.prefs.keyset.contains($0.id) }
                    if !items.isEmpty {
                        Section("Add: \(group)") {
                            ForEach(items) { s in
                                Button { socket.prefs.keyset.append(s.id) } label: {
                                    HStack {
                                        Label(s.label, systemImage: "plus.circle.fill")
                                        Spacer()
                                        Text(s.comboLabel).font(.footnote.monospaced()).foregroundStyle(.secondary)
                                    }
                                    .frame(minHeight: 44)
                                }
                                .accessibilityLabel("Add \(s.label), \(s.comboLabel)")
                            }
                        }
                    }
                }
                Section {
                    Button("Reset to the default shortcuts") { socket.prefs.keyset = ScreenShortcut.defaultKeyset }
                        .frame(minHeight: 44)
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Keys row")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
