import SwiftUI
import QuickLook

#if canImport(UIKit)
import UIKit
#endif

// MARK: - Virtualized Streaming Transcript View

public struct TranscriptView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ompDensity) private var density
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var store: AppStore
    public let session: SessionSummary
    public var onResendDroppedSteer: ((TranscriptMessage) -> Void)?
    public var onBranchFromEntry: ((String, String) -> Void)?
    public var onEditLast: (() -> Void)?
    public var onRegenerate: (() -> Void)?

    @State private var isPinnedToBottom = true
    @State private var unreadCount = 0
    @State private var lastObservedCount = 0
    @State private var lightboxImage: LightboxImagePayload?
    /// A downloaded PDF shown in QuickLook; `openingPdfID` is the one being fetched.
    @State private var pdfPreviewURL: URL?
    @State private var openingPdfID: String?
    @State private var editingSteerMessage: TranscriptMessage?
    /// How many of the newest messages are rendered; "Show earlier messages" raises it by `tailPageSize`.
    @State private var pages = TranscriptPages()
    @State private var loadingPage = false
    @State private var anchorRequest: String?
    @State private var restoreFailed = false
    @State private var tailLimit = TranscriptView.tailPageSize
    private static let tailPageSize = 40
    @State private var steerEditDraft: String = ""
    /// Activity groups the reader opened or closed, by their first message; the rest follow `live`.
    @State private var activityOpen: [String: Bool] = [:]
    /// The last scroll offset seen, kept out of view state so scrolling does not re-render the transcript every frame.
    @State private var scrollTracker = TranscriptScrollTracker()
    private static let scrollSpace = "transcript-scroll"
    /// The entries' own coordinate space: their frames in it change only when the layout does, never while scrolling.
    private static let contentSpace = "transcript-content"
    /// Vertical padding around the entries; scroll offsets include it, entry frames do not.
    private static let contentPadding: CGFloat = OMPSpace.md
    /// Within this many points of the end counts as reading the latest output.
    private static let pinSlack: CGFloat = 32
    /// The saved reading place meaning "follow the latest output".
    private static let bottomAnchor = "bottom"

    /// Where a session's reading place is kept across launches: the top visible entry's ID, or `bottomAnchor`.
    static func scrollDefaultsKey(_ sessionID: String) -> String {
        "omp.scroll.\(sessionID)"
    }

    public init(
        store: AppStore,
        session: SessionSummary,
        onResendDroppedSteer: ((TranscriptMessage) -> Void)? = nil,
        onBranchFromEntry: ((String, String) -> Void)? = nil,
        onEditLast: (() -> Void)? = nil,
        onRegenerate: (() -> Void)? = nil
    ) {
        self.store = store
        self.session = session
        self.onResendDroppedSteer = onResendDroppedSteer
        self.onBranchFromEntry = onBranchFromEntry
        self.onEditLast = onEditLast
        self.onRegenerate = onRegenerate
    }

    /// The session's transcript without the commands a button, menu or shortcut sent for the user (`control`): the web
    /// leaves them out too; their output stays.
    private var messages: [TranscriptMessage] {
        let all = pages.visible(tail: session.messages ?? [])
        return all.contains(where: { $0.control == true }) ? all.filter { $0.control != true } : all
    }

    /// The transcript before the first poll for this session brought it: a spinner, or the connection error with Retry.
    @ViewBuilder
    private var transcriptLoadingState: some View {
        switch store.connectionStatus {
        case .offline(_, let message, _), .error(let message, _):
            OMPEmptyStateView(
                systemImage: "exclamationmark.triangle",
                title: String(localized: "Transcript Not Loaded", bundle: .main),
                message: message,
                actionTitle: String(localized: "Retry", bundle: .main)
            ) {
                Task { await store.forceSync() }
            }
        default:
            VStack(spacing: OMPSpace.md) {
                ProgressView()
                Text("Loading transcript…")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
        }
    }

    private var streamTailSignature: String {
        let last = messages.last
        return "\(messages.count):\(last?.id ?? ""):\(last?.text.count ?? 0):\(last?.tool?.status ?? ""):\(last?.tool?.result?.count ?? 0)"
    }

    /// The thread's last user message when it is OMP's last prompt (not a steer or companion-only command): only that one
    /// can be edited in place (`edit_last`), as on the web; earlier prompts are edited by branching from them.
    private var editableLastPromptID: String? {
        guard let last = messages.last(where: { $0.role == .user }),
              last.steer == nil,
              (last.entryId?.isEmpty == false) || last.ompAt != nil else { return nil }
        return last.id
    }

    // Erased branches: as one conditional type over the whole transcript, opening a session needed more main-thread
    // stack than an iPhone has and crashed (see SessionDetailView.bannerRow).
    public var body: some View {
        if let hit = store.searchTarget, hit.sessionId == session.id {
            return AnyView(
                MessageContextView(store: store, hit: hit) { messageRow($0) }
                    .id(hit)
                    .imageLightbox(item: $lightboxImage, store: store)
                    .quickLookPreview($pdfPreviewURL)
            )
        }
        return AnyView(liveTranscript)
    }

    private var liveTranscript: some View {
        ScrollViewReader { proxy in
            ZStack(alignment: .bottomTrailing) {
                ScrollView {
                    // Eager VStack over the newest messages, not a LazyVStack over all of them: the lazy stack guessed the
                    // heights of unrendered rows, so the bottom anchor opened the chat over blank space until a later layout.
                    VStack(alignment: .leading, spacing: density.transcriptSpacing) {
                        if anchorRequest != nil {
                            ProgressView("Restoring reading position…")
                        } else if restoreFailed {
                            Button("Retry restoring reading position") {
                                restoreScrollAnchor(proxy: proxy)
                            }
                        }
                        if session.historyIncomplete == true || pages.incomplete {
                            Label("Some earlier messages could not be recovered.", systemImage: "exclamationmark.triangle")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.amber)
                        }
                        if session.messages != nil { earlierButton }
                        if session.messages == nil {
                            // Not read yet: every poll for the viewed session carries its transcript, so this is the
                            // first one still on its way, or the PC could not be reached for it.
                            transcriptLoadingState
                                .padding(.top, OMPSpace.xxl)
                        } else if messages.isEmpty {
                            OMPEmptyStateView(
                                systemImage: "text.bubble",
                                title: session.draft == true ? String(localized: "Draft Session Ready", bundle: .main) : String(localized: "No Messages Yet", bundle: .main),
                                message: String(localized: "Type a prompt below, attach screenshots, or pick a /slash command to start.", bundle: .main)
                            )
                            .padding(.top, OMPSpace.xxl)
                        } else {
                            ForEach(TranscriptPart.parts(of: messages.suffix(tailLimit))) { part in
                                switch part {
                                case .message(let msg):
                                    messageRow(msg)
                                        .modifier(TranscriptRowProbe(id: msg.id, tracker: scrollTracker, space: Self.contentSpace))
                                        .id(msg.id)
                                case .activity(let group):
                                    activityGroup(group)
                                        .modifier(TranscriptRowProbe(id: part.id, tracker: scrollTracker, space: Self.contentSpace))
                                        .id(part.id)
                                }
                            }
                        }

                        if pages.isDetached && pages.hasNewer {
                            Button("Show newer messages") {
                                Task { await fetchNewer() }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .disabled(loadingPage)
                        }
                        if session.isWorking && !pages.isDetached {
                            liveActivityFooter
                        }

                        Color.clear
                            .frame(height: 2)
                            .id("transcript-bottom")
                    }
                    #if canImport(UIKit)
                    .background(TranscriptScrollReference(tracker: scrollTracker))
                    #endif
                    .coordinateSpace(.named(Self.contentSpace))
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, Self.contentPadding)
                    .modifier(LegacyTranscriptScrollProbe(tracker: scrollTracker, space: Self.scrollSpace, onScroll: trackScroll))
                }
                .coordinateSpace(.named(Self.scrollSpace))
                // Follow new output only while pinned to the end. Pinning comes from the scroll position itself: the old
                // drag gesture missed short scrolls, and the bottom marker's onAppear/onDisappear never fired in an eager
                // stack, so a reader scrolled up through earlier edits was yanked back down by the next streamed token.
                .modifier(TranscriptScrollFollow(pinned: isPinnedToBottom, tracker: scrollTracker, onScroll: trackScroll))
                // A fresh scroll view per session, opened at the bottom by the anchor. Reusing one across sessions and
                // jumping with scrollTo before the lazy rows were measured left it mid-transcript, past its real end, so it
                // would not scroll down until scrolled up first.
                .id(session.id)
                // Scrolling or tapping the transcript puts the keyboard away.
                .scrollDismissesKeyboard(.interactively)
                .simultaneousGesture(TapGesture().onEnded { dismissKeyboard() })
                .onChange(of: session.id) { oldID, _ in
                    saveScrollAnchor(for: oldID)
                    scrollTracker.lastOffset = nil
                    scrollTracker.rowFrames = [:]
                    scrollTracker.restoringID = nil
                    anchorRequest = nil
                    restoreFailed = false
                    loadingPage = false
                    pages = TranscriptPages()
                    activityOpen = [:]
                    isPinnedToBottom = true
                    unreadCount = 0
                    lastObservedCount = messages.count
                    tailLimit = Self.tailPageSize
                    restoreScrollAnchor(proxy: proxy)
                }
                .task(id: anchorRequest) {
                    if let saved = anchorRequest { await loadAnchor(saved, proxy: proxy) }
                }
                .onChange(of: session.historyIncomplete) { _, current in
                    pages.reconcileHistory(incomplete: current)
                }
                .onChange(of: session.messages) { old, new in
                    guard !isPinnedToBottom || !pages.earlier.isEmpty else { return }
                    pages.advance(from: old ?? [], to: new ?? [])
                }
                .onChange(of: streamTailSignature) { _, _ in
                    if lastObservedCount == 0, !messages.isEmpty {
                        // The detail can appear before the selected session's first transcript poll.
                        restoreScrollAnchor(proxy: proxy)
                    } else if messages.count > lastObservedCount && !isPinnedToBottom {
                        let added = messages.count - lastObservedCount
                        unreadCount += added
                        // A growing tail must not remove the rows currently being read.
                        tailLimit += added
                    }
                    lastObservedCount = messages.count
                    if isPinnedToBottom {
                        withAnimation(OMPMotion.standard(reduceMotion)) {
                            proxy.scrollTo("transcript-bottom", anchor: .bottom)
                        }
                    }
                }
                .onAppear {
                    lastObservedCount = messages.count
                    restoreScrollAnchor(proxy: proxy)
                }
                .onDisappear {
                    saveScrollAnchor(for: session.id)
                    anchorRequest = nil
                    scrollTracker.restoringID = nil
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase != .active { saveScrollAnchor(for: session.id) }
                }

                if (!isPinnedToBottom || restoreFailed || anchorRequest != nil) && !messages.isEmpty {
                    Button {
                        anchorRequest = nil
                        restoreFailed = false
                        pages = TranscriptPages()
                        isPinnedToBottom = true
                        unreadCount = 0
                        tailLimit = Self.tailPageSize
                        scrollTracker.restoringID = nil
                        // No animation and repeated once rows settle: an animated scrollTo over a long distance stopped short
                        // (rows above it re-measured mid-flight), so the button only worked near the bottom.
                        proxy.scrollTo("transcript-bottom", anchor: .bottom)
                        for delay in [0.05, 0.25] {
                            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                                guard isPinnedToBottom else { return }
                                proxy.scrollTo("transcript-bottom", anchor: .bottom)
                            }
                        }
                        store.notificationManager.triggerHaptic(.lightTap)
                    } label: {
                        HStack(spacing: OMPSpace.xs) {
                            Image(systemName: "arrow.down")
                                .font(OMPFont.meta.weight(.semibold))
                                .accessibilityHidden(true)
                            Text(unreadCount > 0 ? "Jump to latest (\(unreadCount) new)" : "Jump to latest")
                                .font(OMPFont.meta.weight(.semibold))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, OMPSpace.md)
                        .padding(.vertical, OMPSpace.sm)
                        .background(palette.accent, in: Capsule())
                        .foregroundStyle(palette.accentForeground)
                        .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, OMPSpace.md)
                    .padding(.bottom, OMPSpace.sm)
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.scale.combined(with: .opacity))
                    .accessibilityLabel("Jump to latest transcript messages")
                }
            }
        }
        .imageLightbox(item: $lightboxImage, store: store)
        .quickLookPreview($pdfPreviewURL)
        .alert("Edit Queued Steer", isPresented: Binding(
            get: { editingSteerMessage != nil },
            set: { if !$0 { editingSteerMessage = nil } }
        )) {
            TextField("Steer message", text: $steerEditDraft)
            Button("Save") {
                if let msg = editingSteerMessage {
                    let text = steerEditDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty {
                        Task { await editPendingSteer(id: msg.id, message: text) }
                    }
                }
                editingSteerMessage = nil
            }
            Button("Cancel", role: .cancel) { editingSteerMessage = nil }
        }
    }

    @ViewBuilder private var earlierButton: some View {
        let hidden = max(0, messages.count - tailLimit)
        if hidden > 0 || (pages.hasMore ?? session.hasMore) == true {
            Button {
                if hidden > 0 {
                    revealEarlier(count: min(hidden, Self.tailPageSize))
                } else {
                    Task { await fetchEarlier() }
                }
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    if loadingPage { ProgressView() }
                    Label("Show earlier messages", systemImage: "arrow.up.circle")
                }
                .font(OMPFont.meta.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(palette.accent)
            .disabled(loadingPage || anchorRequest != nil)
        }
    }

    private func revealEarlier(count: Int) {
        isPinnedToBottom = false
        scrollTracker.preserveOffset()
        tailLimit += count
        lastObservedCount = messages.count
    }

    @MainActor private func fetchEarlier() async {
        guard !loadingPage, let client = store.activeClient,
              let before = (pages.earlier.first ?? session.messages?.first)?.id else { return }
        loadingPage = true
        defer { loadingPage = false }
        isPinnedToBottom = false
        do {
            let page = try await client.earlierMessages(sessionID: session.id, before: before, limit: Self.tailPageSize)
            guard store.activeHostID == client.host.id, let current = store.selectedSession,
                  current.id == session.id else { return }
            let previous = pages.earlier.count
            pages.prepend(page, before: before, tail: current.messages ?? [])
            pages.reconcileHistory(incomplete: current.historyIncomplete)
            revealEarlier(count: pages.earlier.count - previous)
        } catch {
            guard store.activeHostID == client.host.id else { return }
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    @MainActor private func fetchNewer() async {
        guard !loadingPage, let client = store.activeClient, let after = pages.earlier.last?.id else { return }
        loadingPage = true
        defer { loadingPage = false }
        do {
            let next = try await client.transcriptWindow(sessionID: session.id, direction: "after", anchor: after)
            guard store.activeHostID == client.host.id, let current = store.selectedSession,
                  current.id == session.id, pages.isDetached, pages.earlier.last?.id == after else { return }
            let tail = current.messages ?? []
            let previous = pages.visible(tail: tail).count
            pages.append(next, after: after, tail: tail)
            let total = pages.visible(tail: tail).count
            tailLimit += max(0, total - previous)
            lastObservedCount = total
        } catch {
            guard store.activeHostID == client.host.id else { return }
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    /// Pins at the end and unpins as soon as the reader scrolls up away from it. New output only grows the content below
    /// the visible part, so it never lowers the offset; a lower offset away from the end can only be the reader.
    private func trackScroll(offset: CGFloat, distanceFromBottom: CGFloat) {
        let previous = scrollTracker.lastOffset
        scrollTracker.lastOffset = offset
        // Reopening at a saved place: the scroll view opens at the end and is then moved there, which is not the reader.
        guard scrollTracker.restoringID == nil, !pages.isDetached, anchorRequest == nil else { return }
        if distanceFromBottom <= Self.pinSlack {
            if !isPinnedToBottom { isPinnedToBottom = true }
            if unreadCount != 0 { unreadCount = 0 }
        } else if isPinnedToBottom, let previous, offset < previous - 1 {
            isPinnedToBottom = false
        }
    }

    /// Keeps the reading place for the next launch: following the end, or the entry at the top of the screen. Runs on
    /// leaving the transcript or the app only, never per scroll frame.
    private func saveScrollAnchor(for sessionID: String) {
        let key = Self.scrollDefaultsKey(sessionID)
        guard session.messages != nil, scrollTracker.restoringID == nil,
              anchorRequest == nil, !restoreFailed else { return }
        if isPinnedToBottom {
            UserDefaults.standard.set(Self.bottomAnchor, forKey: key)
            return
        }
        guard let offset = scrollTracker.lastOffset, !scrollTracker.rowFrames.isEmpty else { return }
        let visibleTop = offset - Self.contentPadding + 1
        let top = scrollTracker.rowFrames
            .filter { $0.value.maxY > visibleTop }
            .min { $0.value.minY < $1.value.minY }
        if let id = top?.key {
            UserDefaults.standard.set(id, forKey: key)
        }
    }

    /// Reopens a session where it was read: the saved entry at the top (showing enough earlier messages to include it),
    /// or the end as before when the reader was following it.
    private func restoreScrollAnchor(proxy: ScrollViewProxy) {
        guard !messages.isEmpty else { return }
        let key = Self.scrollDefaultsKey(session.id)
        let defaults = UserDefaults.standard
        guard let value = defaults.object(forKey: key) else { return }
        guard let saved = value as? String, !saved.isEmpty else {
            defaults.removeObject(forKey: key)
            return
        }
        guard saved != Self.bottomAnchor else { return }
        restoreFailed = false
        let id = Self.messageID(for: saved)
        if !messages.contains(where: { $0.id == id }) {
            // Short or cached tails cannot prove that the saved row was deleted.
            if session.hasMore != nil || store.hostProtocol.capabilities.contains("paging") {
                anchorRequest = saved
            }
            return
        }
        showAnchor(saved, in: messages, proxy: proxy)
    }

    private static func messageID(for saved: String) -> String {
        let prefix = "activity-"
        return saved.hasPrefix(prefix) ? String(saved.dropFirst(prefix.count)) : saved
    }

    @MainActor private func loadAnchor(_ saved: String, proxy: ScrollViewProxy) async {
        guard let client = store.activeClient else {
            anchorRequest = nil
            restoreFailed = true
            return
        }
        let id = Self.messageID(for: saved)
        do {
            let page = try await client.transcriptWindow(sessionID: session.id, direction: "around", anchor: id)
            guard !Task.isCancelled, anchorRequest == saved, store.activeHostID == client.host.id,
                  let current = store.selectedSession, current.id == session.id else { return }
            anchorRequest = nil
            let tail = current.messages ?? []
            guard pages.restore(page, around: id, tail: tail) else {
                restoreFailed = true
                return
            }
            pages.reconcileHistory(incomplete: current.historyIncomplete)
            let visible = pages.visible(tail: tail).filter { $0.control != true }
            lastObservedCount = visible.count
            showAnchor(saved, in: visible, proxy: proxy)
        } catch {
            guard !Task.isCancelled, anchorRequest == saved, store.activeHostID == client.host.id,
                  store.selectedSessionID == session.id else { return }
            anchorRequest = nil
            if (error as? CompanionAPIError)?.statusCode == 409, store.selectedSession?.historyIncomplete != true {
                UserDefaults.standard.removeObject(forKey: Self.scrollDefaultsKey(session.id))
            } else {
                restoreFailed = true
            }
        }
    }

    private func showAnchor(_ saved: String, in messages: [TranscriptMessage], proxy: ScrollViewProxy) {
        let prefix = "activity-"
        let activity = saved.hasPrefix(prefix)
        let messageID = Self.messageID(for: saved)
        guard let index = messages.firstIndex(where: { $0.id == messageID }),
              TranscriptPart.isActivity(messages[index]) == activity else {
            restoreFailed = true
            return
        }
        let needed = messages.count - index
        tailLimit = max(tailLimit, needed)
        // The saved step can now be inside a longer group. Only its first visible step has a row ID.
        var start = index
        if activity {
            let lowerBound = max(0, messages.count - tailLimit)
            while start > lowerBound, TranscriptPart.isActivity(messages[start - 1]) {
                start -= 1
            }
        }
        let target = activity ? prefix + messages[start].id : saved
        isPinnedToBottom = false
        scrollTracker.restoringID = target
        // Repeated while the rows above settle, like Jump to latest; the reader's own scroll takes over afterwards.
        for delay in [0.05, 0.2, 0.45] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                guard scrollTracker.restoringID == target, scrollTracker.rowFrames[target] != nil else { return }
                proxy.scrollTo(target, anchor: .top)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
            if scrollTracker.restoringID == target { scrollTracker.restoringID = nil }
        }
    }

    private func dismissKeyboard() {
        #if canImport(UIKit)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }

    @ViewBuilder
    private var liveActivityFooter: some View {
        HStack(spacing: OMPSpace.sm) {
            ProgressView()
                .controlSize(.small)
                .tint(palette.accent)
            Text(session._task ?? session._bash ?? (session._compacting == true ? "Compacting conversation…" : workingLabel))
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let tps = session.tps, tps > 0 {
                Text(String(format: "%.0f tok/s", tps))
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
            }
        }
        .padding(.horizontal, density.cardPadding)
        .padding(.vertical, OMPSpace.sm)
        .accessibilityElement(children: .combine)
    }

    /// Names the engine running the turn, like the web client's `speaker` (Claude Code, Antigravity CLI, Codex CLI or OMP).
    private var workingLabel: String {
        session.isClaude
            ? String(localized: "Claude Code is working…", bundle: .main)
            : session.isAgy
            ? String(localized: "Antigravity CLI is working…", bundle: .main)
            : session.isCodex
            ? String(localized: "Codex CLI is working…", bundle: .main)
            : String(localized: "OMP is working…", bundle: .main)
    }

    /// The engine a steer waits on, as the web client's steer label names it.
    private var steerAgent: String {
        session.isClaude ? "Claude Code" : session.isAgy ? "Antigravity CLI" : session.isCodex ? "Codex CLI" : "OMP"
    }

    /// How that engine reads a steer (the web label's tooltip).
    private var steerHow: String {
        session.isClaude
            ? String(localized: "Claude Code reads steers at its next tool call, or when its current turn ends.", bundle: .main)
            : session.isAgy
            ? String(localized: "Antigravity CLI takes a steer into the running turn and reads it after its current step. Until it takes it (a permission or question card holds steers back), you can edit or cancel it.", bundle: .main)
            : session.isCodex
            ? String(localized: "Codex CLI takes a steer into the running turn and reads it at its next step. Until it takes it (an approval or question card holds steers back), you can edit or cancel it.", bundle: .main)
            : String(localized: "OMP reads steers at the next tool or turn boundary.", bundle: .main)
    }

    /// Tool calls and thoughts between two messages, folded into one line as on the web; the running one starts open.
    private func activityGroup(_ group: [TranscriptMessage]) -> some View {
        let key = group.first?.id ?? ""
        let live = session.isWorking && group.last?.id == messages.last?.id
        return ActivityGroupView(
            store: store,
            sessionCwd: session.cwd,
            messages: group,
            live: live,
            holdOpenWhenSettled: !isPinnedToBottom,
            onSettledWhileHeld: {
                if activityOpen[key] == nil { activityOpen[key] = true }
            },
            isOpen: Binding(
                get: { activityOpen[key] ?? live },
                set: { activityOpen[key] = $0 }
            ),
            onTapImage: { payload in
                presentLightbox(payload, in: $lightboxImage)
            }
        )
    }

    @ViewBuilder
    private func messageRow(_ msg: TranscriptMessage) -> some View {
        switch msg.role {
        case .user:
            userCard(msg)
        case .assistant:
            assistantCard(msg)
        case .thinking:
            ThinkingTraceCard(message: msg)
        case .tool:
            ToolExecutionCard(
                store: store,
                sessionCwd: session.cwd,
                message: msg,
                onTapImage: { payload in
                    presentLightbox(payload, in: $lightboxImage)
                }
            )
        case .advisor, .advisorUpdate:
            advisorCard(msg)
        case .liveUser, .liveAssistant, .liveDelegation:
            VStack(alignment: msg.role == .liveUser ? .trailing : .leading, spacing: OMPSpace.xs) {
                Text(msg.role == .liveUser ? "You · live" : msg.role == .liveAssistant ? "Live voice" : "Delegated to agent")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                Text(verbatim: msg.text)
                    .italic(msg.role != .liveAssistant)
                    .textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: msg.role == .liveUser ? .trailing : .leading)
        case .system:
            systemCard(msg)
        }
    }

    // MARK: - User Card & Steer Lifecycle

    @ViewBuilder
    private func userCard(_ msg: TranscriptMessage) -> some View {
        // The companion's "PDF attached" stands in for a message of PDFs alone: the chips (or the label) show it instead.
        let own = msg.textAndPdfs
        let pdfOnly = own.text == "PDF attached"
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                Label("You", systemImage: "person.fill")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.accent)

                if let from = msg.from, !from.isEmpty {
                    Text(from)
                        .font(OMPFont.monoMicro)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.horizontal, OMPSpace.xs)
                        .padding(.vertical, 1)
                        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.xs))
                        .foregroundStyle(palette.muted)
                }

                if let steer = msg.steer {
                    steerBadge(steer)
                }

                Spacer(minLength: OMPSpace.xs)

                if let at = msg.at {
                    Text(CompanionFormatters.relativeDate(at))
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }

            if !(msg.imagePreview ?? []).isEmpty || !(msg.images ?? []).isEmpty {
                MessageImageStrip(store: store, previews: msg.imagePreview ?? [], refs: msg.images ?? []) { payload in
                    presentLightbox(payload, in: $lightboxImage)
                }
            } else if msg.hasImage == true {
                Label("Image attached", systemImage: "photo")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }

            if !own.pdfs.isEmpty {
                pdfChips(own.pdfs)
            } else if pdfOnly {
                Label("PDF attached", systemImage: "doc.richtext")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }

            if !own.text.isEmpty && !pdfOnly {
                MarkdownView(text: own.text)
            }

            // Steer actions (`pending` edit/cancel, `dropped` one-tap Resend)
            if msg.steer == .pending {
                HStack(spacing: OMPSpace.lg) {
                    // Steers with images are not edited here, and the host refuses edit_steer for ones with PDFs.
                    if msg.hasImage != true && own.pdfs.isEmpty {
                        Button("Edit Steer") {
                            steerEditDraft = msg.text
                            editingSteerMessage = msg
                        }
                        .font(OMPFont.meta.weight(.semibold))
                        .tint(palette.accent)
                        .frame(minHeight: 44)
                    }
                    Button("Cancel Steer", role: .destructive) {
                        Task { await cancelPendingSteer(id: msg.id) }
                    }
                    .font(OMPFont.meta.weight(.semibold))
                    .frame(minHeight: 44)
                }
                .buttonStyle(.borderless)
                .disabled(!store.canPerformMutatingActions)
            } else if msg.steer == .dropped {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.red)
                        .accessibilityHidden(true)
                    Text("\(steerAgent) did not take this message. Send it again.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.red)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: OMPSpace.xs)
                    Button {
                        onResendDroppedSteer?(msg)
                    } label: {
                        Label("Resend", systemImage: "arrow.uturn.right")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.accentForeground)
                            .padding(.horizontal, OMPSpace.md)
                            .frame(minHeight: 32)
                            .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.md))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!store.canPerformMutatingActions)
                }
            }
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
        .overlay {
            if msg.steer == .dropped {
                RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                    .stroke(palette.red.opacity(0.6), lineWidth: 1)
            }
        }
        .contextMenu {
            #if canImport(UIKit)
            Button {
                UIPasteboard.general.string = own.text
                store.showToast(String(localized: "Copied message", bundle: .main))
            } label: {
                Label("Copy Text", systemImage: "doc.on.doc")
            }
            #endif
            if !session.isWorking && msg.id == editableLastPromptID {
                Button {
                    onEditLast?()
                } label: {
                    Label("Edit & Resend", systemImage: "pencil")
                }
            }
            if let entryId = msg.entryId, !entryId.isEmpty, !session.isWorking {
                Button {
                    onBranchFromEntry?(entryId, msg.text)
                } label: {
                    Label(msg.id == editableLastPromptID ? "Branch / Fork From Here" : "Edit & Resend (Branch From Here)", systemImage: "arrow.triangle.branch")
                }
            }
        }
    }

    // MARK: - PDF Chips

    private func pdfChips(_ pdfs: [MessagePdf]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(pdfs.enumerated()), id: \.offset) { _, pdf in
                    pdfChip(pdf)
                }
            }
        }
    }

    /// One PDF the message carries; one with a stored ID opens in QuickLook, one without (an older message) only shows.
    private func pdfChip(_ pdf: MessagePdf) -> some View {
        let detail = PdfAttachmentProcessor.detail(pages: pdf.pages, bytes: pdf.bytes)
        let isOpening = pdf.storedID != nil && openingPdfID == pdf.storedID
        return Button {
            Task { await openPdf(pdf) }
        } label: {
            HStack(spacing: 8) {
                if isOpening {
                    ProgressView()
                        .controlSize(.small)
                } else {
                    Image(systemName: "doc.richtext.fill")
                        .font(.title3)
                        .foregroundStyle(palette.red)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(pdf.name)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if isOpening || !detail.isEmpty {
                        Text(isOpening ? "Downloading…" : detail)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: 240, alignment: .leading)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(palette.raised, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(pdf.storedID == nil || openingPdfID != nil)
        .accessibilityLabel("Open \(pdf.name)\(detail.isEmpty ? "" : ", \(detail)")")
    }

    /// Downloads a stored PDF (`GET /api/attachment`) to a temporary file named after it and shows it in QuickLook.
    private func openPdf(_ pdf: MessagePdf) async {
        guard let id = pdf.storedID, openingPdfID == nil, let client = store.activeClient else { return }
        let base = PdfAttachmentProcessor.sanitizeName(pdf.name)
        let fileName = base.lowercased().hasSuffix(".pdf") ? base : base + ".pdf"
        // One folder per content ID: the same ID is the same bytes, so a file already downloaded is shown again as is.
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("attachments/\(id)", isDirectory: true)
        let file = dir.appendingPathComponent(fileName)
        if FileManager.default.fileExists(atPath: file.path) {
            pdfPreviewURL = file
            return
        }
        openingPdfID = id
        defer { openingPdfID = nil }
        do {
            let data = try await client.fetchAttachment(id: id, name: pdf.name)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
            pdfPreviewURL = file
        } catch let error as CompanionAPIError where error.statusCode == 404 {
            store.showToast(String(localized: "\(pdf.name) is no longer stored on the host: it was cleared from Tools › Disk space.", bundle: .main), isError: true)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    @ViewBuilder
    private func steerBadge(_ state: SteerState) -> some View {
        let (label, fg, bg, hint): (String, Color, Color, String) = {
            switch state {
            case .pending:
                return (String(localized: "Steering · waiting for \(steerAgent)", bundle: .main), palette.amber, palette.amberSoft, steerHow)
            case .received:
                return (String(localized: "Steering · delivery started", bundle: .main), palette.green, palette.greenSoft,
                        String(localized: "\(steerAgent) has taken this steer; it can no longer be edited or cancelled.", bundle: .main))
            case .dropped:
                return (String(localized: "Not delivered", bundle: .main), palette.red, palette.redSoft,
                        String(localized: "\(steerAgent) did not take this message; send it again.", bundle: .main))
            }
        }()
        Text(label)
            .font(OMPFont.micro.weight(.semibold))
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, OMPSpace.xs)
            .padding(.vertical, 1)
            .background(bg, in: RoundedRectangle(cornerRadius: OMPRadius.xs))
            .foregroundStyle(fg)
            .accessibilityHint(hint)
    }

    // MARK: - Assistant Card

    @ViewBuilder
    private func assistantCard(_ msg: TranscriptMessage) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                Label(msg.model ?? "OMP", systemImage: "sparkles")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)

                if let from = msg.from, !from.isEmpty {
                    Text(from)
                        .font(OMPFont.monoMicro)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.horizontal, OMPSpace.xs)
                        .padding(.vertical, 1)
                        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.xs))
                        .foregroundStyle(palette.muted)
                }

                Spacer(minLength: OMPSpace.xs)

                if let at = msg.at {
                    Text(CompanionFormatters.relativeDate(at))
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }

            if !msg.text.isEmpty {
                MarkdownView(text: msg.text)
            }
        }
        // Replies read as the page itself, flat like the web thread; only tool calls and the composer are cards.
        .padding(.vertical, density.cardPadding / 2)
        .padding(.horizontal, OMPSpace.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .contextMenu {
            #if canImport(UIKit)
            Button {
                UIPasteboard.general.string = msg.text
                store.showToast(String(localized: "Copied reply", bundle: .main))
            } label: {
                Label("Copy Reply", systemImage: "doc.on.doc")
            }
            #endif
            if !session.isWorking {
                Button {
                    onEditLast?()
                } label: {
                    Label("Rewind & Edit Last Prompt", systemImage: "pencil.and.outline")
                }
                Button {
                    onRegenerate?()
                } label: {
                    Label("Regenerate Reply", systemImage: "arrow.clockwise")
                }
            }
        }
    }

    // MARK: - Advisor Card

    @ViewBuilder
    private func advisorCard(_ msg: TranscriptMessage) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                Label(msg.adv ?? "Advisor", systemImage: "eye.trianglebadge.exclamationmark")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.violet)
                Spacer()
                if let at = msg.at {
                    Text(CompanionFormatters.relativeDate(at))
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                }
            }

            if !msg.text.isEmpty {
                MarkdownView(text: msg.text)
            }

            if let notes = msg.notes, !notes.isEmpty {
                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                    ForEach(notes) { note in
                        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                            let sevColor = note.severity == "blocker" ? palette.red : (note.severity == "concern" ? palette.amber : palette.accent)
                            Text(verbatim: note.severity.prefix(1).uppercased() + note.severity.dropFirst())
                                .font(OMPFont.micro.weight(.semibold))
                                .padding(.horizontal, OMPSpace.xs)
                                .padding(.vertical, 1)
                                .background(sevColor.opacity(0.16), in: RoundedRectangle(cornerRadius: OMPRadius.xs))
                                .foregroundStyle(sevColor)
                            Text(note.note)
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.foreground)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.violetSoft.opacity(0.6), in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
    }

    // MARK: - System Notice Card

    @ViewBuilder
    private func systemCard(_ msg: TranscriptMessage) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
            Image(systemName: "info.circle")
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .accessibilityHidden(true)
            Text(msg.text)
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, OMPSpace.xs)
        .padding(.vertical, OMPSpace.xxs)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func cancelPendingSteer(id: String) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.cancelSteer(sessionId: session.id, messageId: id)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func editPendingSteer(id: String, message: String) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.editSteer(sessionId: session.id, messageId: id, message: message)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.success)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}

