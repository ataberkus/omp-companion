import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct TerminalScreenView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var socket = ScreenSocketClient()
    @State private var screenInfo: ScreenInfoResponse?
    @State private var isLoadingInfo = false
    @State private var infoError: String?

    @State private var zoomScale: CGFloat = 1.0
    @State private var baseZoomScale: CGFloat = 1.0
    @State private var remoteText: String = ""
    @State private var rightClickMode = false

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var customRequests: [UIRequest] {
        (session.uiRequests ?? []).filter { $0.method == "custom" }
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: OMPSpace.md) {
                // 1. Live `companion/custom-ui.mjs` Terminal Panels (if active on this session)
                ForEach(customRequests) { req in
                    VStack(alignment: .leading, spacing: OMPSpace.sm) {
                        HStack(spacing: OMPSpace.sm) {
                            Label {
                                Text(req.title ?? String(localized: "Interactive terminal panel", bundle: .main))
                                    .lineLimit(2)
                            } icon: {
                                Image(systemName: "terminal.fill")
                                    .foregroundStyle(palette.amber)
                            }
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .frame(maxWidth: .infinity, alignment: .leading)

                            Button {
                                Task {
                                    if let client = store.activeClient,
                                       let updated = try? await client.cancelCustomPanel(sessionId: session.id, requestId: req.id) {
                                        store.integrateSession(updated)
                                    }
                                }
                            } label: {
                                Text("Close panel")
                            }
                            .buttonStyle(InspectorChipStyle(kind: .danger))
                            .fixedSize()
                            .disabled(!store.canPerformMutatingActions)
                        }

                        CustomTerminalPanelView(
                            store: store,
                            sessionId: session.id,
                            request: req,
                            compactEmbedded: false
                        )
                    }
                    .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
                }

                // 2. Host Remote Screen Streaming (`companion/screen.mjs` WebSocket)
                VStack(alignment: .leading, spacing: OMPSpace.sm) {
                    HStack(spacing: OMPSpace.sm) {
                        Label("Host screen", systemImage: "display")
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                            .accessibilityAddTraits(.isHeader)

                        Spacer(minLength: OMPSpace.sm)

                        if socket.state.isConnected && socket.fpsEstimate > 0 {
                            OMPTag(String(format: "%.0f fps", socket.fpsEstimate), tint: palette.green, monospaced: true)
                                .fixedSize()
                        }
                    }

                    if let infoError {
                        HStack(spacing: OMPSpace.sm) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(palette.red)
                                .accessibilityHidden(true)
                            Text(infoError)
                                .foregroundStyle(palette.foreground)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Button {
                                Task { await loadScreenInfo() }
                            } label: {
                                Text("Retry")
                            }
                            .buttonStyle(InspectorChipStyle(kind: .neutral))
                            .fixedSize()
                        }
                        .font(OMPFont.meta)
                        .padding(.horizontal, OMPSpace.sm)
                        .background(palette.redSoft, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    }

                    if isLoadingInfo && screenInfo == nil && infoError == nil {
                        HStack(spacing: OMPSpace.sm) {
                            ProgressView()
                                .controlSize(.small)
                            Text("Checking screen sharing…")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                        }
                        .frame(minHeight: 44)
                        .accessibilityElement(children: .combine)
                    }

                    if let info = screenInfo, !info.supported || !info.enabled {
                        OMPEmptyStateView(
                            systemImage: "display.trianglebadge.exclamationmark",
                            title: info.supported ? String(localized: "Screen sharing is off", bundle: .main) : String(localized: "Screen sharing unavailable", bundle: .main),
                            message: info.supported
                                ? String(localized: "Enable \"Allow screen sharing and control\" from the OMP Control Room tray menu on the host, or start the companion with OMP_WEB_SCREEN=1.", bundle: .main)
                                : String(localized: "Host remote desktop streaming requires a Windows companion host with screen sharing support.", bundle: .main)
                        )
                        openTerminalButton
                    } else {
                        screenControlsBar
                        screenCanvasSection
                        if socket.state.isConnected {
                            remoteAccessoryKeyboardBar
                        }
                    }
                }
                .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
            }
            .padding(OMPSpace.md)
        }
        .background(palette.background)
        .task(id: session.id) {
            await loadScreenInfo()
        }
        .onDisappear {
            socket.disconnect()
        }
    }

    // MARK: - Screen Controls & Canvas

    private var openTerminalButton: some View {
        Button {
            Task { await store.openTerminalOnHost(path: session.cwd) }
        } label: {
            Label("Open terminal", systemImage: "terminal")
        }
        .buttonStyle(InspectorChipStyle(kind: .neutral))
        .fixedSize()
        .disabled(!store.canPerformMutatingActions)
    }

    private var screenControlsBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: OMPSpace.sm) {
                if socket.state.isConnected {
                    Button {
                        socket.disconnect()
                    } label: {
                        Label("Disconnect", systemImage: "xmark.circle.fill")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .danger))
                } else {
                    Button {
                        Task { await connectScreen() }
                    } label: {
                        Label(socket.state == .connecting ? "Connecting…" : "Connect", systemImage: "play.fill")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .accent))
                    .disabled(!store.canPerformMutatingActions || socket.state == .connecting)
                    .accessibilityHint("Streams and controls the host display")
                }

                if !socket.monitors.isEmpty {
                    Menu {
                        ForEach(socket.monitors) { mon in
                            Button {
                                socket.sendConfig(monitor: mon.index)
                            } label: {
                                HStack {
                                    Text("\(mon.name) (\(mon.width)×\(mon.height))")
                                    if mon.index == socket.selectedMonitor {
                                        Image(systemName: "checkmark")
                                    }
                                }
                            }
                        }
                    } label: {
                        InspectorChipLabel(kind: .neutral) {
                            Label(
                                socket.monitors.first(where: { $0.index == socket.selectedMonitor })?.name ?? String(localized: "Display", bundle: .main),
                                systemImage: "rectangle.on.rectangle"
                            )
                        }
                    }
                    .accessibilityLabel("Display")
                }

                Menu {
                    ForEach([960, 1280, 1600, 1920], id: \.self) { w in
                        Button("\(w)px width") { socket.sendConfig(width: w) }
                    }
                    Divider()
                    ForEach([40, 60, 80, 90], id: \.self) { q in
                        Button("Quality \(q)%") { socket.sendConfig(quality: q) }
                    }
                } label: {
                    InspectorChipLabel(kind: .neutral) {
                        Label {
                            HStack(spacing: OMPSpace.xs) {
                                Text(verbatim: "\(socket.captureWidth)p")
                                Text(verbatim: "\(socket.captureQuality)%")
                                    .foregroundStyle(palette.muted)
                            }
                        } icon: {
                            Image(systemName: "slider.horizontal.3")
                        }
                    }
                }
                .accessibilityLabel("Stream quality")
                .accessibilityValue(Text(verbatim: "\(socket.captureWidth)p, \(socket.captureQuality)%"))

                if socket.state.isConnected {
                    Button {
                        rightClickMode.toggle()
                    } label: {
                        Label("Right-click", systemImage: "cursorarrow.click.2")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .neutral, selected: rightClickMode))
                    .accessibilityAddTraits(rightClickMode ? .isSelected : [])
                    .accessibilityHint("Taps on the screen send a right click")

                    Button {
                        socket.requestRefresh()
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .neutral))
                    .accessibilityLabel("Refresh frame")
                }

                openTerminalButton
            }
        }
    }

    @ViewBuilder
    private var screenCanvasSection: some View {
        switch socket.state {
        case .error(let msg):
            Text(msg)
                .font(OMPFont.meta)
                .foregroundStyle(palette.red)
                .fixedSize(horizontal: false, vertical: true)
        case .closed(_, let reason):
            Text("Screen session closed: \(reason)")
                .font(OMPFont.meta)
                .foregroundStyle(palette.amber)
                .fixedSize(horizontal: false, vertical: true)
        default:
            EmptyView()
        }

        if let cgImage = socket.currentFrame {
            let aspect = CGFloat(max(1, socket.frameWidth)) / CGFloat(max(1, socket.frameHeight))
            GeometryReader { geo in
                let baseW = geo.size.width
                let baseH = geo.size.width / aspect
                Image(decorative: cgImage, scale: 1.0)
                    .resizable()
                    .aspectRatio(aspect, contentMode: .fit)
                    .frame(width: baseW, height: baseH)
                    .scaleEffect(zoomScale)
                    .contentShape(Rectangle())
                    .gesture(
                        SpatialTapGesture(count: 2)
                            .onEnded { _ in
                                withAnimation(OMPMotion.standard(reduceMotion)) {
                                    zoomScale = 1.0
                                    baseZoomScale = 1.0
                                }
                            }
                    )
                    .gesture(
                        SpatialTapGesture()
                            .onEnded { val in
                                let nx = Double(val.location.x / max(1, baseW))
                                let ny = Double(val.location.y / max(1, baseH))
                                let btn = rightClickMode ? 2 : 0
                                socket.sendButton(btn, down: true, normalizedX: nx, normalizedY: ny)
                                socket.sendButton(btn, down: false, normalizedX: nx, normalizedY: ny)
                                store.notificationManager.triggerHaptic(.lightTap)
                            }
                    )
                    .gesture(
                        DragGesture(minimumDistance: 6)
                            .onChanged { val in
                                let nx = Double(val.location.x / max(1, baseW))
                                let ny = Double(val.location.y / max(1, baseH))
                                socket.sendMove(normalizedX: nx, normalizedY: ny)
                            }
                    )
                    .simultaneousGesture(
                        MagnifyGesture()
                            .onChanged { val in
                                zoomScale = min(3.0, max(1.0, baseZoomScale * val.magnification))
                            }
                            .onEnded { _ in
                                baseZoomScale = zoomScale
                            }
                    )
            }
            .aspectRatio(aspect, contentMode: .fit)
            .clipped()
            .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))
            .accessibilityElement()
            .accessibilityLabel("Host screen")
            .accessibilityHint("Tap to click, drag to move the pointer, pinch to zoom, double tap to reset zoom")
        } else {
            VStack(spacing: OMPSpace.sm) {
                Image(systemName: "desktopcomputer")
                    .font(.title2)
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
                Text(socket.state == .connecting ? "Negotiating screen stream…" : "Tap Connect to stream and control the host display.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(OMPSpace.lg)
            .frame(maxWidth: .infinity, minHeight: 180)
            .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))
            .accessibilityElement(children: .combine)
        }
    }

    /// Text field and its buttons side by side, stacked at accessibility text sizes.
    private var remoteTextLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: OMPSpace.sm))
            : AnyLayout(HStackLayout(alignment: .center, spacing: OMPSpace.sm))
    }

    private var remoteAccessoryKeyboardBar: some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: OMPSpace.xs) {
                    hostKeyChip("Esc", code: "Escape", label: String(localized: "Escape", bundle: .main))
                    hostKeyChip("Tab", code: "Tab", label: String(localized: "Tab", bundle: .main))
                    hostKeyChip("Enter", code: "Enter", label: String(localized: "Enter", bundle: .main))
                    hostKeyChip("⌫", code: "Backspace", label: String(localized: "Backspace", bundle: .main))
                    hostKeyChip("↑", code: "ArrowUp", label: String(localized: "Up arrow", bundle: .main))
                    hostKeyChip("↓", code: "ArrowDown", label: String(localized: "Down arrow", bundle: .main))
                    hostKeyChip("←", code: "ArrowLeft", label: String(localized: "Left arrow", bundle: .main))
                    hostKeyChip("→", code: "ArrowRight", label: String(localized: "Right arrow", bundle: .main))
                    Button {
                        socket.sendKey(code: "ControlLeft", down: true)
                        socket.tapKey(code: "KeyC")
                        socket.sendKey(code: "ControlLeft", down: false)
                    } label: {
                        Text(verbatim: "Ctrl+C")
                            .font(OMPFont.mono.weight(.semibold))
                    }
                    .buttonStyle(InspectorChipStyle(kind: .danger))
                    .accessibilityLabel("Control C")
                    Button {
                        socket.sendWheel(dy: 240)
                    } label: {
                        Label("Scroll up", systemImage: "arrow.up.to.line")
                            .labelStyle(.iconOnly)
                    }
                    .buttonStyle(InspectorChipStyle(kind: .neutral))
                    .accessibilityLabel("Scroll up")
                    Button {
                        socket.sendWheel(dy: -240)
                    } label: {
                        Label("Scroll down", systemImage: "arrow.down.to.line")
                            .labelStyle(.iconOnly)
                    }
                    .buttonStyle(InspectorChipStyle(kind: .neutral))
                    .accessibilityLabel("Scroll down")
                }
            }

            remoteTextLayout {
                TextField("Send text to host window…", text: $remoteText)
                    .font(OMPFont.mono)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit {
                        let out = remoteText
                        remoteText = ""
                        socket.sendText(out + "\n")
                    }
                    .padding(.horizontal, OMPSpace.sm)
                    .frame(minHeight: 36)
                    .background(palette.background, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))
                    .frame(minHeight: 44)

                HStack(spacing: OMPSpace.sm) {
                    Button {
                        let out = remoteText
                        remoteText = ""
                        socket.sendText(out)
                    } label: {
                        Text("Type")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .neutral))
                    .disabled(remoteText.isEmpty)
                    .accessibilityHint("Types the text without pressing Enter")

                    Button {
                        let out = remoteText
                        remoteText = ""
                        socket.sendText(out + "\n")
                    } label: {
                        Label("Send", systemImage: "return")
                    }
                    .buttonStyle(InspectorChipStyle(kind: .accent))
                    .accessibilityHint("Types the text and presses Enter")
                }
                .fixedSize()
            }
        }
    }

    private func hostKeyChip(_ title: String, code: String, label: String) -> some View {
        Button {
            socket.tapKey(code: code)
            store.notificationManager.triggerHaptic(.lightTap)
        } label: {
            Text(verbatim: title)
                .font(OMPFont.mono.weight(.semibold))
        }
        .buttonStyle(InspectorChipStyle(kind: .neutral))
        .accessibilityLabel(label)
    }

    private func loadScreenInfo() async {
        guard let client = store.activeClient else { return }
        isLoadingInfo = true
        infoError = nil
        defer { isLoadingInfo = false }
        do {
            screenInfo = try await client.fetchScreenInfo()
        } catch {
            infoError = error.localizedDescription
        }
    }

    private func connectScreen() async {
        guard let client = store.activeClient else { return }
        await socket.connect(using: client)
    }
}

