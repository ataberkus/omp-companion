import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct HostSwitcherSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var editingHost: HostProfile?
    @State private var hostPendingDelete: HostProfile?
    @State private var showAddHost = false

    public init(store: AppStore) {
        self.store = store
    }

    public var body: some View {
        NavigationStack {
            List {
                if store.hosts.isEmpty {
                    OMPEmptyStateView(
                        systemImage: "network.badge.shield.half.filled",
                        title: String(localized: "No hosts yet", bundle: .main),
                        message: String(localized: "Add your desktop or workstation running OMP Control Room over Tailscale.", bundle: .main),
                        actionTitle: String(localized: "Add Companion Host", bundle: .main)
                    ) {
                        showAddHost = true
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, OMPSpace.xl)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                } else {
                    Section {
                        ForEach(store.hosts) { host in
                            hostRow(host)
                        }
                    } header: {
                        OMPSectionHeader(String(localized: "Saved hosts", bundle: .main), count: store.hosts.count)
                    } footer: {
                        Text("Bearer tokens and remote passwords are stored in the iOS Keychain for each host.")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .textCase(nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, OMPSpace.sm)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .refreshable {
                await store.probeAllHosts()
            }
            .navigationTitle("Hosts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        Task { await store.probeAllHosts() }
                    } label: {
                        Image(systemName: "arrow.triangle.2.circlepath")
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Probe all hosts")

                    Button {
                        showAddHost = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Add companion host")
                }
            }
            .task {
                await store.probeAllHosts()
            }
            .sheet(isPresented: $showAddHost) {
                HostSetupView(store: store)
            }
            .sheet(item: $editingHost) { host in
                HostSetupView(store: store, editingHost: host)
            }
            .confirmationDialog(
                "Remove Host?",
                isPresented: Binding(
                    get: { hostPendingDelete != nil },
                    set: { if !$0 { hostPendingDelete = nil } }
                ),
                presenting: hostPendingDelete
            ) { host in
                Button("Remove \(host.name)", role: .destructive) {
                    Task { await store.deleteHost(host.id) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { host in
                Text("Deletes \(host.name) and removes its credential from the iOS Keychain.")
            }
        }
    }

    @ViewBuilder
    private func hostRow(_ host: HostProfile) -> some View {
        let isActive = store.activeHost?.id == host.id
        let reach = store.reachabilityByHost[host.id] ?? .unknown

        Button {
            Task {
                await store.selectHost(host.id)
                store.notificationManager.triggerHaptic(.selection)
                dismiss()
            }
        } label: {
            HStack(alignment: .center, spacing: OMPSpace.md) {
                reachabilityDot(reach)

                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    HStack(spacing: OMPSpace.xs) {
                        Text(host.name)
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if isActive {
                            OMPTag(String(localized: "Active", bundle: .main), tint: palette.accent)
                        }
                    }

                    Text(host.hostDisplay)
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    HStack(spacing: OMPSpace.sm) {
                        OMPTag(host.endpointKind.badge, tint: host.endpointKind.isTailscale ? palette.green : palette.amber)
                        Text(reachabilityLabel(reach, host: host))
                            .font(OMPFont.micro)
                            .monospacedDigit()
                            .foregroundStyle(reachabilityColor(reach))
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if isActive {
                    Image(systemName: "checkmark")
                        .font(OMPFont.body.weight(.semibold))
                        .foregroundStyle(palette.accent)
                        .accessibilityHidden(true)
                }
            }
            .padding(.vertical, density.rowVerticalPadding)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isActive ? .isSelected : [])
        .accessibilityHint("Connects to this host")
        .ompListRow(palette, density: density, selected: isActive)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                hostPendingDelete = host
            } label: {
                Label("Delete", systemImage: "trash")
            }
            Button {
                editingHost = host
            } label: {
                Label("Edit", systemImage: "pencil")
            }
            .tint(palette.accent)
        }
        .contextMenu {
            Button {
                Task { await store.probeHost(host.id) }
            } label: {
                Label("Test Reachability", systemImage: "bolt.horizontal")
            }
            Button {
                editingHost = host
            } label: {
                Label("Edit Host & Token", systemImage: "pencil")
            }
            Button {
                #if canImport(UIKit)
                UIPasteboard.general.string = host.baseURL
                store.showToast(String(localized: "Copied address", bundle: .main))
                #endif
            } label: {
                Label("Copy address", systemImage: "doc.on.doc")
            }
            Divider()
            Button(role: .destructive) {
                hostPendingDelete = host
            } label: {
                Label("Remove Host", systemImage: "trash")
            }
        } preview: {
            hostPreview(host, reach: reach)
        }
    }

    /// The long-press preview: the full name and address a row truncates.
    private func hostPreview(_ host: HostProfile, reach: HostReachability) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                reachabilityDot(reach)
                Text(host.name)
                    .font(OMPFont.title)
                    .foregroundStyle(palette.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(host.baseURL)
                .font(OMPFont.mono)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: OMPSpace.sm) {
                OMPTag(host.endpointKind.badge, tint: host.endpointKind.isTailscale ? palette.green : palette.amber)
                Text(reachabilityLabel(reach, host: host))
                    .font(OMPFont.micro)
                    .foregroundStyle(reachabilityColor(reach))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(OMPSpace.lg)
        .frame(width: 320, alignment: .leading)
        .background(palette.surface)
    }

    @ViewBuilder
    private func reachabilityDot(_ reach: HostReachability) -> some View {
        Group {
            switch reach {
            case .checking:
                ProgressView()
                    .controlSize(.mini)
            case .reachable:
                Circle()
                    .fill(palette.green)
                    .frame(width: 8, height: 8)
            case .unreachable:
                Circle()
                    .fill(palette.red)
                    .frame(width: 8, height: 8)
            case .unknown:
                Circle()
                    .stroke(palette.muted, lineWidth: 1.5)
                    .frame(width: 8, height: 8)
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }

    private func reachabilityLabel(_ reach: HostReachability, host: HostProfile) -> String {
        switch reach {
        case .unknown:
            if let ms = host.lastLatencyMs { return String(localized: "Last \(ms) ms", bundle: .main) }
            return String(localized: "Not checked", bundle: .main)
        case .checking:
            return String(localized: "Checking…", bundle: .main)
        case .reachable(let ms):
            return String(localized: "\(ms) ms", bundle: .main)
        case .unreachable(let msg):
            return msg
        }
    }

    private func reachabilityColor(_ reach: HostReachability) -> Color {
        switch reach {
        case .reachable: return palette.green
        case .unreachable: return palette.red
        case .checking, .unknown: return palette.muted
        }
    }
}
