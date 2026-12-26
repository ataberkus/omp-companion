import SwiftUI

/// The ⌘K palette: jump to any session, workspace, host, changed file or transcript, and run commands. A leading `>`
/// lists commands only, like the web palette.
public struct QuickSwitcherView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var query: String = ""
    @FocusState private var searchFocused: Bool

    public init(store: AppStore) {
        self.store = store
    }

    /// `>` switches to commands only.
    private var isCommandMode: Bool {
        query.trimmingCharacters(in: .whitespaces).hasPrefix(">")
    }

    private var normalizedQuery: String {
        var q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if q.hasPrefix(">") { q = String(q.dropFirst()).trimmingCharacters(in: .whitespaces) }
        return q.lowercased()
    }

    private var matchedHosts: [HostProfile] {
        let q = normalizedQuery
        guard !q.isEmpty else { return store.hosts }
        return store.hosts.filter {
            $0.name.lowercased().contains(q) || $0.baseURL.lowercased().contains(q)
        }
    }

    private var matchedSessions: [SessionSummary] {
        let q = normalizedQuery
        let pool = store.visibleSessions + store.archivedSessions
        guard !q.isEmpty else { return Array(store.visibleSessions.prefix(10)) }
        return pool.filter { s in
            s.title.lowercased().contains(q)
                || s.cwd.lowercased().contains(q)
                || (s.branch?.lowercased().contains(q) ?? false)
                || (s.model?.lowercased().contains(q) ?? false)
        }
    }

    private var matchedProjects: [WorkspaceProject] {
        let q = normalizedQuery
        guard !q.isEmpty else { return Array(store.visibleProjects.prefix(6)) }
        return store.snapshot.projects.filter { p in
            p.name.lowercased().contains(q) || p.path.lowercased().contains(q) || (p.branch?.lowercased().contains(q) ?? false)
        }
    }

    private var matchedNativeHistory: [NativeSessionSummary] {
        let q = normalizedQuery
        guard !q.isEmpty else { return [] }
        return Array(
            store.nativeSessions.filter { s in
                (s.title?.lowercased().contains(q) ?? false)
                    || (s.cwd?.lowercased().contains(q) ?? false)
                    || (s.preview?.lowercased().contains(q) ?? false)
            }.prefix(10)
        )
    }

    private var matchedCommands: [SlashCommandInfo] {
        guard let sid = store.selectedSessionID,
              let commands = store.commandsBySession[sid] else { return [] }
        let q = normalizedQuery.hasPrefix("/") ? String(normalizedQuery.dropFirst()) : normalizedQuery
        if q.isEmpty { return [] }
        return Array(commands.filter {
            $0.name.lowercased().contains(q) || ($0.description?.lowercased().contains(q) ?? false)
        }.prefix(8))
    }
    private struct QuickDiffMatch: Identifiable {
        let id: String
        let session: SessionSummary
        let file: ToolFileDiff
    }

    private var matchedDiffs: [QuickDiffMatch] {
        let q = normalizedQuery
        var out: [QuickDiffMatch] = []
        for session in store.visibleSessions {
            guard let diff = store.cachedDiffsBySession[session.id] else { continue }
            for file in diff.files {
                if q.isEmpty
                    || file.path.lowercased().contains(q)
                    || session.title.lowercased().contains(q) {
                    out.append(QuickDiffMatch(
                        id: "\(session.id):\(file.path)",
                        session: session,
                        file: file
                    ))
                }
            }
        }
        return Array(out.prefix(q.isEmpty ? 6 : 14))
    }

    private struct QuickActionItem: Identifiable {
        let id: String
        let title: String
        let subtitle: String
        let icon: String
        var keys: String? = nil
        var enabled: Bool = true
        let run: () -> Void
    }

    private func go(_ section: AppSection) {
        dismiss()
        store.open(section)
    }

    private var quickActions: [QuickActionItem] {
        var all: [QuickActionItem] = [
            QuickActionItem(id: "new", title: String(localized: "New Session", bundle: .main), subtitle: String(localized: "Quick-start in any folder or worktree", bundle: .main), icon: "square.and.pencil", keys: "⌘N", enabled: store.canPerformMutatingActions) {
                dismiss()
                store.presentQuickStart()
            },
            QuickActionItem(id: "go-sessions", title: String(localized: "Go to Sessions", bundle: .main), subtitle: String(localized: "The session list", bundle: .main), icon: AppSection.sessions.systemImage, keys: "⌘0") { go(.sessions) },
            QuickActionItem(id: "go-activity", title: String(localized: "Go to Activity", bundle: .main), subtitle: String(localized: "Completions, alerts and errors", bundle: .main), icon: AppSection.activity.systemImage, keys: "⌘6") { go(.activity) },
            QuickActionItem(id: "go-history", title: String(localized: "Go to History", bundle: .main), subtitle: String(localized: "Search and resume CLI transcripts", bundle: .main), icon: AppSection.history.systemImage, keys: "⌘7") { go(.history) },
            QuickActionItem(id: "go-workspaces", title: String(localized: "Go to Workspaces", bundle: .main), subtitle: String(localized: "Folders, branches and files", bundle: .main), icon: AppSection.workspaces.systemImage, keys: "⌘8") { go(.workspaces) },
            QuickActionItem(id: "go-settings", title: String(localized: "Go to Settings", bundle: .main), subtitle: String(localized: "Spend, MCP, plugins, CLI tools, updates", bundle: .main), icon: AppSection.settings.systemImage, keys: "⌘9") { go(.settings) },
            QuickActionItem(id: "switch-host", title: String(localized: "Switch Host", bundle: .main), subtitle: store.activeHost?.name ?? String(localized: "Pick a companion host", bundle: .main), icon: "desktopcomputer", keys: "⇧⌘H") {
                dismiss()
                store.isHostSwitcherPresented = true
            },
            QuickActionItem(id: "add-host", title: String(localized: "Add Companion Host", bundle: .main), subtitle: String(localized: "Connect another Tailscale machine or scan QR", bundle: .main), icon: "plus.circle") {
                dismiss()
                store.isAddHostPresented = true
            },
            QuickActionItem(id: "sync", title: String(localized: "Sync Now", bundle: .main), subtitle: String(localized: "Fetch the latest state from the PC", bundle: .main), icon: "arrow.clockwise", keys: "⌘R") {
                dismiss()
                Task { await store.forceSync() }
            },
            QuickActionItem(id: "density", title: store.density == .compact ? String(localized: "Use Comfortable Density", bundle: .main) : String(localized: "Use Compact Density", bundle: .main), subtitle: String(localized: "Row and transcript spacing", bundle: .main), icon: store.density.toggled.systemImage, keys: "⇧⌘D") {
                store.toggleDensity()
            },
            QuickActionItem(id: "theme-cycle", title: String(localized: "Next Theme", bundle: .main), subtitle: String(localized: "Now \(store.themePreference.label)", bundle: .main), icon: "circle.lefthalf.filled") {
                store.cycleTheme()
            },
            QuickActionItem(id: "shortcuts", title: String(localized: "Keyboard Shortcuts", bundle: .main), subtitle: String(localized: "Every hardware keyboard binding", bundle: .main), icon: "keyboard", keys: "⌘/") {
                dismiss()
                store.isShortcutsPresented = true
            },
        ]
        for theme in ThemePreference.allCases where theme != store.themePreference {
            all.append(QuickActionItem(id: "theme-\(theme.rawValue)", title: String(localized: "Theme: \(theme.label)", bundle: .main), subtitle: String(localized: "Switch the app's colors", bundle: .main), icon: "paintpalette") {
                store.themePreference = theme
            })
        }
        if let session = store.selectedSession {
            if session.isWorking {
                all.insert(QuickActionItem(id: "stop", title: String(localized: "Stop the Active Turn", bundle: .main), subtitle: session.title, icon: "stop.circle", keys: "⌘.", enabled: store.canPerformMutatingActions) {
                    dismiss()
                    store.notificationManager.triggerHaptic(.warning)
                    Task { await store.abortActiveSession() }
                }, at: 1)
            }
            all.append(QuickActionItem(id: "changes", title: String(localized: "Active Session Diffs", bundle: .main), subtitle: session.title, icon: "doc.text.magnifyingglass", keys: "⌘2") {
                dismiss()
                Task { await store.selectSession(session.id, tab: .changes, openDetail: true) }
            })
            all.append(QuickActionItem(id: "screen", title: String(localized: "Screen & Terminal", bundle: .main), subtitle: session.title, icon: "terminal", keys: "⌘5") {
                dismiss()
                Task { await store.selectSession(session.id, tab: .screen, openDetail: true) }
            })
        }
        let q = normalizedQuery
        guard !q.isEmpty else { return all }
        return all.filter { $0.title.lowercased().contains(q) || $0.subtitle.lowercased().contains(q) }
    }

    private func sectionHeader(_ title: String) -> some View {
        OMPSectionHeader(title)
    }

    public var body: some View {
        NavigationStack {
            List {
                if !isCommandMode {
                    entitySections
                }

                if !quickActions.isEmpty {
                    Section {
                        ForEach(quickActions) { act in
                            Button(action: act.run) {
                                HStack(spacing: OMPSpace.md) {
                                    Image(systemName: act.icon)
                                        .font(OMPFont.body)
                                        .foregroundStyle(palette.muted)
                                        .frame(width: 22)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                        Text(act.title)
                                            .font(OMPFont.rowTitle)
                                            .foregroundStyle(palette.foreground)
                                        Text(act.subtitle)
                                            .font(OMPFont.micro)
                                            .foregroundStyle(palette.muted)
                                            .lineLimit(1)
                                    }
                                    Spacer(minLength: OMPSpace.sm)
                                    if let keys = act.keys {
                                        Text(keys)
                                            .font(OMPFont.monoMicro)
                                            .foregroundStyle(palette.muted)
                                            .padding(.horizontal, OMPSpace.xs)
                                            .padding(.vertical, 1)
                                            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.xs, style: .continuous))
                                            .accessibilityLabel(Text("Shortcut \(keys)"))
                                    }
                                }
                                .frame(minHeight: 36)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(!act.enabled)
                            .opacity(act.enabled ? 1 : 0.45)
                            .ompListRow(palette, density: density)
                        }
                    } header: {
                        sectionHeader(String(localized: "Commands", bundle: .main))
                    }
                }

                if isCommandMode && quickActions.isEmpty {
                    Text("No matching commands")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .listRowBackground(Color.clear)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Jump anywhere, or type > for commands")
            .navigationTitle("Command Palette")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task {
                if let sid = store.selectedSessionID,
                   store.cachedDiffsBySession[sid] == nil,
                   let client = store.activeClient,
                   let diff = try? await client.fetchChangesWorktree(sessionId: sid) {
                    store.cacheWorktreeDiff(diff, for: sid)
                }
            }
        }
    }

    @ViewBuilder
    private var entitySections: some View {
        if !matchedSessions.isEmpty {
            Section {
                ForEach(matchedSessions) { session in
                    Button {
                        dismiss()
                        Task { await store.selectSession(session.id, tab: .chat, openDetail: true) }
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            SessionGlanceIndicator(SessionGlance.of(session))
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(session.title)
                                    .font(OMPFont.rowTitle)
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(1)
                                HStack(spacing: OMPSpace.sm) {
                                    Text(URL(fileURLWithPath: session.cwd).lastPathComponent)
                                        .font(OMPFont.micro)
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                    if let branch = session.branch, !branch.isEmpty {
                                        Text(branch)
                                            .font(OMPFont.monoMicro)
                                            .foregroundStyle(palette.muted)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "Sessions", bundle: .main))
            }
        }

        if !matchedCommands.isEmpty {
            Section {
                ForEach(matchedCommands) { cmd in
                    Button {
                        dismiss()
                        if let sid = store.selectedSessionID {
                            Task {
                                guard let client = store.activeClient else { return }
                                do {
                                    let updated = try await client.sendSessionPrompt(sessionId: sid, type: "prompt", message: "/\(cmd.name)", control: true)
                                    store.integrateSession(updated, from: client)
                                    store.showToast(String(localized: "Ran /\(cmd.name)", bundle: .main))
                                } catch {
                                    store.showToast(error.localizedDescription, isError: true)
                                }
                            }
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text("/\(cmd.name)")
                                .font(OMPFont.mono.weight(.semibold))
                                .foregroundStyle(palette.foreground)
                            if let desc = cmd.description, !desc.isEmpty {
                                Text(desc)
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(2)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canPerformMutatingActions)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "Slash Commands (Active Session)", bundle: .main))
            }
        }

        if !matchedDiffs.isEmpty {
            Section {
                ForEach(matchedDiffs) { match in
                    Button {
                        dismiss()
                        Task { await store.selectSession(match.session.id, tab: .changes, openDetail: true) }
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            Text((match.file.op ?? "modify").prefix(1).uppercased())
                                .font(OMPFont.monoMicro.weight(.bold))
                                .foregroundStyle(palette.amber)
                                .frame(width: 16)
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(match.file.path)
                                    .font(OMPFont.mono)
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(1)
                                    .truncationMode(.head)
                                Text(match.session.title)
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "Changed Files & Diffs", bundle: .main))
            }
        }

        if !matchedProjects.isEmpty {
            Section {
                ForEach(matchedProjects) { project in
                    Button {
                        dismiss()
                        store.presentQuickStart(projectPath: project.path)
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            RoundedRectangle(cornerRadius: 2, style: .continuous)
                                .fill(Color.fromCSS(project.color))
                                .frame(width: 8, height: 8)
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(project.name)
                                    .font(OMPFont.rowTitle)
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(1)
                                Text(project.path)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            Spacer(minLength: OMPSpace.sm)
                            Text("New Session")
                                .font(OMPFont.micro.weight(.medium))
                                .foregroundStyle(palette.accent)
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canPerformMutatingActions)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "Workspaces", bundle: .main))
            }
        }

        if !matchedHosts.isEmpty {
            Section {
                ForEach(matchedHosts) { host in
                    Button {
                        dismiss()
                        Task { await store.selectHost(host.id) }
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            Image(systemName: "desktopcomputer")
                                .font(OMPFont.body)
                                .foregroundStyle(palette.muted)
                                .frame(width: 22)
                                .accessibilityHidden(true)
                            Text(host.name)
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                            Spacer(minLength: OMPSpace.sm)
                            if store.activeHost?.id == host.id {
                                Text("Active")
                                    .font(OMPFont.micro.weight(.semibold))
                                    .foregroundStyle(palette.accent)
                            } else {
                                Text(host.hostDisplay)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                            }
                        }
                        .frame(minHeight: 36)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "Companion Hosts", bundle: .main))
            }
        }

        if !matchedNativeHistory.isEmpty {
            Section {
                ForEach(matchedNativeHistory) { item in
                    Button {
                        dismiss()
                        store.selectedNativeSessionFile = item.file
                        store.open(.history)
                    } label: {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text(item.title ?? URL(fileURLWithPath: item.file).lastPathComponent)
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                            if let cwd = item.cwd {
                                Text(cwd)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .ompListRow(palette, density: density)
                }
            } header: {
                sectionHeader(String(localized: "OMP History", bundle: .main))
            }
        }
    }
}