// MARK: - Collapsible Thinking Trace Card

struct ThinkingTraceCard: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ompDensity) private var density
    let message: TranscriptMessage
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            Button {
                withAnimation(OMPMotion.standard(reduceMotion)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: "chevron.right")
                        .font(OMPFont.micro.weight(.semibold))
                        .foregroundStyle(palette.muted)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                        .accessibilityHidden(true)
                    Label("Reasoning", systemImage: "brain.head.profile")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                    Spacer(minLength: OMPSpace.xs)
                    Text("\(message.text.count) chars")
                        .font(OMPFont.count)
                        .foregroundStyle(palette.muted)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")

            if isExpanded {
                Text(message.text)
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.muted)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(density.cardPadding)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
            }
        }
        .padding(.horizontal, OMPSpace.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - /btw Side Question Sheet

public struct BtwSideSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var questionInput = ""
    @State private var activeRecordId: String?
    @State private var isSending = false
    @State private var errorMessage: String?

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var liveSession: SessionSummary {
        store.snapshot.sessions.first(where: { $0.id == session.id }) ?? session
    }

    private var records: [BtwRecord] {
        liveSession._btw ?? []
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let errorMessage {
                    Text(errorMessage)
                        .font(.caption)
                        .foregroundStyle(palette.red)
                        .padding(8)
                }

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if records.isEmpty {
                            OMPEmptyStateView(
                                systemImage: "bubble.left.and.text.bubble.right",
                                title: String(localized: "Side Questions (/btw)", bundle: .main),
                                message: String(localized: "Ask out-of-band questions about the current session without interrupting or polluting the main agent transcript.", bundle: .main)
                            )
                            .padding(.top, 32)
                        } else {
                            ForEach(records) { rec in
                                VStack(alignment: .leading, spacing: 10) {
                                    turnView(question: rec.question, answer: rec.answer, status: rec.status, error: rec.error)
                                    ForEach(rec.followUps ?? []) { turn in
                                        Divider().overlay(palette.border)
                                        turnView(question: turn.question, answer: turn.answer, status: turn.status, error: turn.error)
                                    }
                                    HStack {
                                        Button("Continue Topic") {
                                            activeRecordId = rec.id
                                        }
                                        .font(.caption.weight(.semibold))

                                        if rec.status == "running" || (rec.followUps?.last?.status == "running") {
                                            Spacer()
                                            Button("Cancel", role: .destructive) {
                                                Task {
                                                    if let client = store.activeClient {
                                                        _ = try? await client.cancelBtw(sessionId: liveSession.id, recordId: rec.id)
                                                        await store.forceSync()
                                                    }
                                                }
                                            }
                                            .font(.caption.weight(.semibold))
                                        }
                                    }
                                    .buttonStyle(.borderless)
                                }
                                .ompCard(palette)
                            }
                        }
                    }
                    .padding()
                }

                Divider().overlay(palette.border)

                VStack(alignment: .leading, spacing: 6) {
                    if activeRecordId != nil {
                        HStack {
                            Text("Replying to side thread")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(palette.accent)
                            Spacer()
                            Button("New Topic") {
                                self.activeRecordId = nil
                            }
                            .font(.caption2)
                        }
                    }

                    HStack(spacing: 8) {
                        TextField("Ask a side question (/btw)…", text: $questionInput, axis: .vertical)
                            .lineLimit(1...4)
                            .textFieldStyle(.roundedBorder)

                        Button {
                            Task { await sendSideQuestion() }
                        } label: {
                            if isSending {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "arrow.up.circle.fill")
                                    .font(.title2)
                            }
                        }
                        .disabled(isSending || questionInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.canPerformMutatingActions)
                        .accessibilityLabel("Send side question")
                    }
                }
                .padding()
                .background(palette.surface)
            }
            .background(palette.background)
            .navigationTitle("Side Questions (/btw)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await loadHistory() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("Refresh side question history")
                }
            }
            .task {
                if records.isEmpty {
                    await loadHistory()
                }
            }
        }
    }

    @ViewBuilder
    private func turnView(question: String, answer: String, status: String, error: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(question)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(palette.accent)

            if !answer.isEmpty {
                MarkdownView(text: answer)
            } else if status == "running" {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text("Thinking…")
                        .font(.caption)
                        .foregroundStyle(palette.muted)
                }
            }

            if let error, !error.isEmpty {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(palette.red)
            }
        }
    }

    private func loadHistory() async {
        guard let client = store.activeClient else { return }
        _ = try? await client.fetchBtwHistory(sessionId: liveSession.id)
        await store.forceSync()
    }

    private func sendSideQuestion() async {
        let q = questionInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, let client = store.activeClient else { return }
        isSending = true
        errorMessage = nil
        questionInput = ""
        defer { isSending = false }
        do {
            _ = try await client.sendBtw(sessionId: liveSession.id, question: q, recordId: activeRecordId)
            await store.forceSync()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Transcript parts

/// A row of the transcript: a message, or a run of tool calls and thoughts shown as one activity group.
private enum TranscriptPart: Identifiable {
    case message(TranscriptMessage)
    case activity([TranscriptMessage])

    var id: String {
        switch self {
        case .message(let msg): return msg.id
        case .activity(let group): return "activity-" + (group.first?.id ?? "")
        }
    }

    static func isActivity(_ message: TranscriptMessage) -> Bool {
        message.role == .tool || message.role == .thinking
    }

    static func parts<C: Collection>(of messages: C) -> [TranscriptPart] where C.Element == TranscriptMessage {
        var out: [TranscriptPart] = []
        var run: [TranscriptMessage] = []
        for msg in messages {
            if isActivity(msg) {
                run.append(msg)
                continue
            }
            if !run.isEmpty { out.append(.activity(run)); run = [] }
            out.append(.message(msg))
        }
        if !run.isEmpty { out.append(.activity(run)) }
        return out
    }
}

// MARK: - Scroll following

/// Mutable scroll bookkeeping the transcript reads but never renders from.
#if canImport(UIKit)
private struct TranscriptScrollReference: UIViewRepresentable {
    let tracker: TranscriptScrollTracker

    func makeUIView(context: Context) -> UIView {
        let marker = UIView()
        marker.isUserInteractionEnabled = false
        tracker.marker = marker
        return marker
    }

    func updateUIView(_ uiView: UIView, context: Context) {}
}
#endif

private final class TranscriptScrollTracker {
    #if canImport(UIKit)
    weak var marker: UIView?
    #endif

    /// Preserve the exact offset inside a tall message, including on iOS 17 where there is no ScrollPosition API.
    @MainActor func preserveOffset() {
        #if canImport(UIKit)
        var ancestor = marker?.superview
        while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
        guard let scroll = ancestor as? UIScrollView else { return }
        let offset = scroll.contentOffset
        let height = scroll.contentSize.height
        DispatchQueue.main.async { [weak scroll] in
            guard let scroll, !scroll.isDragging else { return }
            scroll.layoutIfNeeded()
            let delta = scroll.contentSize.height - height
            scroll.setContentOffset(CGPoint(x: offset.x, y: offset.y + delta), animated: false)
        }
        #endif
    }

    var lastOffset: CGFloat?
    var viewportHeight: CGFloat = 0
    /// Each rendered entry's vertical extent in the entries' own space, to find the one at the top when saving.
    var rowFrames: [String: (minY: CGFloat, maxY: CGFloat)] = [:]
    /// The saved entry being scrolled back to on open; scroll changes meanwhile are not the reader's.
    var restoringID: String?
}

/// Records an entry's extent in the content's coordinate space. That space moves with the content, so this fires on
/// layout changes only (a streamed reply growing), not on every scroll frame.
private struct TranscriptRowProbe: ViewModifier {
    let id: String
    let tracker: TranscriptScrollTracker
    let space: String

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGRect.self) { proxy in
                proxy.frame(in: .named(space))
            } action: { frame in
                tracker.rowFrames[id] = (frame.minY, frame.maxY)
            }
            .onDisappear {
                tracker.rowFrames[id] = nil
            }
    }
}

