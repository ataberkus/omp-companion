import SwiftUI

/// The iPad sidebar (regular width): the host, the five places with their badges, and the workspaces to focus the session
/// list on. Phones reach the same places from the tab bar.
struct AppSidebarView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    @AppStorage("omp-focus") private var focusedWorkspaceNorm: String = ""

    private var selection: Binding<AppSection?> {
        Binding(
            get: { store.section },
            set: { if let value = $0 { store.open(value) } }
        )
    }

    var body: some View {
        List(selection: selection) {
            Section {
                hostRow
            }

            Section {
                ForEach(AppSection.allCases) { section in
                    sectionRow(section)
                        .tag(section)
                }
            }

            if !store.visibleProjects.isEmpty {
                Section {
                    workspaceRow(
                        name: String(localized: "All workspaces", bundle: .main),
                        color: nil,
                        count: nil,
                        isFocused: focusedWorkspaceNorm.isEmpty
                    ) {
                        focusedWorkspaceNorm = ""
                        store.open(.sessions)
                    }
                    let counts = sessionCountsByWorkspace
                    ForEach(store.visibleProjects) { project in
                        let norm = SidebarLayoutHelper.normalizePathKey(project.path)
                        workspaceRow(
                            name: project.name,
                            color: project.color ?? SidebarLayoutHelper.pathColor(project.path),
                            count: counts[norm],
                            isFocused: focusedWorkspaceNorm == norm
                        ) {
                            focusedWorkspaceNorm = focusedWorkspaceNorm == norm ? "" : norm
                            store.open(.sessions)
                            store.notificationManager.triggerHaptic(.selection)
                        }
                        .ompFullValue(project.path, title: project.name)
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Workspaces", bundle: .main))
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
        .background(palette.surface)
        .navigationTitle("OMP")
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button {
                    store.isQuickSwitcherPresented = true
                } label: {
                    Image(systemName: "command")
                }
                .accessibilityLabel("Command palette")

                Button {
                    store.presentQuickStart()
                } label: {
                    Image(systemName: "square.and.pencil")
                }
                .disabled(!store.canPerformMutatingActions)
                .accessibilityLabel("New session")
            }
        }
    }

    private func sectionRow(_ section: AppSection) -> some View {
        let isSelected = store.section == section
        return Label {
            Text(section.title)
                .font(OMPFont.body.weight(isSelected ? .semibold : .regular))
                .foregroundStyle(isSelected ? palette.accent : palette.foreground)
        } icon: {
            Image(systemName: section.systemImage)
                .font(OMPFont.body)
                .foregroundStyle(isSelected ? palette.accent : palette.muted)
        }
        .badge(badge(for: section))
        .listRowBackground(
            RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous)
                .fill(isSelected ? palette.accentSoft : Color.clear)
        )
        .accessibilityHint(Text("Command \(String(section.shortcutKey))"))
    }

    /// Sessions that need the user in the accent, failed activity in red; nil shows no badge.
    private func badge(for section: AppSection) -> Text? {
        let count: Int
        let tint: Color
        switch section {
        case .sessions:
            count = store.attentionCount
            tint = palette.accent
        case .activity:
            count = store.activityItems.reduce(0) { $0 + ($1.type == "error" ? 1 : 0) }
            tint = palette.red
        case .history, .workspaces, .settings:
            return nil
        }
        guard count > 0 else { return nil }
        return Text(verbatim: "\(count)")
            .font(OMPFont.count)
            .foregroundStyle(tint)
    }

    private var sessionCountsByWorkspace: [String: Int] {
        var out: [String: Int] = [:]
        for s in store.snapshot.sessions where s.hidden != true {
            out[SidebarLayoutHelper.normalizePathKey(s.cwd), default: 0] += 1
        }
        return out
    }

    private var connectionColor: Color {
        switch store.connectionStatus {
        case .connected: return palette.green
        case .connecting, .offline: return palette.amber
        case .error, .disconnected: return palette.red
        }
    }

    private var connectionText: String {
        switch store.connectionStatus {
        case .connected:
            if let host = store.activeHost, case .reachable(let ms) = store.reachabilityByHost[host.id] {
                return String(localized: "Connected, \(ms) ms", bundle: .main)
            }
            return String(localized: "Connected", bundle: .main)
        case .connecting: return String(localized: "Connecting…", bundle: .main)
        case .offline: return String(localized: "Offline cache", bundle: .main)
        case .error: return String(localized: "Error", bundle: .main)
        case .disconnected: return String(localized: "Not connected", bundle: .main)
        }
    }

    private var hostRow: some View {
        Button {
            store.isHostSwitcherPresented = true
        } label: {
            HStack(spacing: OMPSpace.sm) {
                Image(systemName: "desktopcomputer")
                    .font(OMPFont.body.weight(.medium))
                    .foregroundStyle(palette.accent)
                    .frame(width: 28, height: 28)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                    Text(store.activeHost?.name ?? String(localized: "Hosts", bundle: .main))
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                    HStack(spacing: OMPSpace.xs) {
                        Circle().fill(connectionColor).frame(width: 6, height: 6)
                        Text(connectionText)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(store.activeHost?.name ?? ""), \(connectionText)"))
        .accessibilityHint("Switch companion host")
    }

    private func workspaceRow(name: String, color: String?, count: Int?, isFocused: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OMPSpace.sm) {
                if let color {
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(Color.fromCSS(color))
                        .frame(width: 8, height: 8)
                        .accessibilityHidden(true)
                } else {
                    Image(systemName: "square.stack")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
                Text(name)
                    .font(OMPFont.body.weight(isFocused ? .semibold : .regular))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: OMPSpace.xs)
                if let count, count > 0 {
                    Text("\(count)")
                        .font(OMPFont.count)
                        .foregroundStyle(palette.muted)
                }
                if isFocused {
                    Image(systemName: "checkmark")
                        .font(OMPFont.micro.weight(.bold))
                        .foregroundStyle(palette.accent)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isFocused ? .isSelected : [])
    }
}
