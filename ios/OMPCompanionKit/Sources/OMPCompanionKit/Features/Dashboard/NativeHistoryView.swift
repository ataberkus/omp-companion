import SwiftUI

public struct NativeHistoryView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    @State private var searchText: String = ""
    @State private var showArchivedOnly = false
    @State private var previewingItem: NativeSessionSummary?
    /// Claude Code sessions open in a terminal (GET /api/claude-live), refreshed every 2 s while this list shows.
    @State private var liveSessions: [String: ClaudeLive] = [:]
    @State private var liveReady = false
    @State private var liveTag: String?
    /// OMP session files open in a terminal (GET /api/omp-live), by file, refreshed with them.
    @State private var ompLiveSessions: [String: ClaudeLive] = [:]
    @State private var ompLiveReady = false
    @State private var ompLiveTag: String?

    public init(store: AppStore) {
        self.store = store
    }

    private var filteredSessions: [NativeSessionSummary] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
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

    private var pinnedHistory: [NativeSessionSummary] {
        let pinnedSet = Set(store.snapshot.pinned)
        return filteredSessions.filter { pinnedSet.contains($0.panelKey) }
    }

    private var regularHistory: [NativeSessionSummary] {
        let pinnedSet = Set(store.snapshot.pinned)
        return filteredSessions.filter { !pinnedSet.contains($0.panelKey) }
    }

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("Filter", selection: $showArchivedOnly) {
                        Text("History").tag(false)
                        Text("Archived").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                }

                if store.isLoadingNativeSessions && store.nativeSessions.isEmpty {
                    Section {
                        SkeletonListPlaceholder(count: 5)
                            .listRowBackground(Color.clear)
                    }
                } else if let error = store.nativeSessionsError, store.nativeSessions.isEmpty {
                    Section {
                        OMPEmptyStateView(
                            systemImage: "exclamationmark.triangle",
                            title: String(localized: "Could Not Load History", bundle: .main),
                            message: error,
                            actionTitle: String(localized: "Retry", bundle: .main)
                        ) {
                            Task { await store.refreshNativeSessions(force: true) }
                        }
                        .listRowBackground(Color.clear)
                    }
                } else if filteredSessions.isEmpty {
                    Section {
                        OMPEmptyStateView(
                            systemImage: "clock.arrow.circlepath",
                            title: showArchivedOnly ? String(localized: "No Archived History", bundle: .main) : String(localized: "No OMP Sessions Found", bundle: .main),
                            message: store.nativeSessionsDir.map { String(localized: "Checked \($0)", bundle: .main) } ?? String(localized: "OMP CLI session transcripts on this host will appear here.", bundle: .main)
                        )
                        .listRowBackground(Color.clear)
                    }
                } else {
                    if !pinnedHistory.isEmpty {
                        Section("Pinned History") {
                            ForEach(pinnedHistory) { item in
                                historyRow(item, pinned: true)
                            }
                        }
                    }

                    Section(pinnedHistory.isEmpty ? "Recent OMP Transcripts (\(regularHistory.count))" : "All Transcripts (\(regularHistory.count))") {
                        ForEach(regularHistory) { item in
                            historyRow(item, pinned: false)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .searchable(text: $searchText, prompt: "Filter by title, workspace, model, or prompt…")
            .refreshable {
                await store.refreshNativeSessions(force: true)
            }
            .navigationTitle("OMP Session History")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await store.refreshNativeSessions(force: true) }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("Refresh OMP session history")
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
            .onChange(of: store.selectedNativeSessionFile) { _, _ in
                openRequestedPreview()
            }
            .sheet(item: $previewingItem, onDismiss: {
                // Picks up a title, size or pin change made while the preview was open.
                Task { await store.refreshNativeSessions() }
            }) { item in
                NativeSessionPreviewSheet(store: store, summary: item, live: liveOf(item), onLiveChanged: { Task { liveTag = nil; ompLiveTag = nil; await refreshLive() } }) { resumed in
                    dismiss()
                    Task { await store.selectSession(resumed.id, tab: .chat) }
                }
            }
        }
    }

    /// The terminal state of a row: the live poll once it answered, the list row's own until then. Claude Code rows by
    /// session id, OMP rows by file (in any case: Windows paths are case-blind).
    private func liveOf(_ item: NativeSessionSummary) -> ClaudeLive? {
        guard item.isClaude else {
            guard ompLiveReady else { return item.live }
            if let exact = ompLiveSessions[item.file] { return exact }
            let key = item.file.lowercased()
            return ompLiveSessions.first(where: { $0.key.lowercased() == key })?.value
        }
        guard liveReady else { return item.live }
        return item.sessionUUID.flatMap { liveSessions[$0] }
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
    }

    /// Opens the preview another screen asked for (`selectedNativeSessionFile`), once the list holds that file.
    private func openRequestedPreview() {
        guard let file = store.selectedNativeSessionFile,
              let match = store.nativeSessions.first(where: { $0.file == file }) else { return }
        store.selectedNativeSessionFile = nil
        previewingItem = match
    }

    @ViewBuilder
    private func historyRow(_ item: NativeSessionSummary, pinned: Bool) -> some View {
        Button {
            previewingItem = item
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 6) {
                    if pinned {
                        Image(systemName: "pin.fill")
                            .font(.caption2)
                            .foregroundStyle(palette.accent)
                            .padding(.top, 3)
                            .accessibilityLabel("Pinned")
                    }
                    Text(item.title?.isEmpty == false ? (item.title ?? "") : (item.preview ?? URL(fileURLWithPath: item.file).lastPathComponent))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Spacer()
                    Text(CompanionFormatters.relativeDate(item.updatedAt))
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                }

                if let preview = item.preview, !preview.isEmpty, preview != item.title {
                    Text(preview)
                        .font(.caption)
                        .foregroundStyle(palette.muted)
                        .lineLimit(2)
                }

                HStack(spacing: 8) {
                    if let cwd = item.cwd, !cwd.isEmpty {
                        Label(URL(fileURLWithPath: cwd).lastPathComponent, systemImage: "folder")
                            .font(.caption2)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                    if item.isClaude {
                        Text("Claude Code")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(palette.accentSoft, in: Capsule())
                            .foregroundStyle(palette.accent)
                            .lineLimit(1)
                    }
                    if let model = item.model, !model.isEmpty {
                        Text(model)
                            .font(.caption2.monospaced())
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(palette.raised, in: Capsule())
                            .foregroundStyle(palette.accent)
                            .lineLimit(1)
                    }
                    if item.parent != nil {
                        Label("Fork", systemImage: "tuningfork")
                            .font(.caption2.weight(.medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(palette.violetSoft, in: Capsule())
                            .foregroundStyle(palette.violet)
                    }
                    if let live = liveOf(item) {
                        ClaudeLiveBadge(live: live)
                    }
                    if item.managedId != nil {
                        Text("Open")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(palette.greenSoft, in: Capsule())
                            .foregroundStyle(palette.green)
                    }
                }
            }
            .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
        .listRowBackground(palette.card)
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
                Task { await toggleArchive(item) }
            } label: {
                Label(showArchivedOnly ? "Restore" : "Archive", systemImage: showArchivedOnly ? "tray.and.arrow.up" : "archivebox")
            }
            .tint(palette.amber)
        }
    }

    private func togglePin(_ item: NativeSessionSummary) async {
        await store.setPinned(key: item.panelKey, pinned: !store.snapshot.pinned.contains(item.panelKey))
    }

    private func toggleArchive(_ item: NativeSessionSummary) async {
        await store.setArchived(key: item.panelKey, archived: !store.snapshot.archived.contains(item.panelKey))
    }
}

