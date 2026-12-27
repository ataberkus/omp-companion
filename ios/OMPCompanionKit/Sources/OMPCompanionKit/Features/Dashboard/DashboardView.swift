import SwiftUI

public struct DashboardView: View {
    @Environment(\.ompPalette) var palette
    @Environment(\.ompDensity) var density
    @Environment(\.horizontalSizeClass) var horizontalSizeClass
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    @Bindable var store: AppStore

    @AppStorage("omp-group-by") var groupByRaw: String = SidebarGroupBy.inbox.rawValue
    @AppStorage("omp-focus") var focusedWorkspaceNorm: String = ""
    /// Global engine filter, like the web sidebar's: "all", "omp" or "claude".
    @AppStorage("omp-engine-filter") var engineFilter: String = "all"
    /// The status filter, remembered across launches like the web's `omp-filter`.
    @AppStorage("omp-filter") var filterRaw: String = DashboardSessionFilter.all.rawValue
    /// The row at the top of the list when it was last left, restored on the next launch.
    @AppStorage("omp.dashboard.scrollAnchor") private var savedScrollAnchor: String = ""

    /// The inbox queue in focus. Not saved: each launch opens on the whole inbox, so no request starts out hidden.
    @State var inboxQueue: DashboardInboxQueue = .all
    @State var searchText: String = ""
    @State private var showMessageSearch = false
    @State private var messageSelection: MessageHit?
    @State var renamingSession: SessionSummary?
    @State var renameDraft: String = ""
    /// Delete Conversation waiting for its confirmation, with what the companion said it would remove and keep.
    @State var deleteRequest: DeleteConversationRequest?
    @State private var editingActiveHost: HostProfile?
    @State var expandedSubagentSessions: Set<String> = []
    @State var treeViewingSession: SessionSummary?
    @State var draggingGroupNormKey: String?
    @State var dropTargetGroupNormKey: String?
    @State var isDropTargetBottom = false
    @State var derivedCache = DashboardDerivedCache()
    @State var rowLimits: [String: Int] = [:]
    /// Sessions whose inbox row sent an answer, a retry or a completion that has not come back yet.
    @State var busySessionIDs: Set<String> = []
    @State var scrollMemory = DashboardScrollMemory()
    @State private var didRestoreScroll = false

    public init(store: AppStore) {
        self.store = store
    }

    var filter: DashboardSessionFilter {
        get { DashboardSessionFilter(rawValue: filterRaw) ?? .all }
        nonmutating set { filterRaw = newValue.rawValue }
    }

    private var isCompactWidth: Bool { horizontalSizeClass != .regular }
    /// The inbox starts sessions from its docked field; the grouped lists keep the floating button.
    private var showsNewSessionDock: Bool { groupBy == .inbox && !store.isReadOnlyDevice }
    private var showsNewSessionButton: Bool { isCompactWidth && groupBy != .inbox }

