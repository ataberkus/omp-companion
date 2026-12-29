import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct SessionDetailView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var composerText: String = ""
    @State private var composerAttachments: [PendingImageAttachment] = []
    @State private var composerPdfs: [PendingPdfAttachment] = []

    @State private var showWorkflows = false
    @State private var showModesSheet = false
    @State private var showBtwSheet = false
    @State private var showPlanReviewSheet = false
    @State private var showRewindSheet = false
    @State private var showTreeSheet = false
    @State private var showStatsSheet = false
    @State private var showUsageSheet = false
    @State private var showFormulaSizeSheet = false
    @State private var showRenameAlert = false
    @State private var showShutdownConfirm = false
    @State private var showRestartConfirm = false
    @State private var showDiscardDraftConfirm = false
    @State private var renameDraft = ""
    /// Alerts past the first one, folded behind its "+N" button unless expanded.
    @State private var bannersExpanded = false
    /// The overlap warning's file list, opened from its row.
    @State private var overlapFilesShown = false
    /// The overlap warning the user dismissed (its `overlapKey`); a change in who or which files brings it back.
    @State private var dismissedOverlapKey: String?
    /// The Codex config warning the user dismissed (its `codexDiagKey`); a new list of problems brings it back.
    @State private var dismissedCodexDiagKey: String?
    @State private var showCodexDiagSheet = false
    /// Notices the user closed. Saved on the device: notices stay on the session, and this view is rebuilt on every visit.
    @AppStorage("omp-dismissed-notices") private var dismissedNotices = DismissedNotices()
    /// The composer grown into a full-height editor; the transcript stays alive behind it, only folded away.
    @State private var composerExpanded = false
    /// The detail column's size, for the side-by-side inspector and the caps that keep the transcript on screen.
    @State private var contentSize: CGSize = .zero

    /// From this width an inspector opens beside the chat instead of over it.
    private static let sideBySideMinWidth: CGFloat = 860

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var liveSession: SessionSummary {
        store.snapshot.sessions.first(where: { $0.id == session.id }) ?? session
    }

    private var isPinned: Bool {
        store.isPinned(liveSession)
    }

    private var isArchived: Bool {
        store.isArchived(liveSession)
    }

    private func performMenuAction(_ action: SessionActionsMenu.Action) {
        let session = liveSession
        switch action {
        case .workflows: showWorkflows = true
        case .modes: showModesSheet = true
        case .btw: showBtwSheet = true
        case .togglePin: Task { await store.togglePin(for: session) }
        case .rename:
            renameDraft = session.title
            showRenameAlert = true
        case .rewind: showRewindSheet = true
        case .tree: showTreeSheet = true
        case .stats: showStatsSheet = true
        case .usage: showUsageSheet = true
        case .formulaSize: showFormulaSizeSheet = true
        case .terminal: Task { await store.openTerminalOnHost(path: session.cwd) }
        case .markDone: Task { await store.completeSession(session) }
        case .toggleArchive: Task { await store.toggleArchive(for: session) }
        case .restartCompanion: showRestartConfirm = true
        case .shutdownPC: showShutdownConfirm = true
        case .toggleAutoRestart:
            Task { await store.setAutoRestart(on: !(store.snapshot.autoRestart?.on == true)) }
        case .toggleAutoShutdown:
            Task { await store.setAutoShutdown(on: !(store.snapshot.autoShutdown?.on == true)) }
        case .hide: Task { await store.hideSession(session) }
        case .discardDraft: showDiscardDraftConfirm = true
        }
    }

    public var body: some View {
        VStack(spacing: 0) {
            sessionHeader
            // Connecting, offline (the offline cache), stale data or messages waiting on this phone, with Retry.
            SyncStatusStrip(store: store)
            if liveSession.isolated == true {
                WorktreeStatusBar(store: store, session: liveSession)
            }
            detailContent
        }
        // Pinned to the top and filling the screen: a tab whose content is shorter than the screen (Changes' empty state)
        // otherwise centered the whole stack, header included, leaving a gap under the navigation bar.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onGeometryChange(for: CGSize.self) { proxy in
            proxy.size
        } action: { size in
            contentSize = size
        }
        .background(palette.background)
        .navigationTitle(liveSession.title)
        .navigationBarTitleDisplayMode(.inline)
        // The session is a full screen of its own on a phone: the tab bar would only take transcript and composer room.
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if liveSession.isWorking {
                    Button {
                        Task { await store.abortActiveSession() }
                    } label: {
                        Image(systemName: "stop.circle.fill")
                            .foregroundStyle(palette.red)
                    }
                    .disabled(!store.canPerformMutatingActions)
                    .accessibilityLabel("Stop active turn")
                }

            }
            // Own item and an equatable view: polls replace `liveSession` every few seconds, and rebuilding the open
            // menu's content made a scrolled ⋯ menu jump back to its top (the web had the same bug, 2697a39).
            ToolbarItem(placement: .topBarTrailing) {
                SessionActionsMenu(
                    state: SessionActionsMenu.MenuState(
                        isPinned: isPinned,
                        isArchived: isArchived,
                        isWorking: liveSession.isWorking,
                        isDone: liveSession.status == .done,
                        isRunning: liveSession.status == .running,
                        isAutoShutdownOn: store.snapshot.autoShutdown?.on == true,
                        isAutoRestartOn: store.snapshot.autoRestart?.on == true,
                        isDraft: liveSession.draft == true,
                        canRestart: store.snapshot.canRestart == true,
                        canMutate: store.canPerformMutatingActions
                    ),
                    perform: performMenuAction
                )
                .equatable()
            }
        }
        // Hidden keyboard shortcuts for iPadOS / external keyboards (Cmd+1..5, Escape). Titled, so the ⌘-hold
        // discoverability overlay names them.
        .background {
            VStack {
                ForEach(Array(SessionInspectorTab.allCases.enumerated()), id: \.element.id) { idx, tab in
                    Button(tab.title) {
                        store.selectInspectorTab(tab)
                    }
                    .keyboardShortcut(KeyEquivalent(Character("\(idx + 1)")), modifiers: .command)
                }
                if liveSession.isWorking && store.canPerformMutatingActions {
                    Button("Stop active turn") {
                        Task { await store.abortActiveSession() }
                    }
                    .keyboardShortcut(.escape, modifiers: [])
                }
            }
            .frame(width: 0, height: 0)
            .opacity(0)
            .accessibilityHidden(true)
        }
        .sheet(isPresented: $showWorkflows) {
            SessionWorkflowView(store: store, session: liveSession).id(liveSession.id)
        }
        .sheet(isPresented: $showModesSheet) {
            ModeControlsSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showBtwSheet) {
            BtwSideSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showPlanReviewSheet) {
            PlanReviewSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showRewindSheet) {
            BranchRewindSheet(store: store, session: liveSession) { prefill in
                composerText = prefill
                store.selectInspectorTab(.chat)
            }
        }
        .sheet(isPresented: $showTreeSheet) {
            TreeViewerSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showStatsSheet) {
            SessionStatsSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showUsageSheet) {
            UsagePopoverSheet(store: store, session: liveSession)
        }
        .sheet(isPresented: $showFormulaSizeSheet) {
            FormulaSizeSheet()
        }
        .sheet(isPresented: $showCodexDiagSheet) {
            CodexDiagnosticsSheet(diagnostics: liveSession._codexDiag)
        }
        .alert("Rename Session", isPresented: $showRenameAlert) {
            TextField("Title", text: $renameDraft)
            Button("Save") {
                let clean = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    Task { await store.renameSession(liveSession, to: clean) }
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Restart Companion?", isPresented: $showRestartConfirm) {
            Button("Restart Companion", role: .destructive) {
                Task { await store.restartCompanionHost() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Active turns will be paused cleanly and automatically resumed once the companion relaunches.")
        }
        .alert("Shut Down Host Computer?", isPresented: $showShutdownConfirm) {
            Button("Shut Down Now", role: .destructive) {
                Task { await store.shutdownCompanionHost() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This will power off the remote companion computer over Tailscale after pausing active sessions.")
        }
        .alert("Discard Draft?", isPresented: $showDiscardDraftConfirm) {
            Button("Discard Draft", role: .destructive) {
                Task { await store.discardDraft(liveSession) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The draft session is deleted with its text, attachments and enhance result, and its worktree or folder copy if it has one.")
        }
    }

    // MARK: - Header: status and inspector switcher

    private var glance: SessionGlance { SessionGlance.of(liveSession) }

    /// What the session is doing in a few words: its current task while working, otherwise its state.
    private var statusText: String {
        let session = liveSession
        if session.isWorking {
            if let task = session._task, !task.isEmpty { return task }
            if let bash = session._bash, !bash.isEmpty { return bash }
            if session._compacting == true { return String(localized: "Compacting conversation…", bundle: .main) }
        }
        return glance.label
    }

    /// Narrow columns and accessibility text sizes put the switcher under the status instead of beside it.
    private var stacksHeader: Bool {
        dynamicTypeSize.isAccessibilitySize || (contentSize.width > 0 && contentSize.width < 360)
    }

    /// Wide columns (iPad) show each inspector's name next to its icon.
    private var showsInspectorTitles: Bool {
        contentSize.width >= 600 && !dynamicTypeSize.isAccessibilitySize
    }

    /// One compact row under the navigation bar: what the session is doing, and every inspector one tap away.
    @ViewBuilder
    private var sessionHeader: some View {
        Group {
            if stacksHeader {
                VStack(alignment: .leading, spacing: 0) {
                    statusLine
                        .frame(minHeight: 32)
                    inspectorSwitcher
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                HStack(spacing: OMPSpace.sm) {
                    statusLine
                        .layoutPriority(0)
                    inspectorSwitcher
                        .fixedSize()
                        .layoutPriority(1)
                }
            }
        }
        .padding(.leading, OMPSpace.md)
        .padding(.trailing, OMPSpace.xs)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(palette.background)
        .overlay(alignment: .bottom) {
            Rectangle().fill(palette.border).frame(height: 1)
        }
    }

    private var statusLine: some View {
        HStack(spacing: OMPSpace.sm) {
            SessionGlanceIndicator(glance)
            Text(statusText)
                .font(OMPFont.meta.weight(.medium))
                .foregroundStyle(statusTextColor)
                .lineLimit(1)
                .truncationMode(.tail)
            if liveSession.isWorking, let started = SidebarLayoutHelper.parseISODate(liveSession.workStartedAt) {
                SessionWorkClock(startedAt: started)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    /// States that ask for the user read in their status color; running work stays in ink, quiet states are muted.
    private var statusTextColor: Color {
        switch glance {
        case .waiting, .error, .review: return glance.color(palette)
        case .running, .starting: return palette.foreground
        case .done, .idle, .history: return palette.muted
        }
    }

    private var inspectorSwitcher: some View {
        HStack(spacing: 0) {
            ForEach(SessionInspectorTab.allCases) { tab in
                inspectorButton(tab)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Inspectors")
    }

    private func inspectorButton(_ tab: SessionInspectorTab) -> some View {
        let isSelected = store.selectedSessionTab == tab
        let badge = badgeCount(for: tab)
        let badgeTint = tab == .chat && badge > 0 ? palette.amber : palette.accent
        return Button {
            store.selectInspectorTab(tab)
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: tab.systemImage)
                    .font(OMPFont.body.weight(isSelected ? .semibold : .regular))
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 && !showsInspectorTitles {
                            Text(verbatim: badge > 99 ? "99+" : "\(badge)")
                                .font(OMPFont.count)
                                .foregroundStyle(palette.accentForeground)
                                .padding(.horizontal, 3)
                                .frame(minWidth: 14)
                                .background(badgeTint, in: Capsule())
                                .fixedSize()
                                .offset(x: 9, y: -7)
                        }
                    }
                if showsInspectorTitles {
                    Text(tab.title)
                        .font(OMPFont.meta.weight(.medium))
                        .lineLimit(1)
                    if badge > 0 {
                        OMPCountBadge(badge, tint: badgeTint)
                    }
                }
            }
            .foregroundStyle(isSelected ? palette.accent : palette.muted)
            .padding(.horizontal, OMPSpace.sm)
            .frame(minWidth: 44, minHeight: 44)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous)
                        .fill(palette.accentSoft)
                        .padding(.vertical, 6)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tab.title)
        .accessibilityValue(badge > 0 ? Text("\(badge)") : Text(verbatim: ""))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func badgeCount(for tab: SessionInspectorTab) -> Int {
        switch tab {
        case .chat:
            return liveSession.uiRequests?.count ?? 0
        case .changes:
            return store.cachedDiffsBySession[liveSession.id]?.files.count ?? 0
        case .todos:
            return (liveSession.todos ?? []).reduce(0) { $0 + $1.tasks.filter { $0.status != .completed }.count }
        case .subagents:
            return liveSession.resolvedSubagentCount
        case .screen:
            return (liveSession.uiRequests ?? []).filter { $0.method == "custom" }.count
        }
    }

    // MARK: - Content: chat and inspectors

    /// Chat stays in the hierarchy whichever inspector is open, so switching away and back keeps the transcript's place.
    /// Wide columns show the open inspector beside the chat; narrower ones lay it over the chat.
    private var detailContent: some View {
        let tab = store.selectedSessionTab
        let wide = contentSize.width >= Self.sideBySideMinWidth
        let chatCovered = !wide && tab != .chat
        let sideWidth = min(440, max(360, contentSize.width * 0.4))
        return HStack(spacing: 0) {
            AnyView(chatTabContent)
                .disabled(chatCovered)
                .opacity(chatCovered ? 0 : 1)
                .accessibilityHidden(chatCovered)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay {
                    if chatCovered {
                        inspectorView(tab)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                            .background(palette.background)
                    }
                }
            if wide && tab != .chat {
                Rectangle()
                    .fill(palette.border)
                    .frame(width: 1)
                    .accessibilityHidden(true)
                inspectorView(tab)
                    .frame(width: sideWidth)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .background(palette.background)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // A plain switch over erased views, for the same reason as `bannerRow`.
    private func inspectorView(_ tab: SessionInspectorTab) -> AnyView {
        switch tab {
        case .chat:
            return AnyView(EmptyView())
        case .changes:
            return AnyView(GitDiffView(store: store, session: liveSession))
        case .todos:
            return AnyView(TodoPlanView(store: store, session: liveSession))
        case .subagents:
            return AnyView(SubagentsView(store: store, session: liveSession))
        case .screen:
            return AnyView(TerminalScreenView(store: store, session: liveSession))
        }
    }

    /// Prompts waiting for an answer take at most this much of the column, so the transcript and composer stay on screen
    /// in landscape and with the keyboard up.
    private var promptStackMaxHeight: CGFloat {
        let available = contentSize.height > 0 ? contentSize.height : 600
        let share: CGFloat = composerExpanded || verticalSizeClass == .compact ? 0.3 : 0.45
        return max(120, min(360, available * share))
    }

    private var chatTabContent: some View {
        VStack(spacing: 0) {
            if !composerExpanded {
                sessionStatusBanners
            }

            TranscriptView(
                store: store,
                session: liveSession,
                onResendDroppedSteer: { msg in
                    Task { await resendDroppedSteer(msg) }
                },
                onBranchFromEntry: { entryId, _ in
                    Task { await branchFromTranscriptEntry(entryId) }
                },
                onEditLast: {
                    Task { await editLastTranscriptMessage() }
                },
                onRegenerate: {
                    Task { await regenerateLastTranscriptMessage() }
                }
            )
            // Folded away, not removed, while the composer is a full-height editor: it keeps its place and following.
            .frame(maxHeight: composerExpanded ? 0 : .infinity)
            .clipped()
            .opacity(composerExpanded ? 0 : 1)
            .accessibilityHidden(composerExpanded)

            OutboxQueueBar(store: store, sessionID: liveSession.id) { item in
                Task { await editOutboxItem(item) }
            }

            ComposerView(
                store: store,
                session: liveSession,
                text: $composerText,
                attachments: $composerAttachments,
                pdfAttachments: $composerPdfs,
                isExpanded: $composerExpanded,
                questionMaxHeight: promptStackMaxHeight,
                onOpenModes: { showModesSheet = true },
                onOpenBtw: { showBtwSheet = true }
            )
            .frame(maxHeight: composerExpanded ? .infinity : nil, alignment: .bottom)
        }
        .animation(OMPMotion.standard(reduceMotion), value: composerExpanded)
        // Review plan in the inbox: the session opens with its plan.
        .task(id: landsOnPlan) {
            guard landsOnPlan else { return }
            try? await Task.sleep(nanoseconds: SessionLanding.settleNanoseconds)
            guard !Task.isCancelled else { return }
            if liveSession.hasPlanReviewPending { showPlanReviewSheet = true }
            store.sessionLanding = nil
        }
    }

    private var landsOnPlan: Bool {
        store.sessionLanding == SessionLanding(sessionID: session.id, place: .plan)
    }

    // MARK: - Session Alerts & Contextual Banners

    /// One alert above the transcript. Order of `activeBanners` is importance: the first is always shown as a full row
    /// with its action; the rest fold behind its "+N" button, so several alerts take one row instead of the screen.
    private enum SessionBanner: Identifiable {
        case planReview
        case retry(RetryState)
        case login(LoginProgress, OpenUrlPrompt?)
        case openUrl(OpenUrlPrompt)
        case loginNeeded(LoginNeeded)
        case overlaps([SessionOverlap])
        case notice(SessionNotice)
        case codexConfig(CodexDiagnostics)

        var id: String {
            switch self {
            case .planReview: return "plan"
            case .retry: return "retry"
            case .login(let login, let link): return "login:\(link?.id ?? login.phase ?? "")"
            case .openUrl(let prompt): return "url:\(prompt.id)"
            case .loginNeeded(let needed): return "loginNeeded:\(needed.provider)"
            case .overlaps: return "overlaps"
            case .notice(let notice): return "notice:\(notice.id)"
            case .codexConfig: return "codexConfig"
            }
        }

        var overlapList: [SessionOverlap]? {
            if case .overlaps(let list) = self { return list }
            return nil
        }
    }

    /// Identifies an overlap warning by who and which files, so a dismissed one returns when its files change.
    private func overlapKey(_ overlaps: [SessionOverlap]) -> String {
        overlaps.map { "\($0.id)|\($0.count ?? 0)|\(($0.files ?? []).joined(separator: ","))" }.joined(separator: "\n")
    }

    /// Identifies a Codex config warning by what it lists, so a dismissed one returns when the problems change.
    private func codexDiagKey(_ diag: CodexDiagnostics) -> String {
        "\(diag.count)|\(diag.summary ?? "")"
    }

    private var activeBanners: [SessionBanner] {
        var list: [SessionBanner] = []
        if liveSession.hasPlanReviewPending { list.append(.planReview) }
        if let retry = liveSession._retry { list.append(.retry(retry)) }
        // /login (typed, from the menu, or a failed turn's offer): one row for the whole flow, link included.
        if let login = liveSession._login { list.append(.login(login, liveSession._openUrl)) }
        else if let prompt = liveSession._openUrl { list.append(.openUrl(prompt)) }
        if liveSession._login == nil, let needed = liveSession._loginNeeded { list.append(.loginNeeded(needed)) }
        if let overlaps = liveSession._overlaps, !overlaps.isEmpty, overlapKey(overlaps) != dismissedOverlapKey {
            list.append(.overlaps(overlaps))
        }
        // Codex's config problems: one row for all of them, its details on demand; their notice is the same news.
        let codexDiag = liveSession._codexDiag.flatMap { $0.count > 0 && codexDiagKey($0) != dismissedCodexDiagKey ? $0 : nil }
        if let codexDiag { list.append(.codexConfig(codexDiag)) }
        // Newest notice first, at most two. Closed ones drop out after the cut, so closing one never brings up an older one.
        let notices = (liveSession._notices ?? []).filter { codexDiag == nil || $0.kind != "codex-config" }
        list.append(contentsOf: notices.suffix(2).reversed().filter { !dismissedNotices.contains($0) }.map { SessionBanner.notice($0) })
        return list
    }

    @ViewBuilder
    private var sessionStatusBanners: some View {
        let banners = activeBanners
        if let first = banners.first {
            let rest = Array(banners.dropFirst())
            let overlaps = banners.lazy.compactMap(\.overlapList).first
            let overlapsVisible = first.overlapList != nil || bannersExpanded
            VStack(spacing: OMPSpace.xs) {
                HStack(spacing: 4) {
                    bannerRow(first)
                    if !rest.isEmpty {
                        Button {
                            withAnimation(OMPMotion.standard(reduceMotion)) { bannersExpanded.toggle() }
                        } label: {
                            HStack(spacing: 2) {
                                Text("+\(rest.count)")
                                Image(systemName: bannersExpanded ? "chevron.up" : "chevron.down")
                                    .font(OMPFont.micro.weight(.semibold))
                            }
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.lg))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(bannersExpanded ? "Hide \(rest.count) more alerts" : "Show \(rest.count) more alerts")
                    }
                }
                if bannersExpanded, !rest.isEmpty {
                    // A few rows at most; more scroll inside the list, so the transcript keeps the screen.
                    ViewThatFits(in: .vertical) {
                        bannerList(rest)
                        ScrollView { bannerList(rest) }
                            .scrollBounceBehavior(.basedOnSize)
                    }
                    .frame(maxHeight: 160)
                    .transition(.opacity)
                }
                if overlapFilesShown, overlapsVisible, let overlaps {
                    overlapFileList(overlaps)
                }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.xs)
            .background(palette.surface)
        }
    }

    private func bannerList(_ banners: [SessionBanner]) -> some View {
        VStack(spacing: OMPSpace.xs) {
            ForEach(banners) { bannerRow($0) }
        }
    }

    /// Every banner is one line, at least 44 pt tall, with its action at the trailing edge; long text truncates on screen
    /// and VoiceOver still reads it whole.
    // Keep this a plain switch. A single ViewBuilder nests all eight row types in buildEither,
    // exhausting the main thread stack during Swift metadata lookup on session restore.
    private func bannerRow(_ banner: SessionBanner) -> AnyView {
        switch banner {
        case .planReview:
            return AnyView(planReviewBanner())
        case .retry(let retry):
            return AnyView(retryBanner(retry))
        case .login(let login, let link):
            return AnyView(loginBanner(login, link: link))
        case .openUrl(let prompt):
            return AnyView(openURLBanner(prompt))
        case .loginNeeded(let needed):
            return AnyView(loginNeededBanner(needed))
        case .overlaps(let overlaps):
            return AnyView(overlapBanner(overlaps))
        case .notice(let notice):
            return AnyView(noticeBanner(notice))
        case .codexConfig(let diag):
            return AnyView(codexConfigBanner(diag))
        }
    }

    private func planReviewBanner() -> some View {
        Button {
            showPlanReviewSheet = true
        } label: {
            bannerShell(background: palette.amberSoft) {
                Image(systemName: "doc.text.magnifyingglass")
                    .foregroundStyle(palette.amber)
                Text(liveSession._planReview?.title ?? "Native Plan Ready for Review")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("Review")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .padding(.trailing, 8)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func retryBanner(_ retry: RetryState) -> some View {
        bannerShell(background: palette.amberSoft) {
            ProgressView().controlSize(.mini)
            Text(retryLine(retry))
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.amber)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button("Abort Retry") {
                Task { await store.abortActiveSession() }
            }
            .font(OMPFont.meta.weight(.semibold))
            .foregroundStyle(palette.red)
            .frame(minHeight: 44)
            .padding(.trailing, 8)
            .fixedSize()
        }
    }

    private func loginBanner(_ login: LoginProgress, link: OpenUrlPrompt?) -> some View {
        let who = login.name ?? "the provider"
        let text = link.map { $0.instructions ?? login.instructions ?? "Open the link to sign in to \(who), here or on another device." }
            ?? login.message ?? "Starting \(who) login…"
        return bannerShell(background: palette.accentSoft) {
            if link == nil {
                ProgressView().controlSize(.mini)
            } else {
                Image(systemName: "person.badge.key.fill")
                    .foregroundStyle(palette.accent)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(text)
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                if let progress = login.progress, !progress.isEmpty, progress != text {
                    Text(progress)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 4)
            if let link { linkButtons(link) }
            Button {
                Task { await cancelLogin() }
            } label: {
                Image(systemName: "xmark")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel the \(who) login")
        }
    }

    private func openURLBanner(_ prompt: OpenUrlPrompt) -> some View {
        bannerShell(background: palette.accentSoft) {
            Image(systemName: "person.badge.key.fill")
                .foregroundStyle(palette.accent)
            Text([prompt.title ?? "Sign In Required", prompt.instructions ?? ""].filter { !$0.isEmpty }.joined(separator: ": "))
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
            Spacer(minLength: 4)
            linkButtons(prompt)
        }
    }

    private func loginNeededBanner(_ needed: LoginNeeded) -> some View {
        bannerShell(background: palette.amberSoft) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(palette.amber)
                .accessibilityHidden(true)
            Text("\(needed.name) is not signed in, or its sign-in expired.")
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button("Log in to \(needed.name)") {
                Task { await startLogin(needed.provider) }
            }
            .buttonStyle(.borderedProminent)
            .tint(palette.accent)
            .foregroundStyle(palette.accentForeground)
            .controlSize(.small)
            .frame(minHeight: 44)
            .fixedSize()
        }
    }

    private func overlapBanner(_ overlaps: [SessionOverlap]) -> some View {
        let fileCount = overlaps.reduce(0) { $0 + max($1.count ?? 0, $1.files?.count ?? 0) }
        return bannerShell(background: palette.amberSoft.opacity(0.6)) {
            Image(systemName: "exclamationmark.2")
                .foregroundStyle(palette.amber)
            Text("Also edited by \(overlaps.compactMap(\.title).joined(separator: ", "))")
                .font(OMPFont.micro)
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
            Spacer(minLength: 4)
            if fileCount > 0 {
                Button {
                    withAnimation(OMPMotion.standard(reduceMotion)) { overlapFilesShown.toggle() }
                } label: {
                    HStack(spacing: 2) {
                        Text("\(fileCount) file\(fileCount == 1 ? "" : "s")")
                        Image(systemName: overlapFilesShown ? "chevron.up" : "chevron.down")
                    }
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .fixedSize()
                .accessibilityLabel(overlapFilesShown ? "Hide the overlapping files" : "Show the \(fileCount) overlapping files")
            }
            Button {
                dismissedOverlapKey = overlapKey(overlaps)
                overlapFilesShown = false
            } label: {
                Image(systemName: "xmark")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss this overlap warning until its files change")
        }
    }

    private func noticeBanner(_ notice: SessionNotice) -> some View {
        bannerShell(background: notice.level == "error" ? palette.redSoft : (notice.level == "warning" ? palette.amberSoft.opacity(0.6) : palette.raised)) {
            Image(systemName: notice.level == "error" ? "xmark.octagon.fill" : (notice.level == "warning" ? "exclamationmark.triangle.fill" : "info.circle.fill"))
                .font(OMPFont.meta)
                .foregroundStyle(notice.level == "error" ? palette.red : (notice.level == "warning" ? palette.amber : palette.accent))
                .accessibilityHidden(true)
            Text(notice.text)
                .font(OMPFont.micro)
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
                .accessibilityLabel(Text("\(notice.level == "error" ? "Error" : notice.level == "warning" ? "Warning" : "Notice"): \(notice.text)"))
            Spacer(minLength: 0)
            Button {
                withAnimation(OMPMotion.standard(reduceMotion)) { dismissedNotices.insert(notice) }
            } label: {
                Image(systemName: "xmark")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss this notice")
        }
    }

    private func codexConfigBanner(_ diag: CodexDiagnostics) -> some View {
        bannerShell(background: palette.amberSoft.opacity(0.6)) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.amber)
            Text(diag.count == 1 ? "Codex config: 1 warning" : "Codex config: \(diag.count) warnings")
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button {
                showCodexDiagSheet = true
            } label: {
                Text("Details")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .fixedSize()
            .accessibilityLabel("Show what is wrong in the Codex config")
            Button {
                dismissedCodexDiagKey = codexDiagKey(diag)
            } label: {
                Image(systemName: "xmark")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss the Codex config warning until its problems change")
        }
    }

    /// Open (the system browser) and Copy (to finish signing in on another device) for a sign-in link.
    @ViewBuilder
    private func linkButtons(_ prompt: OpenUrlPrompt) -> some View {
        if let url = URL(string: prompt.url), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            Button("Open") {
                openURL(url)
            }
            .buttonStyle(.borderedProminent)
            .tint(palette.accent)
            .foregroundStyle(palette.accentForeground)
            .controlSize(.small)
            .frame(minHeight: 44)
            .fixedSize()
            .accessibilityLabel("Open the sign-in link in the browser")
        }
        Button {
            UIPasteboard.general.string = prompt.url
            store.showToast(String(localized: "Sign-in link copied", bundle: .main))
        } label: {
            Image(systemName: "doc.on.doc")
                .font(OMPFont.meta)
                .foregroundStyle(palette.accent)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Copy the sign-in link, to sign in on another device")
    }

    private func startLogin(_ provider: String) async {
        guard let client = store.activeClient else { return }
        do {
            store.integrateSession(try await client.startLogin(sessionId: liveSession.id, provider: provider), from: client)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func cancelLogin() async {
        guard let client = store.activeClient else { return }
        do {
            store.integrateSession(try await client.cancelLogin(sessionId: liveSession.id), from: client)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func bannerShell<Content: View>(background: Color, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: OMPSpace.sm) { content() }
            .padding(.leading, 12)
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(background, in: RoundedRectangle(cornerRadius: OMPRadius.lg))
    }

    private func retryLine(_ retry: RetryState) -> String {
        let attempt = "Retrying (attempt \(retry.attempt ?? 1)\(retry.maxAttempts.map { "/\($0)" } ?? ""))"
        guard let err = retry.error, !err.isEmpty else { return attempt }
        return "\(attempt): \(err)"
    }

    /// The overlapping sessions' files, opened from the overlap row: a few lines, the rest scroll.
    private func overlapFileList(_ overlaps: [SessionOverlap]) -> some View {
        let list = VStack(alignment: .leading, spacing: 4) {
            ForEach(overlaps) { overlap in
                VStack(alignment: .leading, spacing: 2) {
                    Text(overlap.title ?? "Another session")
                        .font(OMPFont.micro.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                    ForEach(overlap.files ?? [], id: \.self) { file in
                        Text(file)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    let more = (overlap.count ?? 0) - (overlap.files?.count ?? 0)
                    if more > 0 {
                        Text("and \(more) more")
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.xs)
        return ViewThatFits(in: .vertical) {
            list
            ScrollView { list }
                .scrollBounceBehavior(.basedOnSize)
        }
        .frame(maxHeight: 120)
        .background(palette.amberSoft.opacity(0.35), in: RoundedRectangle(cornerRadius: OMPRadius.lg))
    }

    // MARK: - Transcript Action Callbacks

    /// Edit on a waiting message: it leaves the outbox and goes back into the composer, which must be empty so nothing
    /// written there is replaced.
    private func editOutboxItem(_ item: OutboxItem) async {
        let composerBusy = !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !composerAttachments.isEmpty || !composerPdfs.isEmpty
        guard !composerBusy else {
            store.showToast(String(localized: "Send or clear the message in the composer first, then edit this one.", bundle: .main), isError: true)
            return
        }
        guard let taken = await store.takeOutboxItem(item.id) else { return }
        composerText = taken.text
        composerAttachments = taken.images
        composerPdfs = taken.pdfs
    }

    private func resendDroppedSteer(_ msg: TranscriptMessage) async {
        guard let client = store.activeClient else { return }
        let type = liveSession.isWorking ? "steer" : "prompt"
        guard let message = msg.resendText else {
            store.showToast(String(localized: "Reattach the PDF before resending.", bundle: .main), isError: true)
            return
        }
        do {
            let updated = try await client.sendSessionPrompt(sessionId: liveSession.id, type: type, message: message)
            store.integrateSession(updated, from: client)
            store.showToast(String(localized: "Resent dropped steer", bundle: .main))
            store.notificationManager.triggerHaptic(.success)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func branchFromTranscriptEntry(_ entryId: String) async {
        guard let client = store.activeClient else { return }
        do {
            let res = try await client.branchSession(sessionId: liveSession.id, entryId: entryId)
            store.integrateSession(res.session, from: client)
            if !res.text.isEmpty { composerText = res.text }
            store.showToast(String(localized: "Branched from turn", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func editLastTranscriptMessage() async {
        guard let client = store.activeClient else { return }
        do {
            let res = try await client.editLastMessage(sessionId: liveSession.id)
            store.integrateSession(res.session, from: client)
            if !res.text.isEmpty { composerText = res.text }
            store.showToast(String(localized: "Rewound prompt into composer", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func regenerateLastTranscriptMessage() async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.regenerateLastMessage(sessionId: liveSession.id)
            store.integrateSession(updated, from: client)
            store.showToast(String(localized: "Regenerating last turn", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}

/// The session's ⋯ menu. Equatable on `state` only, so SwiftUI skips rebuilding it when a poll changes the session
/// without changing anything the menu shows.
///
/// On iOS the menu is a UIKit `UIButton` + `UIMenu` rather than a SwiftUI `Menu`: a toolbar `Menu` is bridged to a
/// `UIMenu` that SwiftUI regenerates on every re-evaluation of the toolbar, and while a turn streams that happens
/// several times a second. Replacing the presented `UIMenu` makes UIKit cross-fade the open menu into a fresh copy at
/// a different scroll offset, so scrolling it showed doubled, overlapping rows (and earlier, a jump back to the top).
/// The UIKit button only swaps its menu when `state` actually changes.
struct SessionActionsMenu: View, Equatable {
    struct MenuState: Equatable {
        let isPinned: Bool
        let isArchived: Bool
        let isWorking: Bool
        let isDone: Bool
        let isRunning: Bool
        let isAutoShutdownOn: Bool
        let isAutoRestartOn: Bool
        /// A draft session (Enhance on New session, nothing sent yet): kept until sent or discarded here.
        let isDraft: Bool
        /// The companion runs under a wrapper that relaunches it (desktop app or start script); the web hides the item otherwise.
        let canRestart: Bool
        let canMutate: Bool
    }

    enum Action {
        case workflows, modes, btw, togglePin, rename, rewind, tree, stats, usage, formulaSize, terminal, markDone, toggleArchive,
             restartCompanion, toggleAutoRestart, shutdownPC, toggleAutoShutdown, hide, discardDraft
    }

    let state: MenuState
    let perform: (Action) -> Void

    static func == (lhs: SessionActionsMenu, rhs: SessionActionsMenu) -> Bool {
        lhs.state == rhs.state
    }

    var body: some View {
        #if canImport(UIKit)
        SessionActionsMenuButton(state: state, perform: perform)
            .fixedSize()
            .accessibilityLabel(String(localized: "Session actions", bundle: .main))
        #else
        Menu {
            ForEach(Self.sections(for: state).indices, id: \.self) { index in
                if index > 0 { Divider() }
                ForEach(Self.sections(for: state)[index], id: \.title) { item in
                    Button(role: item.isDestructive ? .destructive : nil) { perform(item.action) } label: {
                        if let symbol = item.systemImage {
                            Label(item.title, systemImage: symbol)
                        } else {
                            Text(item.title)
                        }
                    }
                    .disabled(item.isDisabled)
                }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("Session actions")
        #endif
    }

    struct Item {
        let action: Action
        let title: String
        let systemImage: String?
        var isDisabled = false
        var isDestructive = false
        var isChecked = false
    }

    /// Menu content as data, shared by the UIKit and SwiftUI renderings. Each inner array is one divider-separated group.
    static func sections(for state: MenuState) -> [[Item]] {
        func text(_ key: String.LocalizationValue) -> String { String(localized: key, bundle: .main) }
        let locked = !state.canMutate

        var library: [Item] = [
            Item(action: .togglePin,
                 title: state.isPinned ? text("Unpin Session") : text("Pin Session"),
                 systemImage: state.isPinned ? "pin.slash" : "pin",
                 isDisabled: locked),
            Item(action: .rename, title: text("Rename Session"), systemImage: "pencil", isDisabled: locked),
        ]
        if !state.isWorking {
            library.append(Item(action: .rewind, title: text("Rewind / Branch Turn…"),
                                systemImage: "arrow.uturn.backward.circle", isDisabled: locked))
        }
        library += [
            Item(action: .tree, title: text("Conversation Tree"), systemImage: "point.3.connected.trianglepath.dotted"),
            Item(action: .stats, title: text("Stats & HTML Export"), systemImage: "chart.bar.doc.horizontal"),
            Item(action: .usage, title: text("Provider Quotas"), systemImage: "gauge.with.needle"),
            Item(action: .formulaSize, title: text("Formula Size…"), systemImage: "x.squareroot"),
        ]

        var host: [Item] = [
            Item(action: .terminal, title: text("Open Terminal on Host"), systemImage: "terminal", isDisabled: locked),
        ]
        if !state.isWorking && !state.isDone {
            host.append(Item(action: .markDone, title: text("Mark Done"), systemImage: "checkmark.circle", isDisabled: locked))
        }
        if !state.isWorking {
            host.append(Item(action: .toggleArchive,
                             title: state.isArchived ? text("Restore from Archive") : text("Archive Session"),
                             systemImage: state.isArchived ? "tray.and.arrow.up" : "archivebox",
                             isDisabled: locked))
        }
        if state.canRestart {
            host.append(Item(action: .restartCompanion, title: text("Restart companion…"),
                             systemImage: "arrow.triangle.2.circlepath", isDisabled: locked))
            host.append(Item(action: .toggleAutoRestart, title: text("Restart companion when finished"),
                             systemImage: state.isAutoRestartOn ? "checkmark" : nil,
                             isDisabled: locked, isChecked: state.isAutoRestartOn))
        }
        host += [
            Item(action: .shutdownPC, title: text("Shut down PC…"), systemImage: "power",
                 isDisabled: locked, isDestructive: true),
            Item(action: .toggleAutoShutdown, title: text("Shut down PC when finished"),
                 systemImage: state.isAutoShutdownOn ? "checkmark" : nil,
                 isDisabled: locked, isChecked: state.isAutoShutdownOn),
            Item(action: .hide, title: text("Hide from Sidebar"), systemImage: "eye.slash",
                 isDisabled: locked || state.isRunning, isDestructive: true),
        ]
        if state.isDraft {
            host.append(Item(action: .discardDraft, title: text("Discard Draft…"), systemImage: "trash",
                             isDisabled: locked, isDestructive: true))
        }

        return [
            [
                Item(action: .workflows, title: text("Engines and tasks"), systemImage: "square.stack.3d.up", isDisabled: locked),
                Item(action: .modes, title: text("Modes, Model & Context Controls"), systemImage: "slider.horizontal.3"),
                Item(action: .btw, title: text("Side Questions (/btw)"), systemImage: "bubble.left.and.text.bubble.right"),
            ],
            library,
            host,
        ]
    }
}

#if canImport(UIKit)
/// `UIButton` showing the session `UIMenu` on tap. The menu object is replaced only when `state` changes, so an open
/// menu is never swapped out from under the user's finger by unrelated SwiftUI updates.
private struct SessionActionsMenuButton: UIViewRepresentable {
    let state: SessionActionsMenu.MenuState
    let perform: (SessionActionsMenu.Action) -> Void

    final class Coordinator {
        var perform: (SessionActionsMenu.Action) -> Void
        var builtState: SessionActionsMenu.MenuState?
        init(perform: @escaping (SessionActionsMenu.Action) -> Void) { self.perform = perform }
    }

    func makeCoordinator() -> Coordinator { Coordinator(perform: perform) }

    func makeUIView(context: Context) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.image = UIImage(systemName: "ellipsis.circle")
        configuration.contentInsets = .zero
        let button = UIButton(configuration: configuration)
        button.showsMenuAsPrimaryAction = true
        button.setContentHuggingPriority(.required, for: .horizontal)
        button.setContentHuggingPriority(.required, for: .vertical)
        return button
    }

    func updateUIView(_ button: UIButton, context: Context) {
        let coordinator = context.coordinator
        // Actions call through the coordinator, so a fresh closure never requires a new menu.
        coordinator.perform = perform
        guard coordinator.builtState != state else { return }
        coordinator.builtState = state
        button.menu = Self.makeMenu(state: state, coordinator: coordinator)
    }

    private static func makeMenu(state: SessionActionsMenu.MenuState, coordinator: Coordinator) -> UIMenu {
        let groups = SessionActionsMenu.sections(for: state).map { items in
            UIMenu(options: .displayInline, children: items.map { item in
                var attributes: UIMenuElement.Attributes = []
                if item.isDisabled { attributes.insert(.disabled) }
                if item.isDestructive { attributes.insert(.destructive) }
                // The checked state draws UIKit's own checkmark, so the toggle row carries no separate image.
                let image = item.isChecked ? nil : item.systemImage.flatMap { UIImage(systemName: $0) }
                return UIAction(title: item.title, image: image, attributes: attributes,
                                state: item.isChecked ? .on : .off) { [weak coordinator] _ in
                    coordinator?.perform(item.action)
                }
            })
        }
        return UIMenu(children: groups)
    }
}
#endif

/// How long the current turn has been running, ticking once a second in the session header.
private struct SessionWorkClock: View {
    @Environment(\.ompPalette) private var palette
    let startedAt: Date

    init(startedAt: Date) {
        self.startedAt = startedAt
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let ms = max(0, Int(context.date.timeIntervalSince(startedAt))) * 1000
            Text(verbatim: SidebarLayoutHelper.formatDurationMs(ms))
                .font(OMPFont.count)
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .fixedSize()
                .accessibilityLabel(Text("Working for \(SidebarLayoutHelper.formatDurationMs(ms))"))
        }
    }
}

/// What the header's "Codex config" warning lists: problems in the user's own Codex setup that Codex started past,
/// grouped (every agent role with a missing file together), with the files to fix ready to copy.
private struct CodexDiagnosticsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    let diagnostics: CodexDiagnostics?
    @State private var copied: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: OMPSpace.md) {
                    Text("Codex started without these and keeps running: they come from your own Codex setup, not from this session.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.foreground)
                    if let config = diagnostics?.config, !config.isEmpty {
                        pathRow(label: "Config file", path: config)
                    }
                    ForEach(Array((diagnostics?.groups ?? []).enumerated()), id: \.offset) { _, group in
                        groupCard(group)
                    }
                    Text("Changes apply to Codex sessions started after them.")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                }
                .padding()
            }
            .background(palette.background)
            .navigationTitle(diagnostics.map { $0.count == 1 ? "Codex config: 1 warning" : "Codex config: \($0.count) warnings" } ?? "Codex config")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private func groupCard(_ group: CodexDiagnosticGroup) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            Label(group.title, systemImage: "exclamationmark.triangle.fill")
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.amber)
            if let detail = group.detail, !detail.isEmpty {
                Text(detail)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .textSelection(.enabled)
            }
            if let names = group.names, !names.isEmpty {
                Text(names.joined(separator: ", "))
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.foreground)
                    .textSelection(.enabled)
            }
            if group.kind == "roles", let path = group.path, !path.isEmpty {
                pathRow(label: "Agents folder", path: path)
            }
            if group.kind == "mcp" {
                Text("Fix or remove it on the PC: Settings › Codex CLI › MCP servers.")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(OMPSpace.sm)
        .background(palette.amberSoft.opacity(0.35), in: RoundedRectangle(cornerRadius: OMPRadius.lg))
    }

    private func pathRow(label: String, path: String) -> some View {
        HStack(spacing: OMPSpace.sm) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                Text(path)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.foreground)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            Button {
                UIPasteboard.general.string = path
                copied = path
            } label: {
                Image(systemName: copied == path ? "checkmark" : "doc.on.doc")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.accent)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Copy \(label.lowercased()) path")
        }
    }
}
