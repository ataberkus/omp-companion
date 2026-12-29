import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct TerminalScreenView: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var socket = ScreenSocketClient()
    @State private var screenInfo: ScreenInfoResponse?
    @State private var isLoadingInfo = false
    @State private var infoError: String?

    /// The live remote control is full screen; closing it disconnects and lets go of everything held on the PC.
    @State private var showRemote = false

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var customRequests: [UIRequest] {
        (session.uiRequests ?? []).filter { $0.method == "custom" }
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // 1. Live `companion/omp/hosts/custom-ui.mjs` Terminal Panels (if active on this session)
                if !customRequests.isEmpty {
                    ForEach(customRequests) { req in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Label(req.title ?? "Interactive Terminal Panel", systemImage: "terminal.fill")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(palette.amber)
                                Spacer()
                                Button("Close Panel", role: .destructive) {
                                    Task {
                                        if let client = store.activeClient,
                                           let updated = try? await client.cancelCustomPanel(sessionId: session.id, requestId: req.id) {
                                            store.integrateSession(updated, from: client)
                                        }
                                    }
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.bordered)
                                .disabled(!store.canPerformMutatingActions)
                            }

                            CustomTerminalPanelView(
                                store: store,
                                sessionId: session.id,
                                request: req,
                                compactEmbedded: false
                            )
                        }
                        .ompCard(palette)
                    }
                }

                // 2. Host Remote Screen Streaming (`companion/media/screen.mjs` WebSocket), live in a full-screen view.
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Label("Host Desktop Screen", systemImage: "display")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(palette.foreground)

                        Spacer()

                        Button {
                            Task { await store.openTerminalOnHost(path: session.cwd) }
                        } label: {
                            Label("Open Terminal", systemImage: "terminal")
                                .font(.caption.weight(.semibold))
                                .frame(minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .disabled(!store.canPerformMutatingActions)
                    }

                    if let infoError {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(infoError)
                                .font(.caption)
                                .foregroundStyle(palette.red)
                            Button("Check again") { Task { await loadScreenInfo() } }
                                .buttonStyle(.bordered)
                                .frame(minHeight: 44)
                        }
                    }

                    if let info = screenInfo, !info.supported || !info.enabled {
                        OMPEmptyStateView(
                            systemImage: "display.trianglebadge.exclamationmark",
                            title: info.supported ? String(localized: "Screen Sharing Disabled", bundle: .main) : String(localized: "Screen Sharing Unavailable", bundle: .main),
                            message: info.supported
                                ? String(localized: "Enable \"Allow screen sharing and control\" from the OMP Control Room tray menu on the host, or start the companion with OMP_WEB_SCREEN=1.", bundle: .main)
                                : String(localized: "Host remote desktop streaming requires a Windows companion host with screen sharing support.", bundle: .main),
                            actionTitle: info.supported ? String(localized: "Check again", bundle: .main) : nil,
                            action: info.supported ? { Task { await loadScreenInfo() } } : nil
                        )
                    } else if screenInfo == nil && isLoadingInfo {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Checking screen sharing on the PC…")
                                .font(.caption)
                                .foregroundStyle(palette.muted)
                        }
                        .frame(minHeight: 44)
                    } else if screenInfo != nil {
                        screenLauncher
                    }
                }
                .ompCard(palette)
            }
            .padding(12)
        }
        .background(palette.background)
        .task(id: session.id) {
            await loadScreenInfo()
        }
        .onAppear {
            socket.onSharingOff = {
                showRemote = false
                Task { await loadScreenInfo() }
            }
        }
        .onDisappear {
            // A full-screen cover hides this view too; only leaving the session ends the remote control.
            if !showRemote { socket.disconnect() }
        }
        .fullScreenCover(isPresented: $showRemote, onDismiss: {
            socket.disconnect()
            Task {
                try? await Task.sleep(nanoseconds: 800_000_000)
                await loadScreenInfo()
            }
        }) {
            ScreenRemoteView(
                store: store,
                socket: socket,
                onReconnect: { Task { await connectScreen() } },
                onClose: { showRemote = false }
            )
            .environment(\.ompPalette, palette)
        }
    }

    // MARK: - Launcher

    @ViewBuilder
    private var screenLauncher: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let viewer = screenInfo?.viewer {
                Text(viewerNote(viewer))
                    .font(.caption)
                    .foregroundStyle(palette.amber)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                Button {
                    showRemote = true
                    Task { await connectScreen() }
                } label: {
                    Label("Connect", systemImage: "play.fill")
                        .font(.callout.weight(.semibold))
                        .frame(minHeight: 44)
                        .padding(.horizontal, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(palette.accent)
                .disabled(!store.canPerformMutatingActions)

                Button {
                    Task { await loadScreenInfo() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("Check again")
            }
            Text("Opens the PC's screen full size: tap to click, drag to select, pinch to zoom, with keys, clipboard and windows a tap away. Anything you hold is let go when you leave.")
                .font(.caption)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func viewerNote(_ viewer: ScreenViewerInfo) -> String {
        let who = viewer.address ?? String(localized: "Another device", bundle: .main)
        var text = "\(who) is viewing this PC now"
        if let blocked = viewer.input?.blocked {
            text += ", and \(blocked.app ?? blocked.title ?? "a window") in front doesn't accept remote control"
        }
        return text + ". Connecting takes over from it."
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
