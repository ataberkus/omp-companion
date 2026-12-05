import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct SessionDetailView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.openURL) private var openURL
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var composerText: String = ""
    @State private var composerAttachments: [PendingImageAttachment] = []
    @State private var composerPdfs: [PendingPdfAttachment] = []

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
    @State private var renameDraft = ""
    /// Alerts past the first one, folded behind its "+N" button unless expanded.
    @State private var bannersExpanded = false
    /// The overlap warning's file list, opened from its row.
    @State private var overlapFilesShown = false
    /// The overlap warning the user dismissed (its `overlapKey`); a change in who or which files brings it back.
    @State private var dismissedOverlapKey: String?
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
        case .toggleAutoShutdown:
            Task { await store.setAutoShutdown(on: !(store.snapshot.autoShutdown?.on == true)) }
        case .hide: Task { await store.hideSession(session) }
        }
    }

    public var body: some View {
        VStack(spacing: 0) {
            // Inspector Tab Bar
            inspectorTabStrip

            if store.isOfflineReadOnly {
                HStack(spacing: 8) {
                    Image(systemName: "wifi.slash")
                        .font(.caption)
                    Text("Offline cache mode — transcript & diffs readable; messages you send wait on this phone until the PC answers.")
                        .font(.caption2)
                    if store.outboxCount > 0 {
                        Text("\(store.outboxCount)")
                            .font(.caption2.monospacedDigit().weight(.bold))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(palette.amber.opacity(0.25), in: Capsule())
                            .accessibilityLabel("\(store.outboxCount) waiting to send")
                    }
                    Spacer()
                    Button("Retry") {
                        Task { await store.forceSync() }
                    }
                    .font(.caption2.weight(.bold))
                }
                .foregroundStyle(palette.amber)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(palette.amberSoft)
            }

            // Tab Content
            switch store.selectedSessionTab {
            case .chat:
                chatTabContent
            case .changes:
                GitDiffView(store: store, session: liveSession)
            case .todos:
                TodoPlanView(store: store, session: liveSession)
            case .subagents:
                SubagentsView(store: store, session: liveSession)
            case .screen:
                TerminalScreenView(store: store, session: liveSession)
            }
        }
        // Pinned to the top and filling the screen: a tab whose content is shorter than the screen (Changes' empty state)
        // otherwise centered the whole stack, tab strip included, leaving a gap under the navigation bar.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(palette.background)
        .navigationTitle(liveSession.title)
        .navigationBarTitleDisplayMode(.inline)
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
                        canRestart: store.snapshot.canRestart == true,
                        canMutate: store.canPerformMutatingActions
                    ),
                    perform: performMenuAction
                )
                .equatable()
            }
        }
        // Hidden keyboard shortcuts for iPadOS / external keyboards (Cmd+1..5)
        .background {
            VStack {
                ForEach(Array(SessionInspectorTab.allCases.enumerated()), id: \.offset) { idx, tab in
                    if let keyChar = Character("\(idx + 1)") as Character? {
                        Button("") {
                            store.selectInspectorTab(tab)
                        }
                        .keyboardShortcut(KeyEquivalent(keyChar), modifiers: .command)
                    }
                }
                if liveSession.isWorking && store.canPerformMutatingActions {
                    Button("") {
                        Task { await store.abortActiveSession() }
                    }
                    .keyboardShortcut(.escape, modifiers: [])
                }
            }
            .frame(width: 0, height: 0)
            .opacity(0)
            .accessibilityHidden(true)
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
    }

    // MARK: - Inspector Tabs

    private var inspectorTabStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(SessionInspectorTab.allCases) { tab in
                    let isSelected = store.selectedSessionTab == tab
                    let badge = badgeCount(for: tab)
                    Button {
                        store.selectInspectorTab(tab)
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: tab.systemImage)
                                .font(.caption2)
                            Text(tab.title)
                                .font(.caption.weight(.semibold))
                            if badge > 0 {
                                Text("\(badge)")
                                    .font(.caption2.monospacedDigit().weight(.bold))
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(isSelected ? Color.white.opacity(0.22) : palette.accentSoft, in: Capsule())
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(isSelected ? palette.accent : palette.raised, in: Capsule())
                        .foregroundStyle(isSelected ? .white : palette.foreground)
                        .overlay(
                            Capsule().stroke(isSelected ? palette.accent : palette.border, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
        }
        .background(palette.surface)
        .overlay(alignment: .bottom) { Divider().overlay(palette.border) }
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

    // MARK: - Chat Tab

    private var chatTabContent: some View {
        VStack(spacing: 0) {
            sessionStatusBanners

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

            if !(liveSession.uiRequests?.isEmpty ?? true) {
                ScrollView {
                    InteractivePromptStack(store: store, session: liveSession)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                }
                .frame(maxHeight: 360)
                .background(palette.surface.opacity(0.95))
                .overlay(alignment: .top) { Divider().overlay(palette.amber.opacity(0.5)) }
            }

            OutboxQueueBar(store: store, sessionID: liveSession.id) { item in
                Task { await editOutboxItem(item) }
            }

            ComposerView(
                store: store,
                session: liveSession,
                text: $composerText,
                attachments: $composerAttachments,
                pdfAttachments: $composerPdfs,
                onOpenModes: { showModesSheet = true },
                onOpenBtw: { showBtwSheet = true }
            )
        }
    }

    // MARK: - Session Alerts & Contextual Banners

    /// One alert above the transcript. Order of `activeBanners` is importance: the first is always shown as a full row
    /// with its action; the rest fold behind its "+N" button, so several alerts take one row instead of the screen.
    private enum SessionBanner: Identifiable {
        case planReview
        case retry(RetryState)
        case openUrl(OpenUrlPrompt)
        case overlaps([SessionOverlap])
        case notice(SessionNotice)

        var id: String {
            switch self {
            case .planReview: return "plan"
            case .retry: return "retry"
            case .openUrl(let prompt): return "url:\(prompt.id)"
            case .overlaps: return "overlaps"
            case .notice(let notice): return "notice:\(notice.id)"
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

    private var activeBanners: [SessionBanner] {
        var list: [SessionBanner] = []
        if liveSession.hasPlanReviewPending { list.append(.planReview) }
        if let retry = liveSession._retry { list.append(.retry(retry)) }
        if let prompt = liveSession._openUrl { list.append(.openUrl(prompt)) }
        if let overlaps = liveSession._overlaps, !overlaps.isEmpty, overlapKey(overlaps) != dismissedOverlapKey {
            list.append(.overlaps(overlaps))
        }
        // Newest notice first, at most two.
        list.append(contentsOf: (liveSession._notices ?? []).suffix(2).reversed().map { SessionBanner.notice($0) })
        return list
    }

    @ViewBuilder
    private var sessionStatusBanners: some View {
        let banners = activeBanners
        if let first = banners.first {
            let rest = Array(banners.dropFirst())
            let overlaps = banners.lazy.compactMap(\.overlapList).first
            let overlapsVisible = first.overlapList != nil || bannersExpanded
            VStack(spacing: 6) {
                HStack(spacing: 4) {
                    bannerRow(first)
                    if !rest.isEmpty {
                        Button {
                            withAnimation(.snappy(duration: 0.2)) { bannersExpanded.toggle() }
                        } label: {
                            HStack(spacing: 2) {
                                Text("+\(rest.count)")
                                Image(systemName: bannersExpanded ? "chevron.up" : "chevron.down")
                                    .font(.caption2.weight(.bold))
                            }
                            .font(.caption.weight(.bold))
                            .foregroundStyle(palette.foreground)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(palette.raised, in: RoundedRectangle(cornerRadius: 10))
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
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(palette.surface)
        }
    }

    private func bannerList(_ banners: [SessionBanner]) -> some View {
        VStack(spacing: 6) {
            ForEach(banners) { bannerRow($0) }
        }
    }

    /// Every banner is one line, at least 44 pt tall, with its action at the trailing edge; long text truncates on screen
    /// and VoiceOver still reads it whole.
    @ViewBuilder
    private func bannerRow(_ banner: SessionBanner) -> some View {
        switch banner {
        case .planReview:
            Button {
                showPlanReviewSheet = true
            } label: {
                bannerShell(background: palette.amberSoft) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .foregroundStyle(palette.amber)
                    Text(liveSession._planReview?.title ?? "Native Plan Ready for Review")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text("Review")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(palette.amber)
                        .padding(.trailing, 8)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

        case .retry(let retry):
            bannerShell(background: palette.amberSoft) {
                ProgressView().controlSize(.mini)
                Text(retryLine(retry))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button("Abort Retry") {
                    Task { await store.abortActiveSession() }
                }
                .font(.caption.weight(.bold))
                .foregroundStyle(palette.red)
                .frame(minHeight: 44)
                .padding(.trailing, 8)
                .fixedSize()
            }

        case .openUrl(let prompt):
            bannerShell(background: palette.accentSoft) {
                Image(systemName: "person.badge.key.fill")
                    .foregroundStyle(palette.accent)
                Text([prompt.title ?? "Sign In Required", prompt.instructions ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let url = URL(string: prompt.url) {
                    Button("Open") {
                        openURL(url)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(palette.accent)
                    .controlSize(.small)
                    .frame(minHeight: 44)
                    .fixedSize()
                }
            }

        case .overlaps(let overlaps):
            let fileCount = overlaps.reduce(0) { $0 + max($1.count ?? 0, $1.files?.count ?? 0) }
            bannerShell(background: palette.amberSoft.opacity(0.6)) {
                Image(systemName: "exclamationmark.2")
                    .foregroundStyle(palette.amber)
                Text("Also edited by \(overlaps.compactMap(\.title).joined(separator: ", "))")
                    .font(.caption2)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if fileCount > 0 {
                    Button {
                        withAnimation(.snappy(duration: 0.2)) { overlapFilesShown.toggle() }
                    } label: {
                        HStack(spacing: 2) {
                            Text("\(fileCount) file\(fileCount == 1 ? "" : "s")")
                            Image(systemName: overlapFilesShown ? "chevron.up" : "chevron.down")
                        }
                        .font(.caption2.weight(.semibold))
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
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(palette.muted)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss this overlap warning until its files change")
            }

        case .notice(let notice):
            bannerShell(background: notice.level == "error" ? palette.redSoft : palette.raised) {
                Image(systemName: notice.level == "error" ? "xmark.octagon.fill" : "info.circle.fill")
                    .font(.caption)
                    .foregroundStyle(notice.level == "error" ? palette.red : (notice.level == "warning" ? palette.amber : palette.accent))
                Text(notice.text)
                    .font(.caption2)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
        }
    }

    private func bannerShell<Content: View>(background: Color, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 8) { content() }
            .padding(.leading, 12)
            .padding(.trailing, 4)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(background, in: RoundedRectangle(cornerRadius: 10))
    }

    private func retryLine(_ retry: RetryState) -> String {
        let attempt = "Retrying (attempt \(retry.attempt ?? 1)\(retry.maxAttempts.map { "/\($0)" } ?? ""))"
        guard let err = retry.error, !err.isEmpty else { return attempt }
        return "\(attempt) · \(err)"
    }

    /// The overlapping sessions' files, opened from the overlap row: a few lines, the rest scroll.
    private func overlapFileList(_ overlaps: [SessionOverlap]) -> some View {
        let list = VStack(alignment: .leading, spacing: 4) {
            ForEach(overlaps) { overlap in
                VStack(alignment: .leading, spacing: 2) {
                    Text(overlap.title ?? "Another session")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                    ForEach(overlap.files ?? [], id: \.self) { file in
                        Text(file)
                            .font(.caption2.monospaced())
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    let more = (overlap.count ?? 0) - (overlap.files?.count ?? 0)
                    if more > 0 {
                        Text("and \(more) more")
                            .font(.caption2)
                            .foregroundStyle(palette.muted)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        return ViewThatFits(in: .vertical) {
            list
            ScrollView { list }
                .scrollBounceBehavior(.basedOnSize)
        }
        .frame(maxHeight: 120)
        .background(palette.amberSoft.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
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
        // A steer's PDFs go again as their reference lines, so OMP reads the stored files; without stored paths they
        // must be attached again.
        let own = msg.textAndPdfs
        var message = own.text
        if !own.pdfs.isEmpty {
            guard own.pdfs.allSatisfy({ $0.path?.isEmpty == false }) else {
                store.showToast(String(localized: "Reattach the PDF before resending.", bundle: .main), isError: true)
                return
            }
            message = PdfAttachmentProcessor.withPdfRefs(own.text == "PDF attached" ? "" : own.text, pdfs: own.pdfs)
        }
        do {
            let updated = try await client.sendSessionPrompt(sessionId: liveSession.id, type: type, message: message)
            store.integrateSession(updated)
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
            store.integrateSession(res.session)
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
            store.integrateSession(res.session)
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
            store.integrateSession(updated)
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
        /// The companion runs under a wrapper that relaunches it (desktop app or start script); the web hides the item otherwise.
        let canRestart: Bool
        let canMutate: Bool
    }

    enum Action {
        case modes, btw, togglePin, rename, rewind, tree, stats, usage, formulaSize, terminal, markDone, toggleArchive,
             restartCompanion, shutdownPC, toggleAutoShutdown, hide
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

        return [
            [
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