private struct NativeSessionPreviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    let summary: NativeSessionSummary
    /// Open in Claude Code in a terminal: read-only, with Take over in place of Resume.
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
    @State private var lightboxImage: LightboxImagePayload?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        headerCard

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.caption)
                                .foregroundStyle(palette.red)
                                .ompCard(palette)
                        }

                        if isLoading && preview == nil {
                            SkeletonListPlaceholder(count: 4)
                        } else if let preview {
                            if preview.messages.isEmpty {
                                OMPEmptyStateView(
                                    systemImage: "text.bubble",
                                    title: String(localized: "Empty Transcript", bundle: .main),
                                    message: String(localized: "Resume this session below to send a prompt.", bundle: .main)
                                )
                            } else {
                                LazyVStack(alignment: .leading, spacing: 12) {
                                    ForEach(preview.messages) { msg in
                                        previewMessageCard(msg)
                                    }
                                }
                            }
                        }
                    }
                    .padding()
                }

                Divider().overlay(palette.border)

                if let live {
                    liveBar(live)
                } else {
                    resumeBar
                }
            }
            .background(palette.background)
            .navigationTitle("Session Preview")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task(id: summary.file) {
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
            .sheet(item: $lightboxImage) { payload in
                ImageLightboxSheet(payload: payload)
            }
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

    private var headerCard: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(preview?.title ?? summary.title ?? (summary.isClaude ? "Claude Code Session" : "OMP Session"))
                .font(.headline)
                .foregroundStyle(palette.foreground)
            if let cwd = preview?.cwd ?? summary.cwd {
                Text(cwd)
                    .font(.caption.monospaced())
                    .foregroundStyle(palette.muted)
            }
            HStack(spacing: 10) {
                if let model = preview?.model ?? summary.model {
                    Text(model)
                        .font(.caption2.monospaced())
                        .foregroundStyle(palette.accent)
                }
                if let tokens = preview?.contextTokens {
                    Text("\(CompanionFormatters.formatTokens(tokens)) ctx")
                        .font(.caption2.monospaced())
                        .foregroundStyle(palette.muted)
                }
                if let size = summary.size {
                    Text(CompanionFormatters.formatBytes(Int64(size)))
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .ompCard(palette)
    }

    @ViewBuilder
    private func previewMessageCard(_ msg: TranscriptMessage) -> some View {
        switch msg.role {
        case .tool:
            ToolExecutionCard(
                store: store,
                sessionCwd: preview?.cwd ?? summary.cwd ?? "",
                message: msg,
                onTapImage: { data, title in lightboxImage = LightboxImagePayload(title: title, data: data) }
            )
        case .thinking:
            ThinkingTraceCard(message: msg)
        default:
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(msg.role.rawValue.uppercased())
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(msg.role == .user ? palette.accent : palette.muted)
                    Spacer()
                    if let at = msg.at {
                        Text(CompanionFormatters.relativeDate(at))
                            .font(.caption2)
                            .foregroundStyle(palette.muted)
                    }
                }
                if msg.role == .assistant || msg.role == .user {
                    MarkdownView(text: msg.text)
                } else {
                    Text(msg.text)
                        .font(.callout)
                        .foregroundStyle(palette.foreground)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .ompCard(palette)
        }
    }

    /// Read-only while a terminal claude has the session: what it does there, and Take over.
    private func liveBar(_ live: ClaudeLive) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ClaudeLiveBadge(live: live)
            Text(CliTakeover.lockText(for: live))
                .font(.caption)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if live.takeoverQueued {
                Text("Takes over here once its turn ends.")
                    .font(.caption)
                    .foregroundStyle(palette.accent)
            }
            if let err = live.takeoverError {
                Text("Takeover failed: \(err)")
                    .font(.caption)
                    .foregroundStyle(palette.red)
            }
            if let takeoverNote {
                Text(takeoverNote)
                    .font(.caption)
                    .foregroundStyle(palette.muted)
            }
            HStack(spacing: 8) {
                if live.takeoverQueued || live.takeoverError != nil {
                    Button("Cancel Takeover") { Task { await cancelTakeover() } }
                        .buttonStyle(.bordered)
                }
                Spacer()
                Button {
                    showTakeover = true
                } label: {
                    if isTakingOver {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Take Over", systemImage: "arrow.left.arrow.right")
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(palette.accent)
                .disabled(isTakingOver || live.takeover == "running" || !store.canPerformMutatingActions)
                .accessibilityHint(live.hasNoProcess
                    ? String(localized: "Opens the session here", bundle: .main)
                    : live.isOmp
                        ? String(localized: "Closes OMP in the terminal and continues the session here", bundle: .main)
                        : String(localized: "Closes Claude Code in the terminal and continues the session here", bundle: .main))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .background(palette.surface)
    }

    private func takeover(when: String) async {
        guard let client = store.activeClient else { return }
        isTakingOver = true
        errorMessage = nil
        defer { isTakingOver = false }
        do {
            let r = summary.isClaude
                ? try await client.takeover(file: summary.file, when: when)
                : try await client.ompTakeover(file: summary.file, when: when, pid: live?.isUncertain == true ? live?.pid : nil)
            if r.pending {
                takeoverNote = summary.isClaude
                    ? String(localized: "Takes over when Claude Code finishes its turn in the terminal.", bundle: .main)
                    : String(localized: "Takes over when OMP finishes its turn in the terminal.", bundle: .main)
                store.notificationManager.triggerHaptic(.success)
                onLiveChanged()
            } else if let session = r.session {
                store.integrateSession(session)
                store.notificationManager.triggerHaptic(.success)
                onLiveChanged()
                dismiss()
                onResumed(session)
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
            } else {
                try await client.cancelOmpTakeover(file: summary.file)
            }
            takeoverNote = nil
            onLiveChanged()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private var resumeBar: some View {
        VStack(spacing: 10) {
            if summary.isClaude {
                // A Claude Code transcript resumes on Claude Code: its own models and effort, no OMP flags or advisor.
                HStack(spacing: 8) {
                    Menu {
                        Picker("Model", selection: $selectedModel) {
                            Text("Keep Session Model").tag("")
                            ForEach(ClaudeCode.models) { m in
                                Text(m.label).tag(m.id)
                            }
                        }
                    } label: {
                        Label(selectedModel.isEmpty ? "Model" : ClaudeCode.modelLabel(selectedModel), systemImage: "cpu")
                            .font(.caption)
                            .lineLimit(1)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Menu {
                        Picker("Effort", selection: $selectedThinking) {
                            Text("Default").tag("")
                            ForEach(ClaudeCode.efforts, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                    } label: {
                        Label(selectedThinking.isEmpty ? "Effort" : selectedThinking, systemImage: "brain")
                            .font(.caption)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Spacer()
                }
            } else {
                HStack(spacing: 8) {
                    Menu {
                        Picker("Model Override", selection: $selectedModel) {
                            Text("Keep Session Model").tag("")
                            ForEach(store.availableModels) { m in
                                Text(m.selector).tag(m.selector)
                            }
                        }
                    } label: {
                        Label(selectedModel.isEmpty ? "Model" : selectedModel, systemImage: "cpu")
                            .font(.caption)
                            .lineLimit(1)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Menu {
                        Picker("Thinking", selection: $selectedThinking) {
                            Text("Default").tag("")
                            ForEach(store.thinkingLevels, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                    } label: {
                        Label(selectedThinking.isEmpty ? "Effort" : selectedThinking, systemImage: "brain")
                            .font(.caption)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Button {
                        showLaunchOptions = true
                    } label: {
                        Label("Flags", systemImage: "slider.horizontal.3")
                            .font(.caption)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Spacer()

                    Toggle("Advisor", isOn: $advisorEnabled)
                        .labelsHidden()
                        .tint(palette.accent)
                    Text("Advisor")
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                }
            }

            HStack(spacing: 8) {
                TextField("Optional follow-up prompt on resume…", text: $followUpMessage, axis: .vertical)
                    .lineLimit(1...4)
                    .textFieldStyle(.roundedBorder)

                Button {
                    Task { await resumeNow() }
                } label: {
                    if isResuming {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Resume", systemImage: "play.fill")
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(palette.accent)
                .disabled(isResuming || !store.canPerformMutatingActions)
            }
        }
        .padding()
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
        guard let client = store.activeClient else { return }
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
            store.integrateSession(session)
            store.notificationManager.triggerHaptic(.success)
            dismiss()
            onResumed(session)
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
        HStack(spacing: 4) {
            Circle()
                .fill(live.isBusy ? color : .clear)
                .overlay(Circle().stroke(color, lineWidth: 1.5))
                .frame(width: 7, height: 7)
                .opacity(live.isBusy && pulse ? 0.35 : 1)
                .accessibilityHidden(true)
            Text(label)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(color)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(color.opacity(0.12), in: Capsule())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: "\(live.engineName): \(label)"))
        .onAppear {
            guard live.isBusy, !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) { pulse = true }
        }
    }
}
