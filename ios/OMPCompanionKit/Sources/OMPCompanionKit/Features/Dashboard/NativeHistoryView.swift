import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct NativeHistoryView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.ompPresentation) private var presentation
    @Bindable var store: AppStore

    @State private var searchText: String = ""
    @State private var scope: HistoryScope = .history
    @State private var previewingItem: NativeSessionSummary?
    /// The session the preview resumed or took over, opened once the preview sheet has gone (its onDismiss).
    @State private var resumedSession: ResumedSession?
    /// Claude Code sessions open in a terminal (GET /api/claude-live), refreshed every 2 s while this list shows.
    @State private var liveSessions: [String: ClaudeLive] = [:]
    @State private var liveReady = false
    @State private var liveTag: String?
    /// OMP session files open in a terminal (GET /api/omp-live), by file, refreshed with them.
    @State private var ompLiveSessions: [String: ClaudeLive] = [:]
    @State private var ompLiveReady = false
    @State private var ompLiveTag: String?
    /// Antigravity CLI sessions (GET /api/agy-live) and Codex CLI threads (GET /api/codex-live) open in a terminal, by id.
    @State private var agyLiveSessions: [String: ClaudeLive] = [:]
    @State private var agyLiveReady = false
    @State private var agyLiveTag: String?
    @State private var codexLiveSessions: [String: ClaudeLive] = [:]
    @State private var codexLiveReady = false
    @State private var codexLiveTag: String?

    public init(store: AppStore) {
        self.store = store
    }

    private enum HistoryScope: String, CaseIterable, Identifiable {
        case history
        case archived

        var id: String { rawValue }

        var title: String {
            switch self {
            case .history: return String(localized: "History", bundle: .main)
            case .archived: return String(localized: "Archived", bundle: .main)
            }
        }
    }

    private var showArchivedOnly: Bool { scope == .archived }

    private var trimmedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var filteredSessions: [NativeSessionSummary] {
        let q = trimmedQuery
        let archivedSet = Set(store.snapshot.archived)
        return store.nativeSessions.filter { item in
            let isArch = archivedSet.contains(item.panelKey)
            if showArchivedOnly != isArch { return false }
            guard !q.isEmpty else { return true }
            return (item.title?.lowercased().contains(q) ?? false)
                || (item.cwd?.lowercased().contains(q) ?? false)
                || (item.preview?.lowercased().contains(q) ?? false)
                || (item.model?.lowercased().contains(q) ?? false)
        }
    }

    private var archivedCount: Int {
        let archivedSet = Set(store.snapshot.archived)
        return store.nativeSessions.reduce(0) { $0 + (archivedSet.contains($1.panelKey) ? 1 : 0) }
    }

    public var body: some View {
        NavigationStack {
            let sessions = filteredSessions
            let pinnedSet = Set(store.snapshot.pinned)
            let pinnedHistory = sessions.filter { pinnedSet.contains($0.panelKey) }
            let regularHistory = sessions.filter { !pinnedSet.contains($0.panelKey) }
            let managed = Dictionary(store.snapshot.sessions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

            List {
                if store.isLoadingNativeSessions && store.nativeSessions.isEmpty {
                    SkeletonListPlaceholder(count: 6)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: OMPSpace.sm, leading: OMPSpace.md, bottom: OMPSpace.sm, trailing: OMPSpace.md))
                } else if let error = store.nativeSessionsError, store.nativeSessions.isEmpty {
                    stateRow(
                        OMPEmptyStateView(
                            systemImage: "exclamationmark.triangle",
                            title: String(localized: "Could not load history", bundle: .main),
                            message: error,
                            actionTitle: String(localized: "Retry", bundle: .main)
                        ) {
                            Task { await store.refreshNativeSessions(force: true) }
                        }
                    )
                } else if store.nativeSessions.isEmpty && store.isOfflineReadOnly {
                    stateRow(
                        OMPEmptyStateView(
                            systemImage: "wifi.slash",
                            title: String(localized: "Offline", bundle: .main),
                            message: String(localized: "Session history loads once the host is reachable again.", bundle: .main)
                        )
                    )
                } else if sessions.isEmpty {
                    if !trimmedQuery.isEmpty {
                        stateRow(
                            OMPEmptyStateView(
                                systemImage: "magnifyingglass",
                                title: String(localized: "No matches", bundle: .main),
                                message: String(localized: "No transcript matches “\(searchText)”.", bundle: .main)
                            )
                        )
                    } else {
                        stateRow(
                            OMPEmptyStateView(
                                systemImage: showArchivedOnly ? "archivebox" : "clock.arrow.circlepath",
                                title: showArchivedOnly ? String(localized: "No archived history", bundle: .main) : String(localized: "No OMP sessions found", bundle: .main),
                                message: store.nativeSessionsDir.map { String(localized: "Checked \($0)", bundle: .main) } ?? String(localized: "OMP CLI session transcripts on this host will appear here.", bundle: .main)
                            )
                        )
                    }
                } else {
                    if let error = store.nativeSessionsError {
                        refreshErrorRow(error)
                    }

                    if !pinnedHistory.isEmpty {
                        Section {
                            ForEach(pinnedHistory) { item in
                                historyRow(item, pinned: true, managed: managed)
                            }
                        } header: {
                            OMPSectionHeader(String(localized: "Pinned", bundle: .main), count: pinnedHistory.count)
                        }
                    }

                    Section {
                        ForEach(regularHistory) { item in
                            historyRow(item, pinned: false, managed: managed)
                        }
                    } header: {
                        OMPSectionHeader(
                            pinnedHistory.isEmpty ? String(localized: "Recent transcripts", bundle: .main) : String(localized: "All transcripts", bundle: .main),
                            count: regularHistory.count
                        )
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    SyncStatusStrip(store: store)
                    OMPSegmentedControl(
                        HistoryScope.allCases,
                        selection: $scope,
                        title: { $0.title },
                        count: { $0 == .archived ? archivedCount : nil }
                    )
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.xs)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .background(palette.background)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(palette.border).frame(height: 1 / 3)
                }
            }
            .searchable(text: $searchText, prompt: Text("Filter by title, folder, model or prompt"))
            .refreshable {
                await store.refreshNativeSessions(force: true)
            }
            .navigationTitle("History")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if presentation == .sheet {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { dismiss() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await store.refreshNativeSessions(force: true) }
                    } label: {
                        if store.isLoadingNativeSessions {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Refresh session history")
                }
            }
            .task {
                await store.refreshNativeSessions()
                openRequestedPreview()
            }
            .task {
                // Cancelled with the view: polls only while the history shows.
                while !Task.isCancelled {
                    await refreshLive()
                    try? await Task.sleep(for: .seconds(2))
                }
            }
            .onChange(of: store.selectedNativeSessionFile) { _, file in
                // Another screen asked for a transcript while this list is already on screen (the History tab or the
                // iPad content column): open it, reading the list again first when it does not hold that file yet.
                guard file != nil else { return }
                if !openRequestedPreview() {
                    Task {
                        await store.refreshNativeSessions(force: true)
                        openRequestedPreview()
                    }
                }
            }
            .sheet(item: $previewingItem, onDismiss: {
                if store.searchTarget?.file != nil { store.searchTarget = nil }
                // Opened only now the preview is gone: switching tab and pushing the session while the sheet was still
                // going away left the phone on an empty screen with just the session's title.
                if let resumed = resumedSession {
                    resumedSession = nil
                    // From another host's reply (the host changed meanwhile): nothing of it to open here.
                    if resumed.hostID == store.activeHost?.id {
                        if presentation == .sheet { dismiss() }
                        // A phone switches to the Sessions tab and pushes it there; the iPad shows it in the detail column.
                        Task { await store.openSession(resumed.session, tab: .chat) }
                    }
                }
                // Picks up a title, size or pin change made while the preview was open.
                Task { await store.refreshNativeSessions() }
            }) { item in
                NativeSessionPreviewSheet(store: store, summary: item, live: liveOf(item), onLiveChanged: { Task { liveTag = nil; ompLiveTag = nil; agyLiveTag = nil; codexLiveTag = nil; await refreshLive() } }) { resumed in
                    // The sheet dismisses itself; the session opens in onDismiss above.
                    resumedSession = ResumedSession(session: resumed, hostID: store.activeHost?.id)
                }
            }
        }
    }

    private func stateRow<Content: View>(_ content: Content) -> some View {
        content
            .frame(maxWidth: .infinity)
            .padding(.top, OMPSpace.xl)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    /// The list still shows its last rows; the last refresh failed.
    private func refreshErrorRow(_ error: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.amber)
                .accessibilityHidden(true)
            Text(error)
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Retry") {
                Task { await store.refreshNativeSessions(force: true) }
            }
            .font(OMPFont.meta.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(palette.accent)
            .frame(minHeight: 44)
        }
        .listRowBackground(palette.amberSoft)
        .listRowInsets(density.listRowInsets)
        .listRowSeparator(.hidden)
    }

    /// The terminal state of a row: the live poll once it answered, the list row's own until then. Claude Code, Antigravity
    /// CLI and Codex CLI rows by session id, OMP rows by file (in any case: Windows paths are case-blind).
    private func liveOf(_ item: NativeSessionSummary) -> ClaudeLive? {
        if item.isCodex {
            guard codexLiveReady else { return item.live }
            return item.sessionUUID.flatMap { codexLiveSessions[$0.lowercased()] ?? codexLiveSessions[$0] }
        }
        if item.isAgy {
            guard agyLiveReady else { return item.live }
            return item.sessionUUID.flatMap { agyLiveSessions[$0] }
        }
        guard item.isClaude else {
            guard ompLiveReady else { return item.live }
            if let exact = ompLiveSessions[item.file] { return exact }
            let key = item.file.lowercased()
            return ompLiveSessions.first(where: { $0.key.lowercased() == key })?.value
        }
        guard liveReady else { return item.live }
        return item.sessionUUID.flatMap { liveSessions[$0] }
    }

    /// The row's leading glyph: the open panel session's state, else what a terminal is doing with it, else history.
    private func glance(for item: NativeSessionSummary, live: ClaudeLive?, managed: [String: SessionSummary]) -> SessionGlance {
        if let id = item.managedId, let session = managed[id] {
            return SessionGlance.of(session)
        }
        if let live {
            if live.pendingTool != nil { return .waiting }
            if live.isBusy { return .running }
            return .idle
        }
        return .history
    }

    private func refreshLive() async {
        guard let client = store.activeClient else { return }
        do {
            switch try await client.claudeLive(etag: liveTag) {
            case .notModified: break
            case .updated(let value, let etag):
                let wasBusy = Set(liveSessions.filter { $0.value.isBusy }.keys)
                let ended = wasBusy.filter { liveSessions[$0] != nil && value.sessions[$0]?.isBusy != true }
                liveSessions = value.sessions
                liveTag = etag
                liveReady = true
                if !ended.isEmpty {
                    // A terminal turn ended: the rows' sizes and times changed too.
                    await store.refreshNativeSessions(force: true)
                }
            }
        } catch {
            // Offline or an older companion: keep the last state (the badges dim with the rest of the app).
        }
        do {
            switch try await client.ompLive(etag: ompLiveTag) {
            case .notModified: break
            case .updated(let value, let etag):
                let wasBusy = Set(ompLiveSessions.filter { $0.value.isBusy }.keys)
                let ended = wasBusy.filter { value.sessions[$0]?.isBusy != true }
                ompLiveSessions = value.sessions
                ompLiveTag = etag
                ompLiveReady = true
                if !ended.isEmpty {
                    await store.refreshNativeSessions(force: true)
                }
            }
        } catch {
            // An older companion has no /api/omp-live: OMP rows keep the list's own state.
        }
        do {
            switch try await client.agyLive(etag: agyLiveTag) {
            case .notModified: break
            case .updated(let value, let etag):
                let ended = Set(agyLiveSessions.filter { $0.value.isBusy }.keys).filter { value.sessions[$0]?.isBusy != true }
                agyLiveSessions = value.sessions
                agyLiveTag = etag
                agyLiveReady = true
                if !ended.isEmpty { await store.refreshNativeSessions(force: true) }
            }
        } catch {
            // No Antigravity CLI on the PC, or an older companion: its rows keep the list's own state.
        }
        do {
            switch try await client.codexLive(etag: codexLiveTag) {
            case .notModified: break
            case .updated(let value, let etag):
                let ended = Set(codexLiveSessions.filter { $0.value.isBusy }.keys).filter { value.sessions[$0]?.isBusy != true }
                codexLiveSessions = value.sessions
                codexLiveTag = etag
                codexLiveReady = true
                if !ended.isEmpty { await store.refreshNativeSessions(force: true) }
            }
        } catch {
            // No Codex CLI on the PC, or an older companion: its rows keep the list's own state.
        }
    }

    /// Opens the preview another screen asked for (`selectedNativeSessionFile`), once the list holds that file.
    /// Returns whether it opened one.
    @discardableResult
    private func openRequestedPreview() -> Bool {
        guard let file = store.selectedNativeSessionFile,
              let match = store.nativeSessions.first(where: { $0.file == file }) else { return false }
        store.selectedNativeSessionFile = nil
        previewingItem = match
        return true
    }

    private func rowTitle(_ item: NativeSessionSummary) -> String {
        if let title = item.title, !title.isEmpty { return title }
        return item.preview ?? URL(fileURLWithPath: item.file).lastPathComponent
    }

    @ViewBuilder
    private func historyRow(_ item: NativeSessionSummary, pinned: Bool, managed: [String: SessionSummary]) -> some View {
        let live = liveOf(item)
        let title = rowTitle(item)
        let hasTags = live != nil || item.isClaude || item.isAgy || item.isCodex || item.parent != nil || item.managedId != nil

        Button {
            previewingItem = item
        } label: {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                SessionGlanceIndicator(glance(for: item, live: live, managed: managed))
                    .padding(.top, 1)

                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    HStack(alignment: .firstTextBaseline, spacing: OMPSpace.xs) {
                        if pinned {
                            Image(systemName: "pin.fill")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.accent)
                                .accessibilityLabel("Pinned")
                        }
                        Text(title)
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(density.rowTitleLineLimit)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(CompanionFormatters.relativeDate(item.updatedAt))
                            .font(OMPFont.micro)
                            .monospacedDigit()
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .fixedSize()
                    }

                    if density.showsRowPreview, let preview = item.preview, !preview.isEmpty, preview != title {
                        Text(preview)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .lineLimit(2)
                    }

                    HStack(spacing: OMPSpace.sm) {
                        if let cwd = item.cwd, !cwd.isEmpty {
                            Label {
                                Text(URL(fileURLWithPath: cwd).lastPathComponent)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            } icon: {
                                Image(systemName: "folder")
                            }
                            .labelStyle(CompactMetaLabelStyle())
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                        }
                        if let model = item.model, !model.isEmpty {
                            OMPTag(model, monospaced: true)
                                .layoutPriority(-1)
                        }
                    }

                    if hasTags {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: OMPSpace.xs) {
                                if let live { ClaudeLiveBadge(live: live) }
                                rowTags(item)
                            }
                            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                if let live { ClaudeLiveBadge(live: live) }
                                HStack(spacing: OMPSpace.xs) { rowTags(item) }
                            }
                        }
                    }
                }
            }
            .padding(.vertical, density.rowVerticalPadding)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .ompListRow(palette, density: density)
        .accessibilityHint("Opens the transcript preview")
        .contextMenu {
            Button {
                previewingItem = item
            } label: {
                Label("Open preview", systemImage: "text.bubble")
            }
            Button {
                Task { await togglePin(item) }
            } label: {
                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
            }
            Button {
                Task { await toggleArchive(item, title: title) }
            } label: {
                Label(showArchivedOnly ? "Restore" : "Archive", systemImage: showArchivedOnly ? "tray.and.arrow.up" : "archivebox")
            }
            if let cwd = item.cwd, !cwd.isEmpty {
                Button {
                    copy(cwd)
                } label: {
                    Label("Copy folder path", systemImage: "doc.on.doc")
                }
            }
            if item.isCodex, let thread = item.sessionUUID {
                Button {
                    copy(CodexCLI.resumeCommand(cwd: item.cwd, threadId: thread))
                } label: {
                    Label("Copy terminal resume command", systemImage: "terminal")
                }
                Button {
                    Task { await importCodex(item) }
                } label: {
                    Label("Import into OMP History", systemImage: "square.and.arrow.down")
                }
                .disabled(!store.canPerformMutatingActions)
            }
        } preview: {
            historyContextPreview(item, title: title)
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                Task { await togglePin(item) }
            } label: {
                Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
            }
            .tint(palette.accent)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button {
                Task { await toggleArchive(item, title: title) }
            } label: {
                Label(showArchivedOnly ? "Restore" : "Archive", systemImage: showArchivedOnly ? "tray.and.arrow.up" : "archivebox")
            }
            .tint(palette.amber)
        }
    }

    @ViewBuilder
    private func rowTags(_ item: NativeSessionSummary) -> some View {
        if item.isClaude {
            OMPTag(String(localized: "Claude Code", bundle: .main), tint: palette.accent)
        } else if item.isAgy {
            OMPTag(String(localized: "Antigravity CLI", bundle: .main), tint: palette.accent)
        } else if item.isCodex {
            OMPTag(String(localized: "Codex CLI", bundle: .main), tint: palette.accent)
        }
        if item.parent != nil {
            OMPTag(String(localized: "Fork", bundle: .main), systemImage: "tuningfork", tint: palette.violet)
        }
        if item.managedId != nil {
            OMPTag(String(localized: "Open", bundle: .main), tint: palette.green)
        }
    }

    /// The long-press preview: the full title, folder and model a compact row truncates.
    private func historyContextPreview(_ item: NativeSessionSummary, title: String) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            Text(title)
                .font(OMPFont.title)
                .foregroundStyle(palette.foreground)
                .fixedSize(horizontal: false, vertical: true)
            if let cwd = item.cwd, !cwd.isEmpty {
                Label(cwd, systemImage: "folder")
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: OMPSpace.sm) {
                if let model = item.model, !model.isEmpty {
                    OMPTag(model, monospaced: true)
                }
                Text(CompanionFormatters.relativeDate(item.updatedAt))
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                if let size = item.size {
                    Text(CompanionFormatters.formatBytes(Int64(size)))
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                }
            }
            if let preview = item.preview, !preview.isEmpty, preview != title {
                Text(preview)
                    .font(OMPFont.body)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(8)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(OMPSpace.lg)
        .frame(width: 320, alignment: .leading)
        .background(palette.surface)
    }

    /// Imports a Codex thread into OMP's own history (OMP's --from-codex importer), then opens the OMP copy's preview.
    private func importCodex(_ item: NativeSessionSummary) async {
        guard let client = store.activeClient else { return }
        do {
            let file = try await client.importCodexSession(file: item.file)
            await store.refreshNativeSessions(force: true)
            store.notificationManager.triggerHaptic(.success)
            if let match = store.nativeSessions.first(where: { $0.file == file }) { previewingItem = match }
        } catch {
            store.notificationManager.triggerHaptic(.error)
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func copy(_ value: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = value
        store.showToast(String(localized: "Copied path", bundle: .main))
        #endif
    }

    private func togglePin(_ item: NativeSessionSummary) async {
        await store.setPinned(key: item.panelKey, pinned: !store.snapshot.pinned.contains(item.panelKey))
    }

    private func toggleArchive(_ item: NativeSessionSummary, title: String) async {
        await store.setArchivedWithUndo(key: item.panelKey, archived: !store.snapshot.archived.contains(item.panelKey), title: title)
    }
}

/// A session the preview opened in the panel, with the host whose companion answered.
private struct ResumedSession {
    let session: SessionSummary
    let hostID: UUID?
}

/// An icon and text a little closer together than the system label, for meta lines.
private struct CompactMetaLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon
                .imageScale(.small)
                .accessibilityHidden(true)
            configuration.title
        }
    }
}