private struct TranscriptScrollSample: Equatable {
    var offset: CGFloat
    var distanceFromBottom: CGFloat
}

/// Opens the transcript at the bottom and reports its scroll position. On iOS 18 the bottom anchor also holds the end in
/// view as the content grows, but only while pinned: anchoring size changes to the bottom unconditionally moved the text
/// under a reader who had scrolled up.
private struct TranscriptScrollFollow: ViewModifier {
    let pinned: Bool
    let tracker: TranscriptScrollTracker
    let onScroll: (CGFloat, CGFloat) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
                .defaultScrollAnchor(pinned ? .bottom : nil, for: .sizeChanges)
                .onScrollGeometryChange(for: TranscriptScrollSample.self) { geometry in
                    TranscriptScrollSample(
                        offset: geometry.visibleRect.minY,
                        distanceFromBottom: geometry.contentSize.height - geometry.visibleRect.maxY
                    )
                } action: { _, sample in
                    onScroll(sample.offset, sample.distanceFromBottom)
                }
        } else {
            content
                .defaultScrollAnchor(.bottom)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { height in
                    tracker.viewportHeight = height
                }
        }
    }
}

/// iOS 17 has no scroll geometry callback, so the content reports its own frame in the scroll view's space instead.
private struct LegacyTranscriptScrollProbe: ViewModifier {
    let tracker: TranscriptScrollTracker
    let space: String
    let onScroll: (CGFloat, CGFloat) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
        } else {
            content
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named(space))
                } action: { frame in
                    guard tracker.viewportHeight > 0 else { return }
                    onScroll(-frame.minY, frame.maxY - tracker.viewportHeight)
                }
        }
    }
}
