import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - OMP Updates & Host Power / Restart Controls

public struct SystemPowerAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var updateState: UpdateStateResponse?
    @State private var tailscaleInfo: TailscaleInfoResponse?
    @State private var isLoading = false
    @State private var pollTask: Task<Void, Never>?
    @State private var confirmRestart = false
    @State private var confirmShutdown = false
    @State private var isUpdatingApp = false

    public init(store: AppStore) {
        self.store = store
    }

    public var body: some View {
        List {
            Section {
                if updateState == nil && isLoading {
                    AdminLoadingRow(title: "Checking update status…")
                        .ompFormRow(palette, density: density)
                } else {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: OMPSpace.md) {
                            updateStatusText
                            Spacer(minLength: OMPSpace.sm)
                            updateControl
                        }
                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            updateStatusText
                            updateControl
                        }
                    }
                    .ompFormRow(palette, density: density)
                }

                if let err = updateState?.error, !err.isEmpty {
                    AdminErrorRow(message: err)
                        .ompFormRow(palette, density: density, background: palette.redSoft)
                }

                if let output = updateState?.output, !output.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(SGRParser.stripANSI(output))
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.foreground)
                            .textSelection(.enabled)
                    }
                    .frame(maxHeight: 160)
                    .ompFormRow(palette, density: density, background: palette.codeBackground)
                }
            } header: {
                AdminSectionHeader("OMP CLI and SDK updates")
            }

            if let ts = tailscaleInfo ?? store.lastTailscaleInfo {
                Section {
                    if let magic = ts.tailscale?.name, !magic.isEmpty {
                        diagnosticRow(title: "MagicDNS", value: magic)
                    }
                    if let port = ts.port {
                        diagnosticRow(title: "Listening port", value: String(port))
                    }
                    ForEach(ts.tailnetUrls, id: \.self) { url in
                        HStack(spacing: OMPSpace.xs) {
                            Text(url)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .ompFullValue(url, title: String(localized: "Tailnet URL", bundle: .main))
                            Spacer(minLength: OMPSpace.xs)
                            #if canImport(UIKit)
                            OMPIconButton("doc.on.doc", label: String(localized: "Copy URL", bundle: .main), tint: palette.muted) {
                                UIPasteboard.general.string = url
                                store.showToast(String(localized: "Copied Tailscale URL", bundle: .main))
                            }
                            #endif
                        }
                        .ompFormRow(palette, density: density)
                    }
                } header: {
                    AdminSectionHeader("Tailscale and network")
                }
            }

            Section {
                Toggle(isOn: Binding(
                    get: { store.snapshot.autoShutdown?.on == true },
                    set: { next in Task { await store.setAutoShutdown(on: next) } }
                )) {
                    AdminRowText(title: "Shut down the PC when all work finishes")
                }
                .tint(palette.accent)
                .disabled(!store.canPerformMutatingActions)
                .ompFormRow(palette, density: density)

                if let autoErr = store.snapshot.autoShutdown?.error?.message, !autoErr.isEmpty {
                    AdminErrorRow(message: autoErr)
                        .ompFormRow(palette, density: density, background: palette.redSoft)
                }

                Button {
                    confirmRestart = true
                } label: {
                    Label("Restart companion process", systemImage: "arrow.triangle.2.circlepath")
                        .foregroundStyle(store.canPerformMutatingActions && store.snapshot.canRestart == true ? palette.foreground : palette.muted)
                }
                .disabled(!store.canPerformMutatingActions || store.snapshot.canRestart != true)
                .ompFormRow(palette, density: density)

                if store.snapshot.canRestart == true {
                    Toggle(isOn: Binding(
                        get: { store.snapshot.autoRestart?.on == true || store.snapshot.autoRestart?.firing == true },
                        set: { next in Task { await store.setAutoRestart(on: next) } }
                    )) {
                        AdminRowText(title: "Restart the companion when all work finishes")
                    }
                    .tint(palette.accent)
                    .disabled(!store.canPerformMutatingActions)
                    .ompFormRow(palette, density: density)

                    if let restartErr = store.snapshot.autoRestart?.error?.message, !restartErr.isEmpty {
                        AdminErrorRow(message: restartErr)
                            .ompFormRow(palette, density: density, background: palette.redSoft)
                    }
                }

                if store.snapshot.canRestart != true {
                    Text("Restart requires launching the companion via the desktop app or start.bat/start.command wrapper.")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .ompFormRow(palette, density: density)
                }

                if store.snapshot.canAppUpdate == true {
                    Button {
                        Task {
                            isUpdatingApp = true
                            await store.updateDesktopApp()
                            isUpdatingApp = false
                        }
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            Label("Update desktop app", systemImage: "arrow.down.app")
                                .foregroundStyle(palette.foreground)
                            Spacer(minLength: OMPSpace.sm)
                            if isUpdatingApp {
                                ProgressView().controlSize(.small)
                            } else if let version = store.snapshot.appVersion, !version.isEmpty {
                                Text(version)
                                    .font(OMPFont.mono)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                            }
                        }
                    }
                    .disabled(!store.canPerformMutatingActions || isUpdatingApp)
                    .ompFormRow(palette, density: density)
                }

                Button(role: .destructive) {
                    confirmShutdown = true
                } label: {
                    Label("Shut down host computer", systemImage: "power")
                }
                .disabled(!store.canPerformMutatingActions)
                .ompFormRow(palette, density: density)
            } header: {
                AdminSectionHeader("Host power and lifecycle")
            } footer: {
                Text("Restarting pauses active sessions first and resumes them automatically when the companion returns. Shutting down pauses and saves all sessions before issuing the host power-off command.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }
        }
        .ompAdminForm(palette)
        .refreshable {
            await loadAll()
        }
        .navigationTitle("Updates and host power")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadAll()
            pollTask = Task {
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                    guard !Task.isCancelled else { break }
                    if updateState?.status == "running" {
                        await loadUpdateState()
                    }
                }
            }
        }
        .onDisappear {
            pollTask?.cancel()
            pollTask = nil
        }
        .alert("Restart companion?", isPresented: $confirmRestart) {
            Button("Restart Companion", role: .destructive) {
                Task { await store.restartCompanionHost() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Active turns will be paused cleanly and automatically resumed once the companion relaunches.")
        }
        .alert("Shut down host computer?", isPresented: $confirmShutdown) {
            Button("Shut Down Now", role: .destructive) {
                Task { await store.shutdownCompanionHost() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This will power off the remote companion computer over Tailscale after pausing active sessions.")
        }
    }

    private var updateStatusText: some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing) {
            Text("Status: \(updateState?.status.capitalized ?? String(localized: "Unknown", bundle: .main))")
                .font(OMPFont.rowTitle)
                .foregroundStyle(palette.foreground)
            if let finished = updateState?.finishedAt {
                Text("Last run \(CompanionFormatters.relativeDate(finished))")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var updateControl: some View {
        if updateState?.status == "running" {
            ProgressView().controlSize(.small)
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel("Updating")
        } else {
            Button {
                Task { await triggerUpdate() }
            } label: {
                Text("Check and update")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.accentForeground)
                    .padding(.horizontal, OMPSpace.md)
                    .frame(minHeight: 32)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(!store.canPerformMutatingActions)
            .opacity(store.canPerformMutatingActions ? 1 : 0.5)
        }
    }

    private func diagnosticRow(title: LocalizedStringKey, value: String) -> some View {
        HStack(spacing: OMPSpace.sm) {
            Text(title)
                .font(OMPFont.body)
                .foregroundStyle(palette.foreground)
                .layoutPriority(1)
            Spacer(minLength: OMPSpace.sm)
            Text(value)
                .font(OMPFont.mono)
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .accessibilityElement(children: .combine)
        .ompFullValue(value)
        .ompFormRow(palette, density: density)
    }

    private func loadAll() async {
        await loadUpdateState()
        if let client = store.activeClient, let ts = try? await client.fetchTailscaleInfo() {
            tailscaleInfo = ts
        }
    }

    private func loadUpdateState() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        defer { isLoading = false }
        if let state = try? await client.fetchUpdateState() {
            updateState = state
        }
    }

    private func triggerUpdate() async {
        guard let client = store.activeClient else { return }
        do {
            updateState = try await client.startOmpUpdate()
            store.showToast(String(localized: "Started OMP update check", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}
