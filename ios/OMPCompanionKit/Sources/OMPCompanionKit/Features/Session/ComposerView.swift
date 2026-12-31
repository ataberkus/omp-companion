import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

#if canImport(UIKit)
import UIKit
#endif

public struct ComposerView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Bindable var store: AppStore
    public let session: SessionSummary

    @Binding public var text: String
    @Binding public var attachments: [PendingImageAttachment]
    @Binding public var pdfAttachments: [PendingPdfAttachment]
    /// Grown into a full-height editor for a long prompt; the owner folds the transcript away meanwhile.
    @Binding public var isExpanded: Bool
    /// Pending questions scroll past this height, so the transcript keeps some room.
    public var questionMaxHeight: CGFloat

    public var onOpenModes: () -> Void
    public var onOpenBtw: () -> Void

    @State private var isInputFocused = false
    @State private var isSending = false
    @State private var showModelPicker = false
    @State private var showEnhanceSheet = false
    @State private var showCamera = false
    @State private var showFileImporter = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var videoUploader = VideoUploader()
    @State private var showUsageSheet = false
    /// The "open the full editor" hint for a long prompt was closed; it returns once the composer is emptied.
    @State private var expandHintDismissed = false

    // Draft sync tracking
    @State private var lastAppliedDraftAt: Double = 0
    @State private var hasLocalUnpushedEdits: Bool = false
    /// Text last pulled from or saved to the host; a `text` change equal to it is sync, not a local edit.
    @State private var lastSyncedText: String = ""
    @State private var draftSaveTask: Task<Void, Never>?
    /// Attachments (by local ID) the host's draft is known to hold; a save while they are unchanged leaves them out, so
    /// a text edit does not upload every image and PDF again. nil: unknown, the next save sends them all.
    @State private var lastSyncedAttachmentIDs: Set<UUID>?

    // Autocomplete states
    @State private var fileMatches: [FileMatch] = []
    @State private var isSearchingFiles = false
    @State private var fileSearchTask: Task<Void, Never>?
    @State private var predictedSuffix: String?
    @State private var predictTask: Task<Void, Never>?

    // Queued follow-ups: the sessions whose queue bar lists every message (kept while the app runs, as the web's
    // queueOpen), and the message open in the reader/editor sheet.
    @SceneStorage("expandedQueueSessions") private var expandedQueueSessions = ""
    @State private var queuedSheet: QueuedMessageSheetRequest?
    /// Height of the expanded queue's rows, so its scroll view takes no more room than they need.
    @State private var queueRowsHeight: CGFloat?

    /// Base branch of a session in a hidden workspace, keyed by session ID: the companion does not poll hidden
    /// workspaces' folders, so their sessions ask `worktree_status` once (the web's `S.wtBase`). "" while unknown.
    @State private var hiddenWorktreeBase: [String: String] = [:]

    public init(
        store: AppStore,
        session: SessionSummary,
        text: Binding<String>,
        attachments: Binding<[PendingImageAttachment]>,
        pdfAttachments: Binding<[PendingPdfAttachment]>,
        isExpanded: Binding<Bool> = .constant(false),
        questionMaxHeight: CGFloat,
        onOpenModes: @escaping () -> Void,
        onOpenBtw: @escaping () -> Void
    ) {
        self.store = store
        self.session = session
        self._text = text
        self._attachments = attachments
        self._pdfAttachments = pdfAttachments
        self._isExpanded = isExpanded
        self.questionMaxHeight = questionMaxHeight
        self.onOpenModes = onOpenModes
        self.onOpenBtw = onOpenBtw
    }

    /// Landscape on a phone: little height, so the field grows less and secondary rows give way to the keyboard.
    private var isHeightCompact: Bool { verticalSizeClass == .compact }

    /// While typing in landscape, only the field and its send controls stay, so the transcript keeps some room.
    private var showsSecondaryRows: Bool {
        isExpanded || !(isHeightCompact && isInputFocused)
    }

    /// Lines the draft takes, newlines plus a rough wrap estimate; past `expandHintLines` the full editor is suggested.
    private var estimatedDraftLines: Int {
        guard text.count > 120 || text.contains("\n") else { return 1 }
        return text.split(separator: "\n", omittingEmptySubsequences: false)
            .reduce(0) { $0 + max(1, ($1.count + 39) / 40) }
    }

    private static let expandHintLines = 8

    private var showsExpandHint: Bool {
        !isExpanded && !expandHintDismissed && estimatedDraftLines > Self.expandHintLines
    }

    private func setExpanded(_ expanded: Bool) {
        guard expanded != isExpanded else { return }
        withAnimation(OMPMotion.standard(reduceMotion)) { isExpanded = expanded }
        if expanded { isInputFocused = true }
        store.notificationManager.triggerHaptic(.selection)
    }

    /// Grows the composer into a full-height editor, or back; the text and attachments stay as they are.
    private var expandToggle: some View {
        Button {
            setExpanded(!isExpanded)
        } label: {
            Image(systemName: isExpanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(isExpanded || showsExpandHint ? palette.accent : palette.muted)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isExpanded ? "Collapse editor" : "Expand editor")
    }

    /// The round send/steer button: a filled circle in a 44pt hit area.
    private func sendGlyph(tint: Color, enabled: Bool) -> some View {
        Image(systemName: "arrow.up")
            .font(OMPFont.body.weight(.bold))
            .foregroundStyle(enabled ? palette.accentForeground : palette.muted)
            .frame(width: 34, height: 34)
            .background(tint, in: Circle())
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private func toolbarGlyph(_ systemImage: String) -> some View {
        Image(systemName: systemImage)
            .font(OMPFont.body)
            .foregroundStyle(palette.muted)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    @State private var confirmingLiveVoice = false

    private func voiceAction(_ action: String) {
        let id = session.id
        // This phone's own audio follows its buttons at once; ending the call works without a connection too.
        let isHere = store.liveAudio.sessionID == id
        if isHere, action == "stop" { store.liveAudio.close() }
        guard store.canPerformMutatingActions, let client = store.activeClient else { return }
        if action == "start", store.refusesSecondCall(in: id) { return }
        if isHere, action == "mute" { store.liveAudio.mute() }
        Task {
            do {
                let next: SessionSummary
                if action == "stop" {
                    next = try await client.stopCommands(sessionId: id, runKey: "live")
                } else {
                    next = try await client.sendSessionPrompt(sessionId: id, type: "prompt", message: "/live \(action)", control: true)
                }
                if isHere, action == "mute" || action == "unmute" { store.liveAudio.settleMute(action == "mute") }
                store.integrateSession(next, from: client)
                if action == "start" { store.startPolling() }
            } catch {
                if isHere, action == "mute" { store.liveAudio.settleMute(false) }
                store.showToast(error.localizedDescription, isError: true)
            }
        }
    }

    /// Starts `/live` on this iPhone's microphone and speaker.
    private func startPhoneCall() {
        guard store.canPerformMutatingActions, let client = store.activeClient else { return }
        let id = session.id
        if store.refusesSecondCall(in: id) { return }
        Task {
            do {
                try await store.liveAudio.start(sessionID: id, client: client)
            } catch {
                store.showToast(error.localizedDescription, isError: true)
            }
            store.startPolling()
        }
    }

    private func voiceBar(_ call: LiveVoiceCall) -> some View {
        let live = store.liveAudio
        let isHere = live.callID == call.id
        let lines = session._widgets?["live"] ?? []
        return VStack(alignment: .leading, spacing: OMPSpace.xs) {
            Text(lines.first ?? call.phase)
                .font(OMPFont.meta.weight(.semibold))
                .lineLimit(1)
            Group {
                if let heard = lines.dropFirst().first {
                    Text(verbatim: heard)
                } else if isHere {
                    Text("Audio on this iPhone")
                } else if let phone = call.remote {
                    Text("Audio on \(phone)")
                } else {
                    Text("Audio on the companion computer")
                }
            }
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .truncationMode(.head)
            HStack(spacing: OMPSpace.xs) {
                VStack(spacing: OMPSpace.xs) {
                    ProgressView(value: min(1, sqrt((isHere ? live.input : call.input) * 5))).accessibilityLabel("Microphone level")
                    ProgressView(value: min(1, sqrt((isHere ? live.output : call.output) * 5))).tint(palette.green).accessibilityLabel("Speaker level")
                }
                .frame(maxWidth: 100)
                Spacer(minLength: 0)
                // The computer's devices; a call on this phone uses the phone's own.
                if !isHere {
                    Button { voiceAction("mic") } label: { toolbarGlyph("mic") }
                        .accessibilityLabel("Choose microphone: \(call.microphone ?? "System default")")
                        .disabled(!call.ready)
                    Button { voiceAction("speaker") } label: { toolbarGlyph("speaker.wave.2") }
                        .accessibilityLabel("Choose speaker: \(call.speaker ?? "System default")")
                        .disabled(!call.ready)
                }
                Button { voiceAction(call.muted ? "unmute" : "mute") } label: {
                    // The icon shows the microphone's state; the label names what a tap does.
                    toolbarGlyph(call.muted ? "mic.slash.fill" : "mic.fill")
                }
                .accessibilityLabel(call.muted ? "Unmute" : "Mute")
                Button { voiceAction("stop") } label: {
                    Image(systemName: "phone.down.fill").foregroundStyle(palette.red).frame(width: 44, height: 44)
                }
                .accessibilityLabel("End call")
            }
            .buttonStyle(.plain)
            .disabled(!store.canPerformMutatingActions)
        }
        .padding(.horizontal, OMPSpace.md)
    }

    private var commands: [SlashCommandInfo] {
        store.commandsBySession[session.id] ?? []
    }

    private var slashQuery: String? {
        guard text.hasPrefix("/") else { return nil }
        let body = String(text.dropFirst())
        // Stop matching once user passes command + args unless typing a subcommand
        let parts = body.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
        if parts.count > 2 { return nil }
        if text.contains("\n") { return nil }
        return body.lowercased()
    }

    private var filteredCommands: [(command: SlashCommandInfo, subcommand: SlashSubcommandInfo?)] {
        guard let q = slashQuery else { return [] }
        let parts = q.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: false)
        let cmdPart = String(parts.first ?? "")
        let subPart = parts.count > 1 ? String(parts[1]) : nil

        var results: [(SlashCommandInfo, SlashSubcommandInfo?)] = []
        for cmd in commands {
            let matchesName = cmdPart.isEmpty
                || cmd.name.lowercased().contains(cmdPart)
                || (cmd.aliases?.contains(where: { $0.lowercased().contains(cmdPart) }) ?? false)

            if let subPart {
                if cmd.name.lowercased() == cmdPart, let subs = cmd.subcommands {
                    for sub in subs where subPart.isEmpty || sub.name.lowercased().contains(subPart) || (sub.description?.lowercased().contains(subPart) ?? false) {
                        results.append((cmd, sub))
                    }
                }
            } else if matchesName {
                results.append((cmd, nil))
            }
        }
        return Array(results.prefix(20))
    }

    private var activeMentionRangeAndQuery: (range: Range<String.Index>, query: String)? {
        guard !text.isEmpty else { return nil }
        // Find trailing `@token` at end of string
        guard let atIdx = text.lastIndex(of: "@") else { return nil }
        if atIdx > text.startIndex {
            let prev = text[text.index(before: atIdx)]
            if !prev.isWhitespace && !prev.isNewline { return nil }
        }
        let after = text.index(after: atIdx)
        let token = String(text[after...])
        if token.contains(where: { $0.isWhitespace || $0.isNewline }) { return nil }
        return (atIdx..<text.endIndex, token)
    }

    /// While the PC is unreachable a message still goes: into the outbox, sent once the PC answers.
    private var canSend: Bool {
        let hasText = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return (hasText || hasAttachments) && !isSending && videoUploader.uploads.isEmpty && store.canComposePrompts
    }

    private var placeholder: String {
        if session.composerRequest != nil { return String(localized: "Or type your own answer", bundle: .main) }
        if !store.canPerformMutatingActions, store.connectionStatus != .connecting {
            return String(localized: "PC unreachable: messages wait on this phone…", bundle: .main)
        }
        if session.isWorking { return String(localized: "Steer mid-turn or queue follow-up…", bundle: .main) }
        return session.isClaude
            ? String(localized: "Message Claude Code (/ commands, @ files)…", bundle: .main)
            : session.isAgy
            ? String(localized: "Message Antigravity CLI (/ commands, @ files)…", bundle: .main)
            : session.isCodex
            ? String(localized: "Message Codex (/ commands, @ files)…", bundle: .main)
            : String(localized: "Message OMP (/ commands, @ files)…", bundle: .main)
    }

    private var hasAttachments: Bool {
        !attachments.isEmpty || !pdfAttachments.isEmpty
    }

    /// Base64 the composer holds, images and PDFs together (the host's 45 MB `DRAFT_ATTACH_MAX`).
    private var totalAttachmentsBytes: Int {
        attachments.reduce(0) { $0 + $1.base64Data.utf8.count } + pdfAttachments.reduce(0) { $0 + $1.base64Data.utf8.count }
    }

    /// Names drafts tell attachments apart by; each must be unique across images and PDFs.
    private var attachmentNames: Set<String> {
        Set(attachments.map(\.name) + pdfAttachments.map(\.name))
    }

    private var attachmentIDs: Set<UUID> {
        Set(attachments.map(\.id) + pdfAttachments.map(\.id))
    }

    private var estimatedPromptTokens: Int {
        let imgTokens = attachments.reduce(0) { $0 + $1.estimatedTokens }
        let pdfTokens = pdfAttachments.reduce(0) { $0 + $1.estimatedTokens }
        let txtTokens = max(0, (text.utf8.count + 3) / 4)
        return imgTokens + pdfTokens + txtTokens
    }

    /// The web's `COMMIT_RELATED`.
    private static let commitRelatedPrompt = "Commit only the changes related to your work in this session. Leave unrelated changes in this folder uncommitted. Use a clear commit message and report the commit."

    /// The web's `MERGE_INTO_BASE`.
    private static func mergeIntoBasePrompt(branch: String, base: String) -> String {
        "Commit this worktree’s changes on \(branch) with a clear message, then merge \(branch) into \(base) in the project folder found via `git worktree list`. Fetch and merge any new remote \(base) commits. Do not push. For each merge, resolve conflicts by reviewing both sides and preserving each side’s intent. Run existing checks where practical and complete each merge. Ask only if a conflict needs my decision. Report commits, merges and conflict resolutions. Confirm \(base) is ready to push and remains unpushed."
    }

    /// The omp-web/ branch of an isolated session, which "Merge into <base>" merges; nil hides the button (web `mergeButton`).
    private var pushableBranch: String? {
        guard session.isolated == true, session.isolation != "copy", let branch = session.branch, branch.hasPrefix("omp-web/") else { return nil }
        return branch
    }

    /// The session's project is hidden, so its base comes from `worktree_status` rather than the polled project branch.
    private var needsWorktreeBaseLookup: Bool {
        pushableBranch != nil && store.project(for: session)?.hidden == true
    }

    /// The branch checked out in the project folder (web `pushBase`); a detached HEAD or a folder outside git names none,
    /// and then the button says main.
    private var pushBase: String {
        let base: String
        if needsWorktreeBaseLookup {
            base = hiddenWorktreeBase[session.id] ?? ""
        } else {
            let b = store.project(for: session)?.branch ?? ""
            base = b == "detached" || b == "workspace" ? "" : b
        }
        return base.isEmpty ? "main" : base
    }

    /// "(queued until it finishes)" in the web's button titles: while OMP works the prompt goes as a follow-up.
    private var quickPromptQueues: Bool {
        session.status == .running || session.status == .queued
    }

    /// The pending question and the composer read as one container. The composer gives way where nothing can be sent: on a
    /// read-only device, and to Take over while a terminal has this session open (Claude Code or OMP).
    public var body: some View {
        VStack(spacing: 0) {
            if isLocked {
                if hasQuestion { questionAlone }
                if let live = session._cliLive, !store.isReadOnlyDevice {
                    CliLiveComposerLock(store: store, session: session, live: live)
                }
            } else {
                composer
            }
        }
        // A locked composer has no editor to fill the screen with: give the transcript back.
        .onChange(of: isLocked) { _, locked in
            if locked { isExpanded = false }
        }
        // Other answer in the inbox: the session opens ready to type.
        .task(id: landsOnAnswer) {
            guard landsOnAnswer else { return }
            try? await Task.sleep(nanoseconds: SessionLanding.settleNanoseconds)
            guard !Task.isCancelled else { return }
            if !isLocked { isInputFocused = true }
            store.sessionLanding = nil
        }
        // A Codex session's chips list the models and efforts Codex offers (GET /api/codex), read once per connection.
        .task(id: session.isCodex) {
            if session.isCodex && store.codexStatus == nil { await store.refreshCodexStatus() }
        }
    }

    private var isLocked: Bool { store.isReadOnlyDevice || session._cliLive != nil }

    private var landsOnAnswer: Bool {
        store.sessionLanding == SessionLanding(sessionID: session.id, place: .answer)
    }

    // MARK: - Pending question

    private var hasQuestion: Bool { !(session.uiRequests?.isEmpty ?? true) }

    /// The question where there is no composer under it.
    private var questionAlone: some View {
        PendingQuestionPanel(store: store, session: session, composerRequestID: nil, maxHeight: questionMaxHeight)
            .background(palette.card)
            .clipShape(RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                    .stroke(palette.borderStrong, lineWidth: 1)
                    .allowsHitTesting(false)
            )
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.sm)
            .background(palette.surface)
            .overlay(alignment: .top) {
                Rectangle().fill(palette.border).frame(height: 1)
            }
    }

    private var canAnswer: Bool {
        !isSending && store.canPerformMutatingActions
            && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Answer in place of the send button. While the session works, holding it still steers the turn or queues a message.
    @ViewBuilder
    private func answerControls(for request: UIRequest) -> some View {
        if session.isWorking {
            HStack(spacing: OMPSpace.xs) {
                stopButton
                Menu {
                    sendMenuItems
                } label: {
                    answerLabel
                } primaryAction: {
                    Task { await submitAnswer(to: request) }
                }
                .disabled(!canSend)
                .accessibilityHint("Touch and hold to steer the turn or queue a message instead.")
            }
        } else {
            Button {
                Task { await submitAnswer(to: request) }
            } label: {
                answerLabel
            }
            .buttonStyle(.plain)
            .disabled(!canAnswer)
        }
    }

    private var answerLabel: some View {
        HStack(spacing: OMPSpace.xs) {
            if isSending { ProgressView().controlSize(.small) }
            Text("Answer")
                .lineLimit(1)
        }
        .font(OMPFont.body.weight(.semibold))
        .foregroundStyle(canAnswer ? palette.accentForeground : palette.muted)
        .padding(.horizontal, OMPSpace.md)
        .frame(minHeight: 34)
        .background(canAnswer ? palette.accent : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        .frame(minHeight: 44)
        .padding(.trailing, OMPSpace.xs)
        .fixedSize()
        .contentShape(Rectangle())
    }

    /// Sends the text as the question's answer. It stays in the field until the answer is in; attachments stay for the next
    /// message, since an answer takes text only.
    private func submitAnswer(to request: UIRequest) async {
        guard canAnswer else { return }
        let typed = text
        isSending = true
        defer { isSending = false }
        do {
            let fields = request.answer(typing: typed.trimmingCharacters(in: .whitespacesAndNewlines))
            guard try await store.answerRequest(request.id, in: session.id, with: fields) else { return }
            store.notificationManager.triggerHaptic(.success)
            isInputFocused = false
            if text == typed {
                text = ""
                predictedSuffix = nil
                hasLocalUnpushedEdits = true
                scheduleDraftSave()
            }
            if isExpanded {
                withAnimation(OMPMotion.standard(reduceMotion)) { isExpanded = false }
            }
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    /// What the send button does: answers the question it stands under, steers a running turn, or sends a prompt.
    private func sendPrimary() async {
        if let request = session.composerRequest {
            await submitAnswer(to: request)
        } else {
            await dispatch(type: session.isWorking ? "steer" : "prompt")
        }
    }

    // MARK: - Field and send controls

    /// The text, its expand toggle and the send, steer, stop or answer controls.
    private var inputRow: some View {
        HStack(alignment: .bottom, spacing: 0) {
            PasteAwareTextField(
                placeholder: placeholder,
                text: $text,
                isFocused: $isInputFocused,
                maxLines: isHeightCompact ? 3 : 6,
                fillsHeight: isExpanded,
                onPasteAttachment: attachClipboardContent
            )
            .frame(maxHeight: isExpanded ? .infinity : nil)
            .padding(.leading, OMPSpace.md)
            .padding(.trailing, OMPSpace.md + 26)
            .padding(.vertical, OMPSpace.sm)
            .overlay(alignment: isExpanded ? .topTrailing : .bottomTrailing) {
                expandToggle
            }
            .disabled(!store.canComposePrompts)
            .onChange(of: text) { _, next in
                if next != lastSyncedText {
                    hasLocalUnpushedEdits = true
                    scheduleDraftSave()
                }
                if next.isEmpty { expandHintDismissed = false }
                handleMentionSearch(next)
                scheduleWordPrediction(next)
            }

            if let request = session.composerRequest {
                answerControls(for: request)
            } else {
                sendControls
            }
        }
        .frame(maxHeight: isExpanded ? .infinity : nil, alignment: .bottom)
    }

    @ViewBuilder
    private var sendControls: some View {
        if session.isWorking {
            HStack(spacing: OMPSpace.xs) {
                stopButton
                Menu {
                    sendMenuItems
                } label: {
                    sendGlyph(tint: canSend ? palette.accent : palette.raised, enabled: canSend)
                } primaryAction: {
                    Task { await sendPrimary() }
                }
                .disabled(!canSend)
                .accessibilityLabel("Steer turn or queue follow-up")
            }
        } else {
            Button {
                Task { await sendPrimary() }
            } label: {
                if isSending {
                    ProgressView()
                        .frame(width: 44, height: 44)
                } else {
                    sendGlyph(tint: canSend ? palette.accent : palette.raised, enabled: canSend)
                }
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("Send prompt")
        }
    }

    private var stopButton: some View {
        Button {
            Task { await store.abortActiveSession() }
        } label: {
            Image(systemName: "stop.fill")
                .font(OMPFont.body.weight(.bold))
                .foregroundStyle(palette.background)
                .frame(width: 34, height: 34)
                .background(palette.red, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Stop active turn")
    }

    /// The ways to send while a turn runs.
    @ViewBuilder
    private var sendMenuItems: some View {
        Button {
            Task { await dispatch(type: "steer") }
        } label: {
            Label("Steer Current Turn", systemImage: "arrow.triangle.turn.up.right.diamond")
        }
        Button {
            Task { await dispatch(type: "follow_up") }
        } label: {
            Label("Queue Follow-Up", systemImage: "text.append")
        }
        Button {
            Task { await dispatch(type: "interrupt") }
        } label: {
            Label("Stop & Send Immediately", systemImage: "bolt.circle")
        }
    }

    private var composer: some View {
        VStack(spacing: 0) {
            // Queued follow-up bar
            if let queued = session.queuedMessages, !queued.isEmpty {
                queuedMessagesBar(queued)
            }

            // Above-keyboard autocomplete sheets
            if !filteredCommands.isEmpty {
                slashAutocompleteBar
            } else if activeMentionRangeAndQuery != nil {
                fileMentionBar
            }

            if let suffix = predictedSuffix, !suffix.isEmpty {
                HStack(spacing: OMPSpace.sm) {
                    Text("Suggestion:")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                    Button {
                        acceptPrediction(suffix)
                    } label: {
                        Text(suffix)
                            .font(OMPFont.mono)
                            .foregroundStyle(palette.accent)
                            .lineLimit(1)
                            .padding(.horizontal, OMPSpace.sm)
                            .frame(minHeight: 28)
                            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.sm))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, OMPSpace.md)
                .background(palette.surface)
            }

            if showsExpandHint {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: "text.alignleft")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                    Text("Long prompt? Write it in the full editor.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        setExpanded(true)
                    } label: {
                        Text("Expand")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens a full-height editor for this message")
                    OMPIconButton("xmark", label: String(localized: "Dismiss the full editor suggestion", bundle: .main), tint: palette.muted) {
                        expandHintDismissed = true
                    }
                }
                .padding(.leading, OMPSpace.md)
                .background(palette.surface)
                .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
                .transition(.opacity)
            }

            // Attachments strip
            if hasAttachments {
                attachmentsStrip
            }
            if !videoUploader.uploads.isEmpty {
                VideoUploadStrip(uploads: videoUploader.uploads) { videoUploader.cancel($0) }
            }

            // Main composer card
            VStack(spacing: OMPSpace.xs) {
                if let call = session._live { voiceBar(call) }
                // One container: a pending question with its options, then the text and its controls.
                VStack(spacing: 0) {
                    if hasQuestion {
                        PendingQuestionPanel(
                            store: store,
                            session: session,
                            composerRequestID: session.composerRequest?.id,
                            maxHeight: questionMaxHeight
                        )
                        Rectangle().fill(palette.border).frame(height: 1)
                    }
                    inputRow
                }
                .frame(maxHeight: isExpanded ? .infinity : nil, alignment: .bottom)
                .background(palette.card)
                .clipShape(RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                        .stroke(isInputFocused ? palette.accentLine : palette.borderStrong, lineWidth: 1)
                        .allowsHitTesting(false)
                )
                .padding(.horizontal, OMPSpace.md)

                // Chip row: model, modes, context
                if showsSecondaryRows {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: OMPSpace.xs) {
                            if session.isClaude {
                                claudeChips
                            } else if session.isAgy {
                                agyChips
                            } else if session.isCodex {
                                codexChips
                            } else {
                                Button {
                                    showModelPicker = true
                                } label: {
                                    HStack(spacing: OMPSpace.xs) {
                                        Image(systemName: "cpu")
                                        Text(shortModelLabel)
                                            .lineLimit(1)
                                        if let th = session.thinkingChoice ?? session.thinking, !th.isEmpty {
                                            Text(verbatim: th)
                                                .foregroundStyle(palette.muted)
                                        }
                                    }
                                    .modifier(ComposerChip())
                                }
                                .buttonStyle(.plain)
                                .disabled(!store.canPerformMutatingActions)

                                if session._live == nil && session._unhosted?.contains("live") != true {
                                    Button { confirmingLiveVoice = true } label: {
                                        Label("Live", systemImage: "mic").modifier(ComposerChip())
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(!store.canPerformMutatingActions || store.liveAudio.sessionID == session.id)
                                    .accessibilityLabel("Start live voice")
                                    .alert("Start live voice?", isPresented: $confirmingLiveVoice) {
                                        Button("Talk on this iPhone") { startPhoneCall() }
                                        Button("Use the computer’s microphone") { voiceAction("start") }
                                        Button("Cancel", role: .cancel) {}
                                    } message: {
                                        Text("Talk through this iPhone’s microphone and speaker, or through the companion computer’s.")
                                    }
                                }

                                Button(action: onOpenModes) {
                                    HStack(spacing: OMPSpace.xs) {
                                        Image(systemName: "slider.horizontal.3")
                                        Text("Modes")
                                        if session.autoApprove == true {
                                            Text("Auto")
                                                .foregroundStyle(palette.green)
                                        }
                                        if session.planMode?.enabled == true {
                                            Text("Plan")
                                                .foregroundStyle(palette.violet)
                                        }
                                        if session.isVibeActive {
                                            Text("Vibe")
                                                .foregroundStyle(palette.cyan)
                                        }
                                    }
                                    .modifier(ComposerChip())
                                }
                                .buttonStyle(.plain)

                                Button(action: onOpenBtw) {
                                    HStack(spacing: OMPSpace.xs) {
                                        Image(systemName: "bubble.left.and.text.bubble.right")
                                        Text("/btw")
                                        if let cnt = session._btw?.count, cnt > 0 {
                                            Text("\(cnt)")
                                                .foregroundStyle(palette.accent)
                                        }
                                    }
                                    .modifier(ComposerChip())
                                }
                                .buttonStyle(.plain)
                            }

                            Button {
                                Task { await sendOrQueue(Self.commitRelatedPrompt) }
                            } label: {
                                HStack(spacing: OMPSpace.xs) {
                                    Image(systemName: "checkmark.seal")
                                    Text("Commit")
                                }
                                .modifier(ComposerChip())
                            }
                            .buttonStyle(.plain)
                            .disabled(isSending || !store.canComposePrompts)
                            .accessibilityLabel("Commit related changes")
                            .accessibilityHint(quickPromptQueues
                                ? "Asks OMP to commit only the changes from its work in this session (queued until it finishes)"
                                : "Asks OMP to commit only the changes from its work in this session")

                            // A folder copy has no branch in the project folder to merge into: its changes are applied from
                            // Changes › Copy (the web's Finish copy), which this opens.
                            if session.isolated == true, session.isolation == "copy", session.copying != true, session.copyFailed == nil {
                                Button {
                                    store.openCopyFinishFor = session.id
                                    Task { await store.selectSession(session.id, tab: .changes) }
                                } label: {
                                    HStack(spacing: OMPSpace.xs) {
                                        Image(systemName: "square.and.arrow.down.on.square")
                                        Text("Apply to folder")
                                            .lineLimit(1)
                                    }
                                    .modifier(ComposerChip())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Apply to folder")
                                .accessibilityHint("Reviews the changes in this folder copy and applies them to \(session.copyOf ?? "the project folder")")
                            }

                            if session.copying == true {
                                Button {
                                    Task {
                                        do {
                                            try await store.activeClient?.cancelCopy(sessionId: session.id)
                                            await store.forceSync()
                                        } catch {
                                            store.showToast(error.localizedDescription, isError: true)
                                        }
                                    }
                                } label: {
                                    HStack(spacing: OMPSpace.xs) {
                                        ProgressView().controlSize(.mini)
                                        Text("Copying the folder")
                                            .lineLimit(1)
                                        Text("Cancel")
                                            .fontWeight(.semibold)
                                    }
                                    .modifier(ComposerChip(foreground: palette.amber, background: palette.amberSoft))
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Copying the folder. Cancel")
                                .accessibilityHint("Stops the copy and removes this session; the project folder is not touched")
                            }

                            if let branch = pushableBranch {
                                let base = pushBase
                                Button {
                                    Task { await sendOrQueue(Self.mergeIntoBasePrompt(branch: branch, base: base)) }
                                } label: {
                                    HStack(spacing: OMPSpace.xs) {
                                        Image(systemName: "arrow.triangle.merge")
                                        Text("Merge into \(base)")
                                            .lineLimit(1)
                                    }
                                    .modifier(ComposerChip())
                                }
                                .buttonStyle(.plain)
                                .disabled(isSending || !store.canComposePrompts)
                                .accessibilityLabel("Merge into \(base)")
                                .accessibilityHint(quickPromptQueues
                                    ? "Asks OMP to commit this worktree's changes on \(branch) and merge it into \(base), resolving any conflicts, leaving \(base) ready to push without pushing it (queued until it finishes)"
                                    : "Asks OMP to commit this worktree's changes on \(branch) and merge it into \(base), resolving any conflicts, leaving \(base) ready to push without pushing it")
                            }

                            Button {
                                showUsageSheet = true
                            } label: {
                                HStack(spacing: OMPSpace.xs) {
                                    Image(systemName: "gauge.with.needle")
                                    Text("Usage")
                                }
                                .modifier(ComposerChip())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Provider usage and quota for the selected model")

                            if let pct = session.contextPercent {
                                HStack(spacing: OMPSpace.xs) {
                                    Image(systemName: "chart.pie")
                                    Text("\(Int(pct.rounded()))% ctx")
                                        .monospacedDigit()
                                }
                                .modifier(ComposerChip(
                                    foreground: pct >= 85 ? palette.red : palette.muted,
                                    background: pct >= 85 ? palette.redSoft : Color.clear
                                ))
                            }
                        }
                        .padding(.horizontal, OMPSpace.md)
                    }
                }

                // Attachment & utility toolbar
                if showsSecondaryRows {
                    HStack(spacing: 0) {
                        PhotosPicker(selection: $photoItems, maxSelectionCount: 6, matching: .any(of: [.images, .videos])) {
                            toolbarGlyph("photo.on.rectangle")
                        }
                        .disabled(!store.canComposePrompts)
                        .onChange(of: photoItems) { _, items in
                            Task { await loadPickedPhotos(items) }
                        }
                        .accessibilityLabel("Attach photos or videos")

                        Button {
                            showCamera = true
                        } label: {
                            toolbarGlyph("camera")
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.canComposePrompts)
                        .accessibilityLabel("Take photo")

                        Button {
                            showFileImporter = true
                        } label: {
                            toolbarGlyph("paperclip")
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.canComposePrompts)
                        .accessibilityLabel("Attach image or PDF file")

                        Button {
                            pasteClipboardAttachment()
                        } label: {
                            toolbarGlyph("doc.on.clipboard")
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.canComposePrompts)
                        .accessibilityLabel("Paste image or PDF from clipboard")

                        // A draft of only images enhances too (as on the web); PDFs alone do not, enhance takes images.
                        if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty {
                            Button {
                                // The sheet has no text input; drop the composer's focus so the keyboard does not
                                // stay up over the enhanced draft.
                                isInputFocused = false
                                showEnhanceSheet = true
                            } label: {
                                Label("Enhance", systemImage: "sparkles")
                                    .font(OMPFont.meta.weight(.semibold))
                                    .foregroundStyle(palette.accent)
                                    .padding(.horizontal, OMPSpace.sm)
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(!store.canPerformMutatingActions)
                        }

                        Spacer(minLength: OMPSpace.sm)

                        if estimatedPromptTokens > 0 {
                            Text("~\(CompanionFormatters.formatTokens(estimatedPromptTokens)) tok")
                                .font(OMPFont.count)
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                        }
                    }
                    .padding(.horizontal, OMPSpace.sm)
                }
            }
            .padding(.top, OMPSpace.sm)
            .padding(.bottom, showsSecondaryRows ? 0 : OMPSpace.sm)
            .frame(maxHeight: isExpanded ? .infinity : nil, alignment: .bottom)
            .background(palette.surface)
            .overlay(alignment: .top) {
                Rectangle().fill(palette.border).frame(height: 1)
            }
            .task(id: needsWorktreeBaseLookup ? session.id : nil) {
                guard needsWorktreeBaseLookup, hiddenWorktreeBase[session.id] == nil,
                      let client = store.activeClient else { return }
                hiddenWorktreeBase[session.id] = ""
                if let status = try? await client.fetchWorktreeStatus(sessionId: session.id) {
                    hiddenWorktreeBase[session.id] = status.base ?? ""
                }
            }
            .background {
                // Cmd+Return sends (or steers while working); Escape leaves the full editor.
                VStack {
                    Button("Send prompt") {
                        Task { await sendPrimary() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!canSend)
                    if isExpanded && !session.isWorking {
                        Button("Collapse editor") { setExpanded(false) }
                            .keyboardShortcut(.escape, modifiers: [])
                    }
                }
                .frame(width: 0, height: 0)
                .opacity(0)
                .accessibilityHidden(true)
            }
        }
        .sheet(isPresented: $showModelPicker) {
            ModelPickerSheet(
                store: store,
                selectedModel: session.effectiveModelSelector ?? "",
                selectedThinking: session.thinkingChoice ?? session.thinking ?? ""
            ) { model, thinking in
                Task {
                    guard let client = store.activeClient else { return }
                    if let updated = try? await client.setModel(
                        sessionId: session.id,
                        model: model.isEmpty ? nil : model,
                        thinking: thinking.isEmpty ? nil : thinking
                    ) {
                        store.integrateSession(updated, from: client)
                    }
                }
            }
        }
        .sheet(isPresented: $showEnhanceSheet) {
            PromptEnhanceSheet(
                store: store,
                originalText: text,
                sessionId: session.id,
                path: session.cwd,
                model: session.effectiveModelSelector,
                thinking: session.thinkingChoice ?? session.thinking,
                images: attachments
            ) { enhanced in
                text = enhanced
                hasLocalUnpushedEdits = true
                scheduleDraftSave()
            }
        }
        .sheet(isPresented: $showUsageSheet) {
            UsagePopoverSheet(store: store, session: session)
        }
        #if canImport(UIKit)
        .sheet(isPresented: $showCamera) {
            CameraImagePicker { img in
                do {
                    let att = try ImageAttachmentProcessor.processUIImage(img, existingBase64Bytes: totalAttachmentsBytes)
                    attachments.append(att)
                    hasLocalUnpushedEdits = true
                    scheduleDraftSave()
                } catch {
                    store.showToast(error.localizedDescription, isError: true)
                }
            }
        }
        #endif
        .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.image, .pdf], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result {
                Task { await loadFiles(urls) }
            }
        }
        .sheet(item: $queuedSheet) { request in
            QueuedMessageSheet(store: store, sessionID: session.id, item: request.item, startEditing: request.startEditing)
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .task(id: session.id) {
            hasLocalUnpushedEdits = false
            lastAppliedDraftAt = 0
            predictedSuffix = nil
            await pullDraftFromHost(force: true)
            await store.refreshCommandsIfNeeded(for: session.id)
            await applyEditorTextIfNeeded()
        }
        .onChange(of: sessionDraftTimestamp) { oldAt, newAt in
            // A change this composer did not save: the host's attachments are no longer known.
            if newAt != lastAppliedDraftAt { lastSyncedAttachmentIDs = nil }
            guard !hasLocalUnpushedEdits, !isSending else { return }
            if let newAt {
                if newAt > lastAppliedDraftAt { Task { await pullDraftFromHost(force: false) } }
            } else if oldAt != nil, store.snapshot.drafts != nil {
                // The host dropped this draft: another device sent (or cleared) it.
                lastSyncedText = ""
                text = ""
                attachments = []
                pdfAttachments = []
                lastAppliedDraftAt = 0
            }
        }
        .onChange(of: session._editorText?.id) { _, _ in
            Task { await applyEditorTextIfNeeded() }
        }
        .onChange(of: store.canPerformMutatingActions) { _, online in
            // Edits made while the PC was unreachable (or a message queued then) go up as soon as it answers.
            if online, hasLocalUnpushedEdits { scheduleDraftSave() }
        }
    }

    // MARK: - Claude Code chips

    /// A Claude Code session's chips (the web composer's): model and effort, the permission mode picked directly, and
    /// auto-approve. OMP's Modes and /btw have no Claude Code counterpart.
    @ViewBuilder
    private var claudeChips: some View {
        let model = session.claudeModelID
        let effort = ClaudeCode.effort(session.thinkingChoice)
        let shownEffort = effort ?? ClaudeCode.effort(store.claudeStatus?.prefs?.effort)
        let mode = session.claudePermissionMode(defaultMode: store.claudeStatus?.prefs?.permissionMode)
        let bypass = mode == "bypassPermissions"

        Menu {
            Section("Model") {
                ForEach(ClaudeCode.models) { m in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: m.id, thinking: nil) } }
                    } label: {
                        if m.id == model { Label(m.label, systemImage: "checkmark") } else { Text(m.label) }
                    }
                }
            }
            Section("Effort") {
                Button {
                    Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: model, thinking: "default") } }
                } label: {
                    if effort == nil { Label("Default", systemImage: "checkmark") } else { Text("Default") }
                }
                ForEach(ClaudeCode.efforts, id: \.self) { level in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: model, thinking: level) } }
                    } label: {
                        if effort == level { Label(level, systemImage: "checkmark") } else { Text(level) }
                    }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "cpu")
                Text(verbatim: ClaudeCode.modelLabel(model))
                    .lineLimit(1)
                if let shownEffort {
                    Text(verbatim: shownEffort)
                        .foregroundStyle(palette.muted)
                }
            }
            .modifier(ComposerChip())
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Claude model and effort")

        Menu {
            ForEach(ClaudeCode.permissionModes) { m in
                Button {
                    Task { await runClaudeCommand { try await $0.setPermissionMode(sessionId: session.id, mode: m.id) } }
                } label: {
                    if m.id == mode { Label(m.label, systemImage: "checkmark") } else { Text(m.label) }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: bypass ? "exclamationmark.shield" : "shield")
                Text(verbatim: ClaudeCode.permissionLabel(mode))
                    .lineLimit(1)
            }
            .modifier(ComposerChip(
                foreground: bypass ? palette.red : palette.foreground,
                background: bypass ? palette.redSoft : palette.raised,
                stroke: bypass ? palette.red : palette.border
            ))
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Permission mode: \(ClaudeCode.permissionLabel(mode))")

        Button {
            let next = session.autoApprove != true
            Task { await runClaudeCommand { try await $0.setAutoApprove(sessionId: session.id, enabled: next) } }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "checkmark.circle")
                Text("Auto-approve")
                if session.autoApprove == true {
                    Text("On")
                        .foregroundStyle(palette.green)
                }
            }
            .modifier(ComposerChip())
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel(session.autoApprove == true ? "Auto-approve on" : "Auto-approve off")
    }

    /// A Codex CLI session's chips: model and reasoning effort (each model lists the efforts it takes), mode, Auto-approve.
    @ViewBuilder
    private var codexChips: some View {
        let status = store.codexStatus
        let models = status?.models?.isEmpty == false ? status!.models! : CodexCLI.defaultModels
        let model = session.codexModelID
        let effort = CodexCLI.effort(session.thinkingChoice)
        let shownEffort = effort ?? CodexCLI.effort(status?.prefs?.effort)
        let mode = session.codexPermissionMode(defaultMode: status?.prefs?.permissionMode)
        let full = mode == "bypassPermissions"

        Menu {
            Section("Model") {
                Button {
                    Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: "default", thinking: nil) } }
                } label: {
                    let label = CodexCLI.modelLabel("", models: models, configured: status?.prefs?.model)
                    if model.isEmpty { Label(label, systemImage: "checkmark") } else { Text(verbatim: label) }
                }
                ForEach(models) { m in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: m.id, thinking: nil) } }
                    } label: {
                        if m.id == model { Label(m.label, systemImage: "checkmark") } else { Text(verbatim: m.label) }
                    }
                }
            }
            Section("Effort") {
                Button {
                    Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: nil, thinking: "default") } }
                } label: {
                    if effort == nil { Label("Default", systemImage: "checkmark") } else { Text("Default") }
                }
                ForEach(CodexCLI.modelEfforts(model, models: models), id: \.self) { level in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: nil, thinking: level) } }
                    } label: {
                        if effort == level { Label(level, systemImage: "checkmark") } else { Text(verbatim: level) }
                    }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "cpu")
                Text(verbatim: CodexCLI.modelLabel(model, models: models, configured: status?.prefs?.model))
                    .lineLimit(1)
                if let shownEffort {
                    Text(verbatim: shownEffort)
                        .foregroundStyle(palette.muted)
                }
            }
            .modifier(ComposerChip())
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Codex model and effort")

        Menu {
            ForEach(CodexCLI.modes) { m in
                Button {
                    Task { await runClaudeCommand { try await $0.setPermissionMode(sessionId: session.id, mode: m.id) } }
                } label: {
                    if m.id == mode {
                        Label { Text(verbatim: m.label); Text(verbatim: m.detail) } icon: { Image(systemName: "checkmark") }
                    } else {
                        Text(verbatim: m.label)
                        Text(verbatim: m.detail)
                    }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: full ? "exclamationmark.shield" : mode == "plan" ? "list.bullet.clipboard" : "shield")
                Text(verbatim: CodexCLI.modeLabel(mode))
                    .lineLimit(1)
            }
            .modifier(ComposerChip(
                foreground: full ? palette.red : palette.foreground,
                background: full ? palette.redSoft : palette.raised,
                stroke: full ? palette.red : palette.border
            ))
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Mode: \(CodexCLI.modeLabel(mode))")
        .accessibilityHint(Text(verbatim: CodexCLI.modeDetail(mode)))

        Button {
            let next = session.autoApprove != true
            Task { await runClaudeCommand { try await $0.setAutoApprove(sessionId: session.id, enabled: next) } }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "checkmark.circle")
                Text("Auto-approve")
                if session.autoApprove == true {
                    Text("On")
                        .foregroundStyle(palette.green)
                }
            }
            .modifier(ComposerChip())
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel(session.autoApprove == true ? "Auto-approve on" : "Auto-approve off")
    }

    @ViewBuilder
    private var agyChips: some View {
        let models = store.agyStatus?.models ?? AntigravityCLI.defaultModels
        let model = session.agyModelID
        let effort = AntigravityCLI.effort(session.thinkingChoice)
        let shownEffort = effort ?? AntigravityCLI.effort(store.agyStatus?.prefs?.effort)
        let mode = session.agyPermissionMode(defaultMode: store.agyStatus?.prefs?.permissionMode)
        let bypass = mode == "bypassPermissions"

        Menu {
            Section("Model") {
                ForEach(models) { m in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: m.id, thinking: nil) } }
                    } label: {
                        if m.id == model { Label(m.label, systemImage: "checkmark") } else { Text(m.label) }
                    }
                }
            }
            Section("Effort") {
                Button {
                    Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: model, thinking: "default") } }
                } label: {
                    if effort == nil { Label("Default", systemImage: "checkmark") } else { Text("Default") }
                }
                ForEach(AntigravityCLI.efforts, id: \.self) { level in
                    Button {
                        Task { await runClaudeCommand { try await $0.setModel(sessionId: session.id, model: model, thinking: level) } }
                    } label: {
                        if effort == level { Label(level, systemImage: "checkmark") } else { Text(level) }
                    }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "cpu")
                Text(verbatim: AntigravityCLI.modelLabel(model, models: models))
                    .lineLimit(1)
                if let shownEffort {
                    Text(verbatim: shownEffort)
                        .foregroundStyle(palette.muted)
                }
            }
            .modifier(ComposerChip())
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Antigravity model and effort")

        Menu {
            ForEach(AntigravityCLI.permissionModes) { m in
                Button {
                    Task { await runClaudeCommand { try await $0.setPermissionMode(sessionId: session.id, mode: m.id) } }
                } label: {
                    if m.id == mode { Label(m.label, systemImage: "checkmark") } else { Text(m.label) }
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: bypass ? "exclamationmark.shield" : "shield")
                Text(verbatim: AntigravityCLI.permissionLabel(mode))
                    .lineLimit(1)
            }
            .modifier(ComposerChip(
                foreground: bypass ? palette.red : palette.foreground,
                background: bypass ? palette.redSoft : palette.raised,
                stroke: bypass ? palette.red : palette.border
            ))
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Permission mode: \(AntigravityCLI.permissionLabel(mode))")

        Button {
            let next = session.autoApprove != true
            Task { await runClaudeCommand { try await $0.setAutoApprove(sessionId: session.id, enabled: next) } }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "checkmark.circle")
                Text("Auto-approve")
                if session.autoApprove == true {
                    Text("On")
                        .foregroundStyle(palette.green)
                }
            }
            .modifier(ComposerChip())
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel(session.autoApprove == true ? "Auto-approve on" : "Auto-approve off")
    }

    private func runClaudeCommand(_ op: (CompanionClient) async throws -> SessionSummary) async {
        guard let client = store.activeClient else { return }
        do {
            store.integrateSession(try await op(client), from: client)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private var shortModelLabel: String {
        if let m = session.model, !m.isEmpty {
            return m.split(separator: "/").last.map(String.init) ?? m
        }
        return "Model"
    }

    private var sessionDraftTimestamp: Double? {
        store.snapshot.drafts?[session.draftKey]
    }

    // MARK: - Queued Follow-ups Bar

    /// Lists every queued message for this session (the bar's chevron), remembered per session while the app runs.
    private var isQueueExpanded: Bool {
        expandedQueueSessions.split(separator: "\n").contains { $0 == session.id }
    }

    private func toggleQueueExpanded() {
        var ids = Set(expandedQueueSessions.split(separator: "\n").map(String.init))
        if ids.contains(session.id) { ids.remove(session.id) } else { ids.insert(session.id) }
        withAnimation(OMPMotion.standard(reduceMotion)) {
            expandedQueueSessions = ids.sorted().joined(separator: "\n")
        }
        store.notificationManager.triggerHaptic(.selection)
    }

    /// The bar above the composer: the next message to go out in one compact row or, expanded, the count and all of
    /// them. A message's preview opens it in full in the reader sheet; one cut short says how long it is.
    @ViewBuilder
    private func queuedMessagesBar(_ items: [QueuedMessage]) -> some View {
        Group {
            if isQueueExpanded && items.count > 1 {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: OMPSpace.sm) {
                        queueIcon
                        Text(queueCountLabel(items.count))
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .fixedSize()
                        Text(queueTimingLabel)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        queueToggle(expanded: true)
                    }
                    // A long queue scrolls instead of pushing the composer off the screen. A scroll view fills whatever
                    // height it is offered, so it is capped at its rows' own height.
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { offset, q in
                                queuedRow(q, number: offset + 1, count: items.count)
                            }
                        }
                        .onGeometryChange(for: CGFloat.self) { proxy in
                            proxy.size.height
                        } action: { height in
                            queueRowsHeight = height
                        }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(maxHeight: min(queueRowsHeight ?? .infinity, isHeightCompact ? 120 : 260))
                }
            } else if let next = items.first {
                queuedRow(next, number: nil, count: items.count)
            }
        }
        .padding(.leading, OMPSpace.md)
        .padding(.trailing, OMPSpace.xs)
        .background(palette.surface)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    private var queueIcon: some View {
        Image(systemName: "text.line.first.and.arrowtriangle.forward")
            .font(OMPFont.meta)
            .foregroundStyle(palette.muted)
            .accessibilityHidden(true)
    }

    private func queueCountLabel(_ count: Int) -> String {
        count == 1 ? String(localized: "1 message queued", bundle: .main) : String(localized: "\(count) messages queued", bundle: .main)
    }

    /// While OMP works a queued message goes when it finishes; otherwise with the user's next message.
    private var queueTimingLabel: String {
        session.status == .running || session.status == .queued
            ? String(localized: "Sends when OMP finishes", bundle: .main)
            : String(localized: "Sends after your next message", bundle: .main)
    }

    private func queueToggle(expanded: Bool) -> some View {
        OMPIconButton(
            expanded ? "chevron.down" : "chevron.up",
            label: expanded
                ? String(localized: "Collapse queued messages", bundle: .main)
                : String(localized: "Expand queued messages", bundle: .main),
            tint: palette.muted
        ) {
            toggleQueueExpanded()
        }
    }

    /// One queued message. Without a number it is the collapsed bar, which also carries the queue's count and when it
    /// is sent.
    private func queuedRow(_ q: QueuedMessage, number: Int?, count: Int) -> some View {
        let lines = q.text.isEmpty ? 0 : q.text.utf8.reduce(1) { $1 == 10 ? $0 + 1 : $0 }
        let clipped = number == nil ? (lines > 1 || q.text.count > 80) : (lines > 3 || q.text.count > 280)
        let readAll = lines > 1 ? String(localized: "Read all · \(lines) lines", bundle: .main) : String(localized: "Read all", bundle: .main)
        let status = "\(queueCountLabel(count)) · \(queueTimingLabel)"
        return HStack(alignment: .center, spacing: 0) {
            Button {
                queuedSheet = QueuedMessageSheetRequest(item: q, startEditing: false)
            } label: {
                HStack(alignment: number == nil ? .center : .firstTextBaseline, spacing: OMPSpace.sm) {
                    if let number {
                        Text("\(number)")
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                    } else {
                        queueIcon
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(queuedPreview(q))
                            .font(OMPFont.meta)
                            .foregroundStyle(q.text.isEmpty ? palette.muted : palette.foreground)
                            .lineLimit(number == nil ? 1 : 3)
                            .multilineTextAlignment(.leading)
                        if number == nil {
                            HStack(spacing: OMPSpace.xs) {
                                if clipped {
                                    Text(readAll)
                                        .fontWeight(.semibold)
                                        .foregroundStyle(palette.accent)
                                        .layoutPriority(1)
                                }
                                Text(status)
                                    .foregroundStyle(palette.muted)
                            }
                            .font(OMPFont.micro)
                            .lineLimit(1)
                        } else if clipped {
                            Text(readAll)
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(palette.accent)
                        }
                    }
                }
                .padding(.vertical, OMPSpace.xs)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(number == nil ? "\(status). \(queuedPreview(q))" : queuedPreview(q))
            .accessibilityHint(String(localized: "Opens the full queued message", bundle: .main))

            Group {
                OMPIconButton("arrow.up.circle", label: String(localized: "Send queued message now", bundle: .main), tint: palette.accent) {
                    Task { await sendQueuedNow(q) }
                }
                OMPIconButton("pencil", label: String(localized: "Edit queued message", bundle: .main), tint: palette.muted) {
                    queuedSheet = QueuedMessageSheetRequest(item: q, startEditing: true)
                }
                OMPIconButton("trash", label: String(localized: "Remove queued message", bundle: .main), tint: palette.red) {
                    Task { await cancelQueued(q) }
                }
            }
            .disabled(!store.canPerformMutatingActions)
            if number == nil && count > 1 {
                queueToggle(expanded: false)
            }
        }
    }

    // MARK: - Autocomplete Popovers

    private var slashAutocompleteBar: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 4) {
                ForEach(Array(filteredCommands.enumerated()), id: \.offset) { _, entry in
                    let cmd = entry.command
                    let sub = entry.subcommand
                    let fullName = sub != nil ? "/\(cmd.name) \(sub!.name)" : "/\(cmd.name)"
                    Button {
                        text = fullName + " "
                        hasLocalUnpushedEdits = true
                        store.notificationManager.triggerHaptic(.selection)
                    } label: {
                        HStack(alignment: .top, spacing: OMPSpace.sm) {
                            Text(fullName)
                                .font(OMPFont.mono.weight(.semibold))
                                .foregroundStyle(palette.accent)
                            if let desc = sub?.description ?? cmd.description, !desc.isEmpty {
                                Text(desc)
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                            Spacer(minLength: 0)
                            if let hint = cmd.hint, !hint.isEmpty, sub == nil {
                                Text(hint)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .padding(.horizontal, OMPSpace.md)
                        .padding(.vertical, OMPSpace.sm)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, OMPSpace.xs)
        }
        .frame(maxHeight: 190)
        .background(palette.card)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    private var fileMentionBar: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Label("Workspace Files (@)", systemImage: "doc.text.magnifyingglass")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.accent)
                Spacer()
                if isSearchingFiles {
                    ProgressView().controlSize(.mini)
                }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.xs)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if fileMatches.isEmpty && !isSearchingFiles {
                        Text("No matching files found")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .padding(.horizontal, OMPSpace.md)
                            .padding(.vertical, OMPSpace.sm)
                    } else {
                        ForEach(fileMatches) { file in
                            Button {
                                insertFileMention(file.rel)
                            } label: {
                                HStack(spacing: OMPSpace.sm) {
                                    Image(systemName: "doc")
                                        .font(OMPFont.micro)
                                        .foregroundStyle(palette.muted)
                                    Text(file.rel)
                                        .font(OMPFont.mono)
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(1)
                                        .truncationMode(.head)
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, OMPSpace.md)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .frame(maxHeight: 170)
        }
        .background(palette.card)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    // MARK: - Attachments Strip

    private var attachmentsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: OMPSpace.md) {
                ForEach(attachments) { att in
                    ZStack(alignment: .topTrailing) {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            if let preview = att.previewDataURL {
                                DataURLImageView(dataURL: preview)
                                    .frame(width: 70, height: 54)
                                    .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md))
                            } else if let raw = Data(base64Encoded: att.base64Data) {
                                PlatformRawImageView(data: raw)
                                    .frame(width: 70, height: 54)
                                    .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md))
                            }
                            Text("~\(att.estimatedTokens) tok")
                                .font(OMPFont.count)
                                .foregroundStyle(palette.muted)
                        }
                        .padding(OMPSpace.xs)
                        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg))
                        .overlay(RoundedRectangle(cornerRadius: OMPRadius.lg).stroke(palette.border, lineWidth: 1))

                        attachmentRemoveButton(label: "Remove image \(att.name)") {
                            attachments.removeAll { $0.id == att.id }
                        }
                    }
                }
                ForEach(pdfAttachments) { pdf in
                    ZStack(alignment: .topTrailing) {
                        HStack(spacing: OMPSpace.sm) {
                            Image(systemName: "doc.richtext.fill")
                                .font(OMPFont.title)
                                .foregroundStyle(palette.red)
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(pdf.name)
                                    .font(OMPFont.meta.weight(.semibold))
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(pdf.detail)
                                    .font(OMPFont.count)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                Text("~\(CompanionFormatters.formatTokens(pdf.estimatedTokens)) tok")
                                    .font(OMPFont.count)
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .frame(maxWidth: 190, minHeight: 54, alignment: .leading)
                        .padding(.leading, OMPSpace.sm)
                        .padding(.trailing, OMPSpace.lg)
                        .padding(.vertical, OMPSpace.xs)
                        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg))
                        .overlay(RoundedRectangle(cornerRadius: OMPRadius.lg).stroke(palette.border, lineWidth: 1))
                        .accessibilityElement(children: .combine)

                        attachmentRemoveButton(label: "Remove PDF \(pdf.name)") {
                            pdfAttachments.removeAll { $0.id == pdf.id }
                        }
                    }
                }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.md)
        }
        .background(palette.surface)
        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
    }

    /// The small remove badge on an attachment's corner, in a 44pt hit area centered on that corner.
    private func attachmentRemoveButton(label: LocalizedStringKey, remove: @escaping () -> Void) -> some View {
        Button {
            remove()
            hasLocalUnpushedEdits = true
            scheduleDraftSave()
        } label: {
            Image(systemName: "xmark.circle.fill")
                .font(OMPFont.body)
                .symbolRenderingMode(.palette)
                .foregroundStyle(palette.background, palette.red)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .offset(x: 14, y: -14)
        .accessibilityLabel(Text(label))
    }

    // MARK: - Draft Sync, Mentions, Predictions & Dispatch

    private func pullDraftFromHost(force: Bool) async {
        guard let client = store.activeClient else { return }
        let haveNames = attachments.map(\.name) + pdfAttachments.map(\.name)
        guard let resp = try? await client.fetchDraft(key: session.draftKey, haveNames: force ? [] : haveNames) else {
            // The PC cannot be read: the text this phone kept of the draft comes back instead (and goes up later).
            if force, text.isEmpty, !hasAttachments, let local = store.localDraft(sessionID: session.id) {
                text = local.text
            }
            return
        }
        let remoteAt = resp.at ?? 0
        guard force || (remoteAt > lastAppliedDraftAt && !hasLocalUnpushedEdits && !isSending) else { return }
        lastAppliedDraftAt = remoteAt
        lastSyncedText = resp.text
        text = resp.text
        var rebuilt: [PendingImageAttachment] = []
        for entry in resp.images {
            if let existing = attachments.first(where: { $0.name == entry.name }), entry.image == nil {
                rebuilt.append(existing)
            } else if let mapped = PendingImageAttachment.fromDraftEntry(entry) {
                rebuilt.append(mapped)
            }
        }
        attachments = rebuilt
        var rebuiltPdfs: [PendingPdfAttachment] = []
        for entry in resp.pdfs ?? [] {
            if let existing = pdfAttachments.first(where: { $0.name == entry.name }), entry.pdf == nil {
                rebuiltPdfs.append(existing)
            } else if let mapped = PendingPdfAttachment.fromDraftEntry(entry) {
                rebuiltPdfs.append(mapped)
            }
        }
        pdfAttachments = rebuiltPdfs
        // Every host attachment is here: the next save can leave them out until they change.
        let complete = rebuilt.count == resp.images.count && rebuiltPdfs.count == (resp.pdfs?.count ?? 0)
        lastSyncedAttachmentIDs = complete ? attachmentIDs : nil
        hasLocalUnpushedEdits = false
        // Text the phone kept while the PC could not store it wins when newer than the host's; it then goes up as an
        // edit (the `text` change). An older copy is spent.
        if force, let local = store.localDraft(sessionID: session.id) {
            if local.savedAt.timeIntervalSince1970 * 1000 > remoteAt, local.text != resp.text {
                text = local.text
            } else {
                store.setLocalDraft("", sessionID: session.id)
            }
        }
    }

    private func scheduleDraftSave() {
        draftSaveTask?.cancel()
        draftSaveTask = Task {
            try? await Task.sleep(nanoseconds: 650_000_000)
            guard !Task.isCancelled, let client = store.activeClient else { return }
            let currentText = text
            let ids = attachmentIDs
            let unchanged = ids == lastSyncedAttachmentIDs
            let wireImages: [[String: Any]]? = unchanged ? nil : attachments.map { $0.wireDraftImageEntry() }
            let wirePdfs: [[String: Any]]? = unchanged ? nil : pdfAttachments.map { $0.wireDraftEntry() }
            do {
                let saved = try await client.saveDraft(key: session.draftKey, text: currentText, images: wireImages, pdfs: wirePdfs)
                guard !Task.isCancelled else { return }
                lastAppliedDraftAt = saved.at ?? lastAppliedDraftAt
                lastSyncedText = currentText
                lastSyncedAttachmentIDs = ids
                if text == currentText { hasLocalUnpushedEdits = false }
                store.setLocalDraft("", sessionID: session.id)
            } catch {
                // The PC could not store it: the phone keeps the text until it can.
                if !Task.isCancelled { store.setLocalDraft(currentText, sessionID: session.id) }
            }
        }
    }

    private func applyEditorTextIfNeeded() async {
        guard let prompt = session._editorText, !prompt.text.isEmpty, let client = store.activeClient else { return }
        if text.isEmpty {
            text = prompt.text
        } else if !text.contains(prompt.text) {
            text += "\n" + prompt.text
        }
        hasLocalUnpushedEdits = true
        scheduleDraftSave()
        try? await client.acknowledgeEditorText(sessionId: session.id, id: prompt.id)
    }

    private func handleMentionSearch(_ value: String) {
        fileSearchTask?.cancel()
        guard let info = activeMentionRangeAndQuery else {
            fileMatches = []
            isSearchingFiles = false
            return
        }
        isSearchingFiles = true
        let q = info.query
        fileSearchTask = Task {
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard !Task.isCancelled, let client = store.activeClient else { return }
            do {
                let res = try await client.searchFiles(path: session.cwd, query: q, limit: 35)
                if !Task.isCancelled {
                    fileMatches = res.files
                    isSearchingFiles = false
                }
            } catch {
                if !Task.isCancelled {
                    isSearchingFiles = false
                }
            }
        }
    }

    private func insertFileMention(_ relPath: String) {
        guard let info = activeMentionRangeAndQuery else { return }
        text.replaceSubrange(info.range, with: "@\(relPath) ")
        fileMatches = []
        hasLocalUnpushedEdits = true
        scheduleDraftSave()
        store.notificationManager.triggerHaptic(.selection)
    }

    private func scheduleWordPrediction(_ value: String) {
        predictTask?.cancel()
        predictedSuffix = nil
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 8, !value.hasPrefix("/"), let client = store.activeClient else { return }
        predictTask = Task {
            try? await Task.sleep(nanoseconds: 900_000_000)
            guard !Task.isCancelled else { return }
            if let res = try? await client.predictWord(sessionId: session.id, text: value, cursor: value.count),
               let suffix = res.suffix, !suffix.isEmpty, text == value {
                predictedSuffix = suffix
            }
        }
    }

    private func acceptPrediction(_ suffix: String) {
        let baseText = text
        let cursor = baseText.count
        text += suffix
        predictedSuffix = nil
        hasLocalUnpushedEdits = true
        scheduleDraftSave()
        Task {
            guard let client = store.activeClient else { return }
            try? await client.predictWordFeedback(sessionId: session.id, text: baseText, cursor: cursor, suggestion: suffix, accepted: true)
        }
    }

    private func dispatch(type: String) async {
        guard let client = store.activeClient else { return }
        let bodyText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !bodyText.isEmpty || hasAttachments else { return }

        // "/btw …" goes to OMP's side-question channel, which takes text only; the host refuses attachments with it.
        if isSideQuestion(bodyText), hasAttachments {
            store.showToast(pdfAttachments.isEmpty
                ? String(localized: "Side questions cannot include images. Remove them, or send the message without /btw.", bundle: .main)
                : String(localized: "Side questions cannot include PDFs. Remove them, or send the message without /btw.", bundle: .main), isError: true)
            store.notificationManager.triggerHaptic(.error)
            return
        }

        // A typed /live means this phone too; the Live button also offers the computer's microphone.
        if ["/live", "/live start"].contains(bodyText.lowercased()), !hasAttachments, session._live == nil,
           store.canPerformMutatingActions {
            text = ""
            startPhoneCall()
            return
        }

        let totalWireBytes = totalAttachmentsBytes + bodyText.utf8.count
        guard totalWireBytes < CompanionClient.largeBodyLimit - 65_536 else {
            store.showToast(String(localized: "Payload exceeds 48 MB companion upload limit. Remove an image or PDF.", bundle: .main), isError: true)
            store.notificationManager.triggerHaptic(.error)
            return
        }

        let currentText = text
        let currentAttachments = attachments
        let currentPdfs = pdfAttachments

        // The PC is unreachable, or earlier messages of this session still wait for it: this one waits behind them.
        if !store.canPerformMutatingActions || store.hasUnsentOutboxItems(sessionID: session.id) {
            isSending = true
            defer { isSending = false }
            await queueForLater(text: currentText, images: currentAttachments, pdfs: currentPdfs, state: .pending, lastError: nil)
            return
        }

        let previews = currentAttachments.compactMap(\.previewDataURL)
        let wireImages = currentAttachments.map(\.wireImagePart)
        let wirePdfs = currentPdfs.map(\.wirePromptEntry)

        isSending = true
        defer { isSending = false }
        predictedSuffix = nil
        lastSyncedText = ""
        text = ""
        attachments = []
        pdfAttachments = []
        hasLocalUnpushedEdits = false
        isInputFocused = false

        // Clear the host draft before sending. A debounced save already on the wire must land
        // first, or it would re-create the draft and the next poll would pull the sent text back.
        let pendingSave = draftSaveTask
        draftSaveTask = nil
        pendingSave?.cancel()
        await pendingSave?.value
        if (try? await client.saveDraft(key: session.draftKey, text: "", images: [], pdfs: [])) != nil {
            lastSyncedAttachmentIDs = []
        }

        do {
            let updated = try await client.sendSessionPrompt(
                sessionId: session.id,
                type: type,
                message: currentText,
                images: wireImages,
                preview: previews.isEmpty ? nil : previews,
                pdfs: wirePdfs
            )
            store.integrateSession(updated, from: client)
            store.setLocalDraft("", sessionID: session.id)
            store.notificationManager.triggerHaptic(.success)
            if isExpanded {
                withAnimation(OMPMotion.standard(reduceMotion)) { isExpanded = false }
            }
        } catch {
            if let apiError = error as? CompanionAPIError, apiError.kind.isConnectivityFailure {
                // Kept on the phone, not lost: one that certainly never reached the PC goes out on its own once it
                // answers; one sent without an answer may have arrived, so it waits for the user to check and resend.
                let mayHaveArrived = !apiError.definitelyNotDelivered
                await queueForLater(
                    text: currentText,
                    images: currentAttachments,
                    pdfs: currentPdfs,
                    state: mayHaveArrived ? .failed : .pending,
                    lastError: mayHaveArrived ? PromptOutbox.uncertainDeliveryMessage(apiError) : apiError.localizedDescription
                )
                return
            }
            restoreComposer(text: currentText, images: currentAttachments, pdfs: currentPdfs)
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    /// Holds the message in the outbox and clears the composer as if it was sent. When the outbox cannot take it (full,
    /// or not saved), the message comes back to the composer and its text is also kept on the phone. `fromComposer`
    /// false: a canned prompt (Commit / Push) that never was in the composer, so the composer is left as it is.
    private func queueForLater(
        text message: String,
        images: [PendingImageAttachment],
        pdfs: [PendingPdfAttachment],
        state: OutboxItem.State,
        lastError: String?,
        fromComposer: Bool = true
    ) async {
        do {
            try await store.queuePrompt(session: session, text: message, images: images, pdfs: pdfs, state: state, lastError: lastError)
        } catch {
            if fromComposer {
                restoreComposer(text: message, images: images, pdfs: pdfs)
                store.setLocalDraft(message, sessionID: session.id)
            }
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
            return
        }
        if fromComposer {
            predictedSuffix = nil
            lastSyncedText = ""
            text = ""
            attachments = []
            pdfAttachments = []
            isInputFocused = false
            isExpanded = false
            // The host draft may still hold this message: it is not pulled back here, and is cleared once the PC answers.
            hasLocalUnpushedEdits = true
            scheduleDraftSave()
            store.setLocalDraft("", sessionID: session.id)
        }
        if state == .pending {
            store.showToast(String(localized: "Saved on this phone. It will be sent when the PC is reachable.", bundle: .main))
            store.notificationManager.triggerHaptic(.lightTap)
        } else {
            store.showToast(String(localized: "No answer from the PC. The message is kept above the composer: check the transcript before sending it again.", bundle: .main), isError: true)
            store.notificationManager.triggerHaptic(.warning)
        }
        store.scheduleOutboxFlush()
    }

    /// Sends a canned prompt (Commit related changes, Push to <base>), or queues it as a follow-up while OMP is working
    /// (the web's `sendOrQueue`). The composer's own text and attachments stay as they are.
    private func sendOrQueue(_ message: String) async {
        guard !isSending, let client = store.activeClient else { return }
        isSending = true
        defer { isSending = false }

        // The PC is unreachable, or earlier messages of this session still wait for it: this one waits behind them.
        if !store.canPerformMutatingActions || store.hasUnsentOutboxItems(sessionID: session.id) {
            await queueForLater(text: message, images: [], pdfs: [], state: .pending, lastError: nil, fromComposer: false)
            return
        }

        let queue = quickPromptQueues
        let queuedBefore = session.queuedMessages?.count ?? 0
        do {
            let updated = try await client.sendSessionPrompt(sessionId: session.id, type: queue ? "follow_up" : "prompt", message: message)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.success)
            if queue {
                store.showToast((updated.queuedMessages?.count ?? 0) > queuedBefore
                    ? String(localized: "Queued. Sends when OMP finishes", bundle: .main)
                    : String(localized: "OMP was already done, so this was sent now", bundle: .main))
            }
        } catch {
            if let apiError = error as? CompanionAPIError, apiError.kind.isConnectivityFailure {
                let mayHaveArrived = !apiError.definitelyNotDelivered
                await queueForLater(
                    text: message,
                    images: [],
                    pdfs: [],
                    state: mayHaveArrived ? .failed : .pending,
                    lastError: mayHaveArrived ? PromptOutbox.uncertainDeliveryMessage(apiError) : apiError.localizedDescription,
                    fromComposer: false
                )
                return
            }
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func restoreComposer(text message: String, images: [PendingImageAttachment], pdfs: [PendingPdfAttachment]) {
        text = message
        attachments = images
        pdfAttachments = pdfs
        hasLocalUnpushedEdits = true
        scheduleDraftSave()
    }

    /// The host's test for a side question (`/^\/btw(\s|$)/` on the trimmed message).
    private func isSideQuestion(_ text: String) -> Bool {
        guard text.hasPrefix("/btw") else { return false }
        return text.dropFirst(4).first.map(\.isWhitespace) ?? true
    }

    private func queuedPreview(_ item: QueuedMessage) -> String {
        if !item.text.isEmpty { return item.text }
        if item.hasImage != true, !(item.pdfs ?? []).isEmpty { return "PDF attached" }
        return "Image attached"
    }

    private func sendQueuedNow(_ item: QueuedMessage) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.sendFollowUpNow(sessionId: session.id, itemId: item.id)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func cancelQueued(_ item: QueuedMessage) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.cancelFollowUp(sessionId: session.id, itemId: item.id)
            store.integrateSession(updated, from: client)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    // MARK: - Media Pickers

    private func loadPickedPhotos(_ items: [PhotosPickerItem]) async {
        defer { photoItems = [] }
        for item in items {
            if VideoUploader.isVideo(item) {
                await startVideoUpload(item)
                continue
            }
            if let data = try? await item.loadTransferable(type: Data.self) {
                do {
                    let att = try ImageAttachmentProcessor.processRawImageData(data, suggestedName: "photo.jpg", existingBase64Bytes: totalAttachmentsBytes)
                    attachments.append(att)
                    hasLocalUnpushedEdits = true
                } catch {
                    store.showToast(error.localizedDescription, isError: true)
                }
            }
        }
        scheduleDraftSave()
    }

    /// Uploads a picked video to the host; once stored, its line ("Attached video: … — path") goes at the draft's end.
    @MainActor
    private func startVideoUpload(_ item: PhotosPickerItem) {
        guard let client = store.activeClient else { return }
        videoUploader.start(item, client: client, onRef: { ref in
            text = appendingVideoRef(ref, to: text)
            hasLocalUnpushedEdits = true
            scheduleDraftSave()
        }, onError: { message in
            store.showToast(message, isError: true)
        })
    }

    /// Files from the importer: PDFs are attached whole, anything else is read as an image.
    private func loadFiles(_ urls: [URL]) async {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if PdfAttachmentProcessor.isPdf(url: url) {
                let existing = pdfAttachments
                let taken = attachmentNames
                let used = totalAttachmentsBytes
                do {
                    // Reading, encoding and counting pages of up to 20 MB stays off the main thread.
                    let pdf = try await Task.detached(priority: .userInitiated) {
                        try PdfAttachmentProcessor.process(
                            PdfAttachmentProcessor.readFile(url),
                            suggestedName: url.lastPathComponent,
                            existing: existing,
                            takenNames: taken,
                            existingBase64Bytes: used
                        )
                    }.value
                    pdfAttachments.append(pdf)
                    hasLocalUnpushedEdits = true
                } catch {
                    store.showToast(error.localizedDescription, isError: true)
                }
                continue
            }
            if let data = try? Data(contentsOf: url) {
                do {
                    let att = try ImageAttachmentProcessor.processRawImageData(data, suggestedName: url.lastPathComponent, existingBase64Bytes: totalAttachmentsBytes)
                    attachments.append(att)
                    hasLocalUnpushedEdits = true
                } catch {
                    store.showToast(error.localizedDescription, isError: true)
                }
            }
        }
        scheduleDraftSave()
    }

    /// The 📋 button: a PDF on the clipboard (copied from Files or a PDF viewer) is attached as one; otherwise its image.
    private func pasteClipboardAttachment() {
        guard let content = ClipboardAttachment.fromGeneralPasteboard() else {
            store.showToast(String(localized: "No image or PDF found in clipboard", bundle: .main), isError: true)
            return
        }
        attachClipboardContent(content)
    }

    /// Shared by the 📋 button and pastes into the input field.
    private func attachClipboardContent(_ content: ClipboardAttachment) {
        do {
            switch content {
            case .pdf(let data):
                let pdf = try PdfAttachmentProcessor.process(
                    data,
                    suggestedName: "clipboard.pdf",
                    existing: pdfAttachments,
                    takenNames: attachmentNames,
                    existingBase64Bytes: totalAttachmentsBytes
                )
                pdfAttachments.append(pdf)
            case .image(let image):
                let att = try ImageAttachmentProcessor.processUIImage(image, suggestedName: "clipboard.jpg", existingBase64Bytes: totalAttachmentsBytes)
                attachments.append(att)
            }
            hasLocalUnpushedEdits = true
            scheduleDraftSave()
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}

/// A quiet composer chip (model, modes, quick prompts): flat raised fill, an outline only when given one, a 44pt-tall hit area.
private struct ComposerChip: ViewModifier {
    @Environment(\.ompPalette) private var palette
    let foreground: Color?
    let background: Color?
    let stroke: Color?

    init(foreground: Color? = nil, background: Color? = nil, stroke: Color? = nil) {
        self.foreground = foreground
        self.background = background
        self.stroke = stroke
    }

    func body(content: Content) -> some View {
        content
            .font(OMPFont.micro.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(foreground ?? palette.foreground)
            .padding(.horizontal, OMPSpace.sm)
            .frame(minHeight: 28)
            .background(background ?? palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous)
                    .stroke(stroke ?? Color.clear, lineWidth: 1)
            )
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }
}