    public var body: some View {
        ScrollViewReader { proxy in
            List {
                if let migration = store.snapshot.migration, migration.done < migration.total || migration.damaged > 0 {
                    VStack(alignment: .leading, spacing: OMPSpace.xs) {
                        ProgressView(value: Double(migration.done), total: Double(max(1, migration.total))) {
                            Text("Importing conversations · \(migration.done) of \(migration.total)")
                        }
                        if migration.damaged > 0 {
                            Text("Could not read \(migration.damaged) transcripts. The original files are still on the host.")
                                .foregroundStyle(palette.amber)
                        }
                    }
                    .font(OMPFont.meta)
                }
                if let banner = fullBanner {
                    Section {
                        banner
                            .listRowInsets(EdgeInsets(top: OMPSpace.sm, leading: OMPSpace.md, bottom: OMPSpace.sm, trailing: OMPSpace.md))
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                    }
                }

                if store.isInitialLoading && store.snapshot.sessions.isEmpty {
                    Section {
                        SkeletonListPlaceholder(count: 7)
                            .listRowBackground(Color.clear)
                            .listRowInsets(EdgeInsets())
                            .listRowSeparator(.hidden)
                    }
                } else if isFailedWithoutData {
                    // The error banner above explains why the list is empty.
                    EmptyView()
                } else if groupBy == .inbox {
                    inboxList(inboxSections)
                } else if groupBy == .time {
                    timeGroupedSections(timeGroups)
                } else {
                    projectGroupedSections(groups: orderedProjectGroups, attention: attentionItems)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .scrollDismissesKeyboard(.interactively)
            .contentMargins(.bottom, showsNewSessionButton ? 76 : OMPSpace.lg, for: .scrollContent)
            .safeAreaInset(edge: .bottom, spacing: 0) { newSessionDock }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    SyncStatusStrip(store: store)
                    filterBar
                }
                .background(palette.background)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(palette.border).frame(height: 1)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if showsNewSessionButton {
                    newSessionButton
                }
            }
            .task(id: store.snapshot.sessions.isEmpty) {
                guard !didRestoreScroll, !store.snapshot.sessions.isEmpty else { return }
                didRestoreScroll = true
                let anchor = savedScrollAnchor
                guard !anchor.isEmpty else { return }
                // Let the first rows lay out before jumping.
                try? await Task.sleep(nanoseconds: 150_000_000)
                proxy.scrollTo(anchor, anchor: .top)
            }
        }
        .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Search sessions… (in:workspace)")
        .refreshable {
            await store.forceSync()
            await store.refreshNativeSessions(force: true)
            await store.probeAllHosts()
        }
        .navigationTitle("Sessions")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear(perform: saveScrollAnchor)
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { saveScrollAnchor() }
        }
        .task(id: reconcileTriggerKey) {
            guard draggingGroupNormKey == nil,
                  groupBy == .project,
                  filter == .all,
                  engineFilter == "all",
                  parsedSearch.isEmpty,
                  focusedWorkspaceNorm.isEmpty else { return }
            await store.reconcileGroupOrderIfNeeded(
                visibleKeys: visibleProjectOrderKeys,
                presentNormalizedKeys: presentNormalizedWorkspaceKeys,
                engine: engineFilter
            )
        }
        .task(id: "\(draggingGroupNormKey ?? "")|\(dropTargetGroupNormKey ?? "")|\(isDropTargetBottom)") {
            guard draggingGroupNormKey != nil,
                  dropTargetGroupNormKey == nil,
                  !isDropTargetBottom else { return }
            try? await Task.sleep(nanoseconds: 8_000_000_000)
            guard !Task.isCancelled else { return }
            draggingGroupNormKey = nil
            dropTargetGroupNormKey = nil
            isDropTargetBottom = false
        }
        .onChange(of: canReorderProjectsOnDashboard) { _, canReorder in
            if !canReorder {
                draggingGroupNormKey = nil
                dropTargetGroupNormKey = nil
                isDropTargetBottom = false
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                hostButton
            }

            ToolbarItem(placement: .principal) {
                viewMenu
            }

            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { showMessageSearch = true } label: {
                    Image(systemName: "text.magnifyingglass")
                }
                .accessibilityLabel("Search messages")
                .disabled(store.activeClient == nil)

                Button {
                    store.isQuickSwitcherPresented = true
                } label: {
                    Image(systemName: "magnifyingglass")
                }
                .accessibilityLabel("Command palette")

                if !isCompactWidth {
                    Button {
                        store.presentQuickStart(projectPath: focusedWorkspaceOriginalPath)
                    } label: {
                        Image(systemName: "square.and.pencil")
                    }
                    .disabled(!store.canPerformMutatingActions)
                    .accessibilityLabel("New Session")
                }
            }
        }
        .sheet(isPresented: $showMessageSearch, onDismiss: {
            if let hit = messageSelection {
                messageSelection = nil
                Task { await store.openSearchResult(hit) }
            }
        }) {
            MessageSearchView(store: store, selection: $messageSelection)
        }
        .sheet(item: $editingActiveHost) { host in
            HostSetupView(store: store, editingHost: host)
        }
        .sheet(item: $treeViewingSession) { session in
            TreeViewerSheet(store: store, session: session)
        }
        .alert("Rename Session", isPresented: Binding(
            get: { renamingSession != nil },
            set: { if !$0 { renamingSession = nil } }
        )) {
            TextField("Session Title", text: $renameDraft)
            Button("Save") {
                if let target = renamingSession {
                    let clean = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !clean.isEmpty {
                        Task { await store.renameSession(target, to: clean) }
                    }
                }
                renamingSession = nil
            }
            Button("Cancel", role: .cancel) { renamingSession = nil }
        }
        .alert(
            Text("Delete “\(deleteRequest?.plan.title ?? "")”?"),
            isPresented: Binding(
                get: { deleteRequest != nil },
                set: { if !$0 { deleteRequest = nil } }
            ),
            presenting: deleteRequest
        ) { request in
            Button("Delete Conversation", role: .destructive) {
                Task { await store.deleteConversation(request.session) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { request in
            Text(verbatim: request.confirmationText)
        }
    }

    // MARK: - Chrome

    /// The full diagnostic card, only where the one-line status strip is not enough: nothing to show yet, or a host that
    /// refuses this phone (its Host Settings button fixes the token or password).
    private var fullBanner: DiagnosticErrorBanner? {
        let noData = store.snapshot.sessions.isEmpty
        switch store.connectionStatus {
        case .offline(let cachedAt, let msg, let kind):
            guard noData || kind.isAuthFailure else { return nil }
            return DiagnosticErrorBanner(
                title: kind.title,
                message: (cachedAt.map { String(localized: "Cached \(CompanionFormatters.relativeDate($0.ISO8601Format())). \(msg)", bundle: .main) } ?? msg) + outboxNote,
                kind: kind,
                isOfflineCache: true,
                onRetry: { Task { await store.forceSync() } },
                onEditHost: { editingActiveHost = store.activeHost }
            )
        case .error(let msg, let kind):
            guard noData || kind.isAuthFailure else { return nil }
            return DiagnosticErrorBanner(
                title: kind.title,
                message: msg + outboxNote,
                kind: kind,
                isOfflineCache: false,
                onRetry: { Task { await store.forceSync() } },
                onEditHost: { editingActiveHost = store.activeHost }
            )
        default:
            return nil
        }
    }

    private var hostButton: some View {
        Button {
            store.isHostSwitcherPresented = true
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Circle()
                    .fill(connectionDotColor)
                    .frame(width: 7, height: 7)
                Text(store.activeHost?.name ?? String(localized: "Hosts", bundle: .main))
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: isCompactWidth ? 96 : 140, alignment: .leading)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("\(store.activeHost?.name ?? ""), \(store.activeHost.map(hostStatusSubtitle) ?? "")"))
        .accessibilityHint("Switch companion host")
    }

    /// Measured with or without the field in it, so its height drops to zero when the field goes.
    private var newSessionDock: some View {
        VStack(spacing: 0) {
            if showsNewSessionDock {
                NewSessionDock(store: store, focusedPath: focusedWorkspaceOriginalPath)
            }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.height
        } action: { height in
            store.newSessionDockHeight = height
        }
    }

    private var newSessionButton: some View {
        Button {
            store.presentQuickStart(projectPath: focusedWorkspaceOriginalPath)
        } label: {
            Image(systemName: "square.and.pencil")
                .font(.title3.weight(.semibold))
                .foregroundStyle(palette.accentForeground)
                .frame(width: 52, height: 52)
                .background(palette.accent, in: Circle())
                .shadow(color: .black.opacity(0.25), radius: 8, y: 3)
        }
        .buttonStyle(.plain)
        .padding(.trailing, OMPSpace.lg)
        .padding(.bottom, OMPSpace.lg)
        .disabled(!store.canPerformMutatingActions)
        .opacity(store.canPerformMutatingActions ? 1 : 0.45)
        .accessibilityLabel("New Session")
        .accessibilityHint(store.canPerformMutatingActions ? "" : String(localized: "Available once the PC is connected", bundle: .main))
    }

    private var connectionDotColor: Color {
        switch store.connectionStatus {
        case .connected: return palette.green
        case .connecting: return palette.amber
        case .offline: return palette.amber
        case .error, .disconnected: return palette.red
        }
    }

    func hostStatusSubtitle(_ host: HostProfile) -> String {
        switch store.connectionStatus {
        case .connected:
            if case .reachable(let ms) = store.reachabilityByHost[host.id] {
                return String(localized: "Connected, \(ms) ms", bundle: .main)
            }
            return String(localized: "Connected", bundle: .main)
        case .connecting:
            return String(localized: "Connecting…", bundle: .main)
        case .offline:
            return String(localized: "Offline cache", bundle: .main)
        case .error:
            return String(localized: "Error", bundle: .main)
        case .disconnected:
            return host.hostDisplay
        }
    }

    func attentionReason(for session: SessionSummary) -> String? {
        if let req = session.uiRequests?.first {
            return "Needs input: \(req.title ?? req.method)"
        }
        if session.hasPlanReviewPending {
            return "Plan ready for approval"
        }
        if session.status == .error {
            return session.error ?? "Session failed"
        }
        if session.status == .review {
            return "Finished turn — ready for review"
        }
        if store.isSessionUnseen(session) {
            return "Updated since you last looked"
        }
        return nil
    }

    private var isFailedWithoutData: Bool {
        guard store.snapshot.sessions.isEmpty else { return false }
        if case .error = store.connectionStatus { return true }
        return false
    }

    /// Remembers the top row on screen (by display order) for the next launch.
    private func saveScrollAnchor() {
        let visible = scrollMemory.visibleRowIDs
        guard !visible.isEmpty else { return }
        if let top = displayedRowIDsInOrder.first(where: { visible.contains($0) }) {
            savedScrollAnchor = top
        }
    }

    var emptyStateTitle: String {
        if !parsedSearch.isEmpty { return String(localized: "No Matching Sessions", bundle: .main) }
        if !focusedWorkspaceNorm.isEmpty { return String(localized: "No Sessions in Workspace", bundle: .main) }
        switch filter {
        case .all: return String(localized: "No Sessions Yet", bundle: .main)
        case .active: return String(localized: "Nothing Running Right Now", bundle: .main)
        case .inPanel: return String(localized: "No Panel Sessions", bundle: .main)
        case .archived: return String(localized: "No Archived Sessions", bundle: .main)
        }
    }

    var emptyStateMessage: String {
        if !parsedSearch.isEmpty { return String(localized: "Try another keyword or in:<folder> scope, or clear your search.", bundle: .main) }
        if !focusedWorkspaceNorm.isEmpty { return String(localized: "Start a session in this workspace or clear the workspace focus filter.", bundle: .main) }
        switch filter {
        case .all: return String(localized: "Start a session in any workspace folder or resume an existing OMP transcript.", bundle: .main)
        case .active: return String(localized: "Running turns and sessions needing attention appear here.", bundle: .main)
        case .inPanel: return String(localized: "Sessions opened or started in OMP Control Room appear here.", bundle: .main)
        case .archived: return String(localized: "Archived sessions and hidden workspaces stay out of the main sidebar until restored.", bundle: .main)
        }
    }
}