/// The quiet chip look of the screen controls: a 32 pt visual inside a 44 pt touch target.
private enum InspectorChipKind {
    case neutral
    case accent
    case danger
}

private struct InspectorChipLabel<Content: View>: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.isEnabled) private var isEnabled
    let kind: InspectorChipKind
    var selected: Bool = false
    var pressed: Bool = false
    let content: Content

    init(kind: InspectorChipKind, selected: Bool = false, pressed: Bool = false, @ViewBuilder content: () -> Content) {
        self.kind = kind
        self.selected = selected
        self.pressed = pressed
        self.content = content()
    }

    private var foreground: Color {
        switch kind {
        case .accent: return palette.accentForeground
        case .danger: return palette.red
        case .neutral: return palette.foreground
        }
    }

    private var fill: Color {
        switch kind {
        case .accent: return palette.accent
        case .danger: return palette.redSoft
        case .neutral: return selected ? palette.accentSoft : palette.raised
        }
    }

    private var stroke: Color {
        switch kind {
        case .accent: return .clear
        case .danger: return palette.red.opacity(0.3)
        case .neutral: return selected ? palette.accentLine : palette.border
        }
    }

    var body: some View {
        content
            .font(OMPFont.meta.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(foreground)
            .padding(.horizontal, OMPSpace.md)
            .frame(minHeight: 32)
            .background(fill, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous).stroke(stroke, lineWidth: 1))
            .opacity(isEnabled ? (pressed ? 0.7 : 1) : 0.45)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }
}

private struct InspectorChipStyle: ButtonStyle {
    let kind: InspectorChipKind
    var selected: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        InspectorChipLabel(kind: kind, selected: selected, pressed: configuration.isPressed) {
            configuration.label
        }
    }
}