private struct NativeSessionPreviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    let summary: NativeSessionSummary
    /// Open in a terminal (any engine): read-only, with Take over in place of Resume.
    var live: ClaudeLive? = nil
    var onLiveChanged: () -> Void = {}
    let onResumed: (SessionSummary) -> Void

    @State private var showTakeover = false
    @State private var isTakingOver = false
    @State private var takeoverNote: String?

    @State private var preview: NativeSessionPreview?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var followUpMessage: String = ""
    @State private var selectedModel: String = ""
    @State private var selectedThinking: String = ""
    @State private var advisorEnabled = false
    @State private var launchOptions: SessionLaunchOptions?
    @State private var showLaunchOptions = false
    @State private var isResuming = false
    /// Resumed or taken over: the sheet is going away and the session opens after it.
    @State private var hasOpened = false
    @State private var lightboxImage: LightboxImagePayload?

    var body: some View {
        NavigationStack {
            Group {
                if let hit = store.searchTarget, hit.file == summary.file {
                    MessageContextView(store: store, hit: hit) { previewMessageCard($0) }
                        .id(hit)
                } else {
                    previewScrollView
                }
            }
            .background(palette.background)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    Rectangle().fill(palette.border).frame(height: 1 / 3)
                    if let live {
                        liveBar(live)
                    } else {
                        resumeBar
                    }
                }
            }
            .navigationTitle("Session preview")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task(id: summary.file) {
                // A Codex thread's resume menus list the models and efforts Codex offers.
                if summary.isCodex, store.codexStatus == nil { await store.refreshCodexStatus() }
                await loadPreview()
            }
            .task(id: live != nil) {
                // While a terminal has it, its transcript grows: reload every 2 s (and once more after it lets go).
                guard live != nil else { return }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled else { return }
                    await loadPreview(fresh: true)
                }
            }
            .confirmationDialog("Take Over from the Terminal", isPresented: $showTakeover, titleVisibility: .visible) {
                if let live {
                    CliTakeover.buttons(for: live) { when in Task { await takeover(when: when) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                if let live { Text(CliTakeover.message(for: live)) }
            }
            .imageLightbox(item: $lightboxImage, store: store)
            .sheet(isPresented: $showLaunchOptions) {
                LaunchOptionsSheet(
                    title: "Resume Launch Options",
                    applyButtonTitle: "Apply",
                    initial: launchOptions,
                    availableModels: store.availableModels
                ) { next in
                    launchOptions = next
                    return true
                }
            }
        }
    }

    private var previewScrollView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: density.transcriptSpacing) {
                headerCard

                if let errorMessage {
                    Label {
                        Text(errorMessage)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                    }
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(density.cardPadding)
                    .background(palette.redSoft, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                }

                if isLoading && preview == nil {
                    SkeletonListPlaceholder(count: 4)
                } else if let preview {
                    if preview.messages.isEmpty {
                        OMPEmptyStateView(
                            systemImage: "text.bubble",
                            title: String(localized: "Empty transcript", bundle: .main),
                            message: String(localized: "Resume this session below to send a prompt.", bundle: .main)
                        )
                    } else {
                        LazyVStack(alignment: .leading, spacing: density.transcriptSpacing) {
                            ForEach(preview.messages) { msg in
                                previewMessageCard(msg)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.md)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private var headerTitle: String {
        preview?.title ?? summary.title ?? (summary.isClaude ? String(localized: "Claude Code session", bundle: .main) : summary.isAgy ? String(localized: "Antigravity CLI session", bundle: .main) : summary.isCodex ? String(localized: "Codex CLI session", bundle: .main) : String(localized: "OMP session", bundle: .main))
    }

    private var headerCard: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            Text(headerTitle)
                .font(OMPFont.title)
                .foregroundStyle(palette.foreground)
                .fixedSize(horizontal: false, vertical: true)
            if let cwd = preview?.cwd ?? summary.cwd {
                Text(cwd)
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .ompFullValue(cwd, title: String(localized: "Folder", bundle: .main))
            }
            HStack(spacing: OMPSpace.sm) {
                if let model = preview?.model ?? summary.model {
                    OMPTag(model, tint: palette.accent, monospaced: true)
                        .ompFullValue(model, title: String(localized: "Model", bundle: .main))
                        .layoutPriority(-1)
                }
                if let tokens = preview?.contextTokens {
                    Text("\(CompanionFormatters.formatTokens(tokens)) ctx")
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .fixedSize()
                }
                if let size = summary.size {
                    Text(CompanionFormatters.formatBytes(Int64(size)))
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .fixedSize()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
    }

    private func roleLabel(_ role: MessageRole) -> String {
        switch role {
        case .user: return String(localized: "User", bundle: .main)
        case .assistant: return String(localized: "Assistant", bundle: .main)
        case .system: return String(localized: "System", bundle: .main)
        case .thinking: return String(localized: "Thinking", bundle: .main)
        case .tool: return String(localized: "Tool", bundle: .main)
        case .advisor: return String(localized: "Advisor", bundle: .main)
        case .advisorUpdate: return String(localized: "Advisor update", bundle: .main)
        case .liveUser: return String(localized: "You · live", bundle: .main)
        case .liveAssistant: return String(localized: "Live voice", bundle: .main)
        case .liveDelegation: return String(localized: "Delegated to agent", bundle: .main)
        }
    }

    @ViewBuilder
    private func previewMessageCard(_ msg: TranscriptMessage) -> some View {
        switch msg.role {
        case .tool:
            ToolExecutionCard(
                store: store,
                sessionCwd: preview?.cwd ?? summary.cwd ?? "",
                message: msg,
                onTapImage: { payload in presentLightbox(payload, in: $lightboxImage) }
            )
        case .thinking:
            ThinkingTraceCard(message: msg)
        default:
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                HStack(spacing: OMPSpace.sm) {
                    Text(roleLabel(msg.role))
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(msg.role == .user ? palette.accent : palette.muted)
                    Spacer(minLength: 0)
                    if let at = msg.at {
                        Text(CompanionFormatters.relativeDate(at))
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                    }
                }
                .accessibilityElement(children: .combine)
                if msg.role == .user, !(msg.imagePreview ?? []).isEmpty || !(msg.images ?? []).isEmpty {
                    MessageImageStrip(store: store, previews: msg.imagePreview ?? [], refs: msg.images ?? []) { payload in
                        presentLightbox(payload, in: $lightboxImage)
                    }
                }
                if msg.role == .assistant || msg.role == .user {
                    MarkdownView(text: msg.text)
                } else {
                    Text(msg.text)
                        .font(OMPFont.body)
                        .foregroundStyle(palette.foreground)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
        }
    }

    /// Read-only while a terminal claude has the session: what it does there, and Take over.
    private func liveBar(_ live: ClaudeLive) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            ClaudeLiveBadge(live: live)
            Text(CliTakeover.lockText(for: live))
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if live.takeoverQueued {
                Text("Takes over here once its turn ends.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let err = live.takeoverError {
                Text("Takeover failed: \(err)")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let takeoverNote {
                Text(takeoverNote)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    cancelTakeoverButton(live)
                    Spacer(minLength: 0)
                    takeOverButton(live)
                }
                VStack(alignment: .trailing, spacing: OMPSpace.sm) {
                    takeOverButton(live)
                    cancelTakeoverButton(live)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(OMPSpace.md)
        .background(palette.surface)
    }

    @ViewBuilder
    private func cancelTakeoverButton(_ live: ClaudeLive) -> some View {
        if live.takeoverQueued || live.takeoverError != nil {
            Button("Cancel Takeover") { Task { await cancelTakeover() } }
                .buttonStyle(.bordered)
                .tint(palette.muted)
                .frame(minHeight: 44)
        }
    }

    private func takeOverButton(_ live: ClaudeLive) -> some View {
        Button {
            showTakeover = true
        } label: {
            Group {
                if isTakingOver {
                    ProgressView().controlSize(.small).tint(palette.accentForeground)
                } else {
                    Label("Take Over", systemImage: "arrow.left.arrow.right")
                }
            }
            .foregroundStyle(palette.accentForeground)
        }
        .buttonStyle(.borderedProminent)
        .tint(palette.accent)
        .frame(minHeight: 44)
        .disabled(hasOpened || isTakingOver || live.takeover == "running" || !store.canPerformMutatingActions)
        .accessibilityHint(live.hasNoProcess
            ? String(localized: "Opens the session here", bundle: .main)
            : live.isOmp
                ? String(localized: "Closes OMP in the terminal and continues the session here", bundle: .main)
                : String(localized: "Closes \(live.engineName) in the terminal and continues the session here", bundle: .main))
    }

    private func takeover(when: String) async {
        guard !hasOpened, !isTakingOver, !isResuming, let client = store.activeClient else { return }
        let hostID = store.activeHost?.id
        isTakingOver = true
        errorMessage = nil
        defer { isTakingOver = false }
        do {
            let r = summary.isClaude
                ? try await client.takeover(file: summary.file, when: when)
                : summary.isAgy
                ? try await client.agyTakeover(agySessionId: summary.sessionUUID ?? summary.file, when: when)
                : summary.isCodex
                ? try await client.codexTakeover(codexThreadId: summary.sessionUUID ?? summary.file, when: when)
                : try await client.ompTakeover(file: summary.file, when: when, pid: live?.isUncertain == true ? live?.pid : nil)
            if r.pending {
                takeoverNote = summary.isClaude
                    ? String(localized: "Takes over when Claude Code finishes its turn in the terminal.", bundle: .main)
                    : summary.isAgy
                    ? String(localized: "Takes over when Antigravity CLI finishes its turn in the terminal.", bundle: .main)
                    : summary.isCodex
                    ? String(localized: "Takes over when Codex CLI finishes its turn in the terminal.", bundle: .main)
                    : String(localized: "Takes over when OMP finishes its turn in the terminal.", bundle: .main)
                onLiveChanged()
            } else if let session = r.session {
                // The host was switched while the takeover ran: its session belongs to the other host's list.
                guard store.activeHost?.id == hostID else { return }
                hasOpened = true
                store.integrateSession(session, from: client)
                store.notificationManager.triggerHaptic(.success)
                onLiveChanged()
                onResumed(session)
                dismiss()
            }
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func cancelTakeover() async {
        guard let client = store.activeClient else { return }
        do {
            if summary.isClaude {
                try await client.cancelTakeover(file: summary.file)
            } else if summary.isAgy {
                try await client.cancelAgyTakeover(agySessionId: summary.sessionUUID ?? summary.file)
            } else if summary.isCodex {
                try await client.cancelCodexTakeover(codexThreadId: summary.sessionUUID ?? summary.file)
            } else {
                try await client.cancelOmpTakeover(file: summary.file)
            }
            takeoverNote = nil
            onLiveChanged()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // MARK: Resume bar

    private var claudeModelMenu: some View {
        Menu {
            Picker("Model", selection: $selectedModel) {
                Text("Keep Session Model").tag("")
                ForEach(ClaudeCode.models) { m in
                    Text(m.label).tag(m.id)
                }
            }
        } label: {
            Label(selectedModel.isEmpty ? String(localized: "Model", bundle: .main) : ClaudeCode.modelLabel(selectedModel), systemImage: "cpu")
                .font(OMPFont.meta)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var agyModelMenu: some View {
        let models = store.agyStatus?.models ?? AntigravityCLI.defaultModels
        return Menu {
            Picker("Model", selection: $selectedModel) {
                Text("Keep Session Model").tag("")
                ForEach(models) { m in
                    Text(m.label).tag(m.id)
                }
            }
        } label: {
            Label(selectedModel.isEmpty ? String(localized: "Model", bundle: .main) : AntigravityCLI.modelLabel(selectedModel, models: models), systemImage: "cpu")
                .font(OMPFont.meta)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var agyEffortMenu: some View {
        Menu {
            Picker("Effort", selection: $selectedThinking) {
                Text("Default").tag("")
                ForEach(AntigravityCLI.efforts, id: \.self) { level in
                    Text(level).tag(level)
                }
            }
        } label: {
            Label(selectedThinking.isEmpty ? String(localized: "Effort", bundle: .main) : selectedThinking, systemImage: "brain")
                .font(OMPFont.meta)
                .lineLimit(1)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }
    private var codexModelMenu: some View {
        let models = store.codexStatus?.models?.isEmpty == false ? store.codexStatus!.models! : CodexCLI.defaultModels
        return Menu {
            Picker("Model", selection: $selectedModel) {
                Text("Keep Session Model").tag("")
                ForEach(models) { m in
                    Text(verbatim: m.label).tag(m.id)
                }
            }
        } label: {
            Label(selectedModel.isEmpty ? String(localized: "Model", bundle: .main) : CodexCLI.modelLabel(selectedModel, models: models), systemImage: "cpu")
                .font(OMPFont.meta)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var codexEffortMenu: some View {
        let models = store.codexStatus?.models?.isEmpty == false ? store.codexStatus!.models! : CodexCLI.defaultModels
        return Menu {
            Picker("Effort", selection: $selectedThinking) {
                Text("Default").tag("")
                ForEach(CodexCLI.modelEfforts(selectedModel.isEmpty ? summary.model : selectedModel, models: models), id: \.self) { level in
                    Text(verbatim: level).tag(level)
                }
            }
        } label: {
            Label(selectedThinking.isEmpty ? String(localized: "Effort", bundle: .main) : selectedThinking, systemImage: "brain")
                .font(OMPFont.meta)
                .lineLimit(1)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var claudeEffortMenu: some View {
        Menu {
            Picker("Effort", selection: $selectedThinking) {
                Text("Default").tag("")
                ForEach(ClaudeCode.efforts, id: \.self) { level in
                    Text(level).tag(level)
                }
            }
        } label: {
            Label(selectedThinking.isEmpty ? String(localized: "Effort", bundle: .main) : selectedThinking, systemImage: "brain")
                .font(OMPFont.meta)
                .lineLimit(1)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var ompModelMenu: some View {
        Menu {
            Picker("Model Override", selection: $selectedModel) {
                Text("Keep Session Model").tag("")
                ForEach(store.availableModels) { m in
                    Text(m.selector).tag(m.selector)
                }
            }
        } label: {
            Label(selectedModel.isEmpty ? String(localized: "Model", bundle: .main) : selectedModel, systemImage: "cpu")
                .font(OMPFont.meta)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var ompThinkingMenu: some View {
        Menu {
            Picker("Thinking", selection: $selectedThinking) {
                Text("Default").tag("")
                ForEach(store.thinkingLevels, id: \.self) { level in
                    Text(level).tag(level)
                }
            }
        } label: {
            Label(selectedThinking.isEmpty ? String(localized: "Effort", bundle: .main) : selectedThinking, systemImage: "brain")
                .font(OMPFont.meta)
                .lineLimit(1)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var flagsButton: some View {
        Button {
            showLaunchOptions = true
        } label: {
            Label((launchOptions?.activeCount ?? 0) > 0 ? String(localized: "Flags \(launchOptions?.activeCount ?? 0)", bundle: .main) : String(localized: "Flags", bundle: .main), systemImage: "slider.horizontal.3")
                .font(OMPFont.meta)
                .lineLimit(1)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .tint(palette.muted)
        .frame(minHeight: 44)
    }

    private var advisorToggle: some View {
        Toggle(isOn: $advisorEnabled) {
            Text("Advisor")
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
        }
        .toggleStyle(.switch)
        .tint(palette.accent)
        .fixedSize()
        .frame(minHeight: 44)
    }

    @ViewBuilder
    private var optionsRow: some View {
        if summary.isClaude {
            // A Claude Code transcript resumes on Claude Code: its own models and effort, no OMP flags or advisor.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    claudeModelMenu
                    claudeEffortMenu
                    Spacer(minLength: 0)
                }
                VStack(alignment: .leading, spacing: 0) {
                    claudeModelMenu
                    claudeEffortMenu
                }
            }
        } else if summary.isAgy {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    agyModelMenu
                    agyEffortMenu
                    Spacer(minLength: 0)
                }
                VStack(alignment: .leading, spacing: 0) {
                    agyModelMenu
                    agyEffortMenu
                }
            }
        } else if summary.isCodex {
            // A Codex thread resumes on Codex CLI: its own models and efforts, no OMP flags or advisor.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    codexModelMenu
                    codexEffortMenu
                    Spacer(minLength: 0)
                }
                VStack(alignment: .leading, spacing: 0) {
                    codexModelMenu
                    codexEffortMenu
                }
            }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) {
                    ompModelMenu
                    ompThinkingMenu
                    flagsButton
                    Spacer(minLength: 0)
                    advisorToggle
                }
                VStack(alignment: .leading, spacing: 0) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: OMPSpace.sm) {
                            ompModelMenu
                            ompThinkingMenu
                            flagsButton
                        }
                    }
                    advisorToggle
                }
            }
        }
    }

    private var resumeBar: some View {
        VStack(spacing: OMPSpace.xs) {
            optionsRow

            HStack(alignment: .bottom, spacing: OMPSpace.sm) {
                TextField("Optional follow-up prompt on resume…", text: $followUpMessage, axis: .vertical)
                    .font(OMPFont.body)
                    .lineLimit(1...4)
                    .padding(.horizontal, OMPSpace.sm)
                    .padding(.vertical, OMPSpace.sm)
                    .frame(minHeight: 44)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))

                Button {
                    Task { await resumeNow() }
                } label: {
                    Group {
                        if isResuming {
                            ProgressView().controlSize(.small).tint(palette.accentForeground)
                        } else {
                            Label("Resume", systemImage: "play.fill")
                                .font(OMPFont.body.weight(.semibold))
                                .lineLimit(1)
                        }
                    }
                    .foregroundStyle(palette.accentForeground)
                    .padding(.horizontal, OMPSpace.md)
                    .frame(minHeight: 44)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .fixedSize()
                .disabled(hasOpened || isResuming || !store.canPerformMutatingActions)
                .opacity(hasOpened || isResuming || !store.canPerformMutatingActions ? 0.5 : 1)
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.sm)
        .background(palette.surface)
    }

    /// Loads this sheet's preview. The sheet's `.task(id:)` cancels it when the sheet closes or shows another file,
    /// and a reply for a file this sheet no longer shows is dropped, so a slow earlier request never lands on the
    /// next session's preview.
    private func loadPreview(fresh: Bool = false) async {
        let file = summary.file
        if !fresh, let cached = store.cachedNativePreview(file: file, updatedAt: summary.updatedAt) {
            preview = cached
            errorMessage = nil
            isLoading = false
        }
        guard let client = store.activeClient else {
            isLoading = false
            if preview == nil { errorMessage = "No companion host is selected." }
            return
        }
        if preview == nil { isLoading = true }
        do {
            let fresh: NativeSessionPreview
            if summary.isClaude {
                fresh = try await client.previewClaudeSession(file: file)
            } else if summary.isAgy {
                fresh = try await client.previewAgySession(id: summary.sessionUUID ?? file)
            } else if summary.isCodex {
                fresh = try await client.previewCodexSession(file: file)
            } else {
                fresh = try await client.previewOmpSession(file: file)
            }
            guard !Task.isCancelled, file == summary.file else { return }
            store.rememberNativePreview(fresh, file: file, updatedAt: summary.updatedAt)
            preview = fresh
            errorMessage = nil
        } catch {
            guard !Task.isCancelled, file == summary.file else { return }
            if let apiError = error as? CompanionAPIError, apiError.kind == .cancelled { return }
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }

    private func resumeNow() async {
        // One resume per preview: a second tap (or Take over) while the first runs or the sheet goes away opens nothing more.
        guard !hasOpened, !isResuming, !isTakingOver, let client = store.activeClient else { return }
        let hostID = store.activeHost?.id
        isResuming = true
        errorMessage = nil
        defer { isResuming = false }
        do {
            let trimmed = followUpMessage.trimmingCharacters(in: .whitespacesAndNewlines)
            let session: SessionSummary
            if summary.isClaude {
                session = try await client.resumeClaudeSession(
                    file: summary.file,
                    message: trimmed,
                    model: selectedModel.isEmpty ? nil : selectedModel,
                    thinking: selectedThinking.isEmpty ? nil : selectedThinking
                )
            } else if summary.isAgy {
                session = try await client.resumeAgySession(
                    id: summary.sessionUUID ?? summary.file,
                    message: trimmed,
                    model: selectedModel.isEmpty ? nil : selectedModel,
                    thinking: selectedThinking.isEmpty ? nil : selectedThinking
                )
            } else if summary.isCodex {
                session = try await client.resumeCodexSession(
                    threadId: summary.sessionUUID ?? summary.file,
                    file: summary.file,
                    message: trimmed,
                    model: selectedModel.isEmpty ? nil : selectedModel,
                    thinking: selectedThinking.isEmpty ? nil : selectedThinking
                )
            } else {
                session = try await client.resumeOmpSession(
                    file: summary.file,
                    message: trimmed,
                    model: selectedModel.isEmpty ? nil : selectedModel,
                    thinking: selectedThinking.isEmpty ? nil : selectedThinking,
                    advisor: advisorEnabled ? true : nil,
                    launch: launchOptions?.toDictionary()
                )
            }
            // The host was switched while the resume ran: its session belongs to the other host's list.
            guard store.activeHost?.id == hostID else { return }
            hasOpened = true
            // In the list before the sheet goes: the session's detail opens with it, the prompt sent here included.
            store.integrateSession(session, from: client)
            store.notificationManager.triggerHaptic(.success)
            onResumed(session)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }
}

/// "Working in a terminal" / "Open in a terminal" for a session a process outside the panel has open (Claude Code or OMP).
struct ClaudeLiveBadge: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let live: ClaudeLive
    @State private var pulse = false

    private var color: Color { live.pendingTool != nil ? palette.amber : live.isBusy ? palette.green : palette.muted }

    private var label: String {
        if live.takeover == "running" { return String(localized: "Taking over…", bundle: .main) }
        if let tool = live.pendingTool { return String(localized: "May be waiting for approval: \(tool)", bundle: .main) }
        if live.hasNoProcess { return String(localized: "Written just now", bundle: .main) }
        if live.takeoverQueued { return String(localized: "Working in a terminal · takeover queued", bundle: .main) }
        return live.isBusy ? String(localized: "Working in a terminal", bundle: .main) : String(localized: "Open in a terminal", bundle: .main)
    }

    var body: some View {
        HStack(spacing: OMPSpace.xs) {
            Circle()
                .fill(live.isBusy ? color : .clear)
                .overlay(Circle().stroke(color, lineWidth: 1.5))
                .frame(width: 7, height: 7)
                .opacity(live.isBusy && pulse && !reduceMotion ? 0.35 : 1)
                .accessibilityHidden(true)
            Text(label)
                .font(OMPFont.micro.weight(.semibold))
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .foregroundStyle(color)
        .padding(.horizontal, 5)
        .padding(.vertical, 1)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: OMPRadius.xs, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: "\(live.engineName): \(label)"))
        .onAppear {
            guard live.isBusy, !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) { pulse = true }
        }
    }
}
