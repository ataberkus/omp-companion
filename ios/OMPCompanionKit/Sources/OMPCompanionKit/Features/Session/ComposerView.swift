import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

#if canImport(UIKit)
import UIKit
#endif

public struct ComposerView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore
    public let session: SessionSummary

    @Binding public var text: String
    @Binding public var attachments: [PendingImageAttachment]
    @Binding public var pdfAttachments: [PendingPdfAttachment]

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

    // Queue editor
    @State private var isQueueExpanded = false
    @State private var editingQueuedItem: QueuedMessage?
    @State private var queuedEditText: String = ""

    /// Base branch of a session in a hidden workspace, keyed by session ID: the companion does not poll hidden
    /// workspaces' folders, so their sessions ask `worktree_status` once (the web's `S.wtBase`). "" while unknown.
    @State private var hiddenWorktreeBase: [String: String] = [:]

    public init(
        store: AppStore,
        session: SessionSummary,
        text: Binding<String>,
        attachments: Binding<[PendingImageAttachment]>,
        pdfAttachments: Binding<[PendingPdfAttachment]>,
        onOpenModes: @escaping () -> Void,
        onOpenBtw: @escaping () -> Void
    ) {
        self.store = store
        self.session = session
        self._text = text
        self._attachments = attachments
        self._pdfAttachments = pdfAttachments
        self.onOpenModes = onOpenModes
        self.onOpenBtw = onOpenBtw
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
                    for sub in subs where subPart.isEmpty || sub.name.lowercased().contains(subPart) {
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
        if !store.canPerformMutatingActions, store.connectionStatus != .connecting {
            return String(localized: "PC unreachable: messages wait on this phone…", bundle: .main)
        }
        if session.isWorking { return String(localized: "Steer mid-turn or queue follow-up…", bundle: .main) }
        return session.isClaude
            ? String(localized: "Message Claude Code (/ commands, @ files)…", bundle: .main)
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
        "Commit this worktree's changes on its branch \(branch) with a clear commit message. Then merge \(branch) into \(base) in the project folder where \(base) is checked out (find it with `git worktree list`). Do not push. If the merge conflicts, resolve every conflict yourself, keeping the intent of both sides (read the conflicting changes on each side; don't just take one side wholesale), check the result still builds/passes the repo's existing checks where practical, then complete the merge commit. Leave \(base) ready to push: fetch the remote, and if the remote \(base) moved ahead, merge it into \(base) (resolving conflicts the same way) so a plain push would be accepted, but still don't push. Only stop and tell me if a conflict can't be resolved without a decision from me. Report the commits and the merge (and any conflicts you resolved and how), and confirm \(base) has not been pushed."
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

    /// A terminal has this session open (Claude Code or OMP): read-only here, Take over in place of the composer.
    public var body: some View {
        if let live = session._cliLive {
            CliLiveComposerLock(store: store, session: session, live: live)
        } else {
            composer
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
                HStack(spacing: 8) {
                    Text("Suggestion:")
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                    Button {
                        acceptPrediction(suffix)
                    } label: {
                        Text(suffix)
                            .font(.caption.monospaced())
                            .foregroundStyle(palette.accent)
                            .lineLimit(1)
                    }
                    .buttonStyle(.bordered)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(palette.surface)
            }

            // Attachments strip
            if hasAttachments {
                attachmentsStrip
            }
            if !videoUploader.uploads.isEmpty {
                VideoUploadStrip(uploads: videoUploader.uploads) { videoUploader.cancel($0) }
            }

            // Main composer card
            VStack(spacing: 8) {
                // Top chip row: Model, Modes, Context
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        if session.isClaude {
                            claudeChips
                        } else {
                            Button {
                                showModelPicker = true
                            } label: {
                                HStack(spacing: 4) {
                                    Image(systemName: "cpu")
                                    Text(shortModelLabel)
                                        .lineLimit(1)
                                    if let th = session.thinkingChoice ?? session.thinking, !th.isEmpty {
                                        Text("· \(th)")
                                            .foregroundStyle(palette.muted)
                                    }
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(palette.raised, in: Capsule())
                                .foregroundStyle(palette.foreground)
                                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .disabled(!store.canPerformMutatingActions)

                            Button(action: onOpenModes) {
                                HStack(spacing: 4) {
                                    Image(systemName: "slider.horizontal.3")
                                    Text("Modes")
                                    if session.autoApprove == true {
                                        Text("AUTO")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(palette.green)
                                    }
                                    if session.planMode?.enabled == true {
                                        Text("PLAN")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(palette.violet)
                                    }
                                    if session.isVibeActive {
                                        Text("VIBE")
                                            .font(.caption2.weight(.bold))
                                            .foregroundStyle(palette.cyan)
                                    }
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(palette.raised, in: Capsule())
                                .foregroundStyle(palette.foreground)
                                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)

                            Button(action: onOpenBtw) {
                                HStack(spacing: 4) {
                                    Image(systemName: "bubble.left.and.text.bubble.right")
                                    Text("/btw")
                                    if let cnt = session._btw?.count, cnt > 0 {
                                        Text("\(cnt)")
                                            .foregroundStyle(palette.accent)
                                    }
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(palette.raised, in: Capsule())
                                .foregroundStyle(palette.foreground)
                                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }

                        Button {
                            Task { await sendOrQueue(Self.commitRelatedPrompt) }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "checkmark.seal")
                                Text("Commit")
                            }
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(palette.raised, in: Capsule())
                            .foregroundStyle(palette.foreground)
                            .overlay(Capsule().stroke(palette.border, lineWidth: 1))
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
                                HStack(spacing: 4) {
                                    Image(systemName: "square.and.arrow.down.on.square")
                                    Text("Apply to folder")
                                        .lineLimit(1)
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                                .background(palette.raised, in: Capsule())
                                .foregroundStyle(palette.foreground)
                                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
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
                                HStack(spacing: 4) {
                                    ProgressView().controlSize(.mini)
                                    Text("Copying the folder · Cancel")
                                        .lineLimit(1)
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                                .background(palette.amberSoft, in: Capsule())
                                .foregroundStyle(palette.amber)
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
                                HStack(spacing: 4) {
                                    Image(systemName: "arrow.triangle.merge")
                                    Text("Merge into \(base)")
                                        .lineLimit(1)
                                }
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(palette.raised, in: Capsule())
                                .foregroundStyle(palette.foreground)
                                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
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
                            HStack(spacing: 4) {
                                Image(systemName: "gauge.with.needle")
                                Text("Usage")
                            }
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(palette.raised, in: Capsule())
                            .foregroundStyle(palette.foreground)
                            .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Provider usage and quota for the selected model")

                        if let pct = session.contextPercent {
                            HStack(spacing: 4) {
                                Image(systemName: "chart.pie")
                                Text("\(Int(pct.rounded()))% ctx")
                            }
                            .font(.caption2.monospacedDigit())
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(pct >= 85 ? palette.redSoft : palette.raised, in: Capsule())
                            .foregroundStyle(pct >= 85 ? palette.red : palette.muted)
                        }
                    }
                    .padding(.horizontal, 12)
                }
                .task(id: needsWorktreeBaseLookup ? session.id : nil) {
                    guard needsWorktreeBaseLookup, hiddenWorktreeBase[session.id] == nil,
                          let client = store.activeClient else { return }
                    hiddenWorktreeBase[session.id] = ""
                    if let status = try? await client.fetchWorktreeStatus(sessionId: session.id) {
                        hiddenWorktreeBase[session.id] = status.base ?? ""
                    }
                }

                // Text editor + action strip
                HStack(alignment: .bottom, spacing: 8) {
                    PasteAwareTextField(
                        placeholder: placeholder,
                        text: $text,
                        isFocused: $isInputFocused,
                        maxLines: 6,
                        onPasteAttachment: attachClipboardContent
                    )
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(isInputFocused ? palette.accentLine : palette.border, lineWidth: 1))
                    .disabled(!store.canComposePrompts)
                    .onChange(of: text) { _, next in
                        if next != lastSyncedText {
                            hasLocalUnpushedEdits = true
                            scheduleDraftSave()
                        }
                        handleMentionSearch(next)
                        scheduleWordPrediction(next)
                    }

                    // Primary send/steer/stop controls
                    if session.isWorking {
                        HStack(spacing: 6) {
                            Button {
                                Task { await store.abortActiveSession() }
                            } label: {
                                Image(systemName: "stop.fill")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(.white)
                                    .frame(width: 36, height: 36)
                                    .background(palette.red, in: Circle())
                            }
                            .disabled(!store.canPerformMutatingActions)
                            .accessibilityLabel("Stop active turn")

                            Menu {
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
                            } label: {
                                Image(systemName: "arrow.up.circle.fill")
                                    .font(.system(size: 32))
                                    .foregroundStyle(canSend ? palette.amber : palette.muted.opacity(0.4))
                            } primaryAction: {
                                Task { await dispatch(type: "steer") }
                            }
                            .disabled(!canSend)
                            .accessibilityLabel("Steer turn or queue follow-up")
                        }
                    } else {
                        Button {
                            Task { await dispatch(type: "prompt") }
                        } label: {
                            if isSending {
                                ProgressView()
                                    .frame(width: 36, height: 36)
                            } else {
                                Image(systemName: "arrow.up.circle.fill")
                                    .font(.system(size: 34))
                                    .foregroundStyle(canSend ? palette.accent : palette.muted.opacity(0.4))
                            }
                        }
                        .disabled(!canSend)
                        .keyboardShortcut(.return, modifiers: .command)
                        .accessibilityLabel("Send prompt")
                    }
                }
                .padding(.horizontal, 12)

                // Attachment & utility toolbar
                HStack(spacing: 14) {
                    PhotosPicker(selection: $photoItems, maxSelectionCount: 6, matching: .any(of: [.images, .videos])) {
                        Image(systemName: "photo.on.rectangle")
                            .font(.subheadline)
                            .foregroundStyle(palette.muted)
                    }
                    .disabled(!store.canComposePrompts)
                    .onChange(of: photoItems) { _, items in
                        Task { await loadPickedPhotos(items) }
                    }
                    .accessibilityLabel("Attach photos or videos")

                    Button {
                        showCamera = true
                    } label: {
                        Image(systemName: "camera")
                            .font(.subheadline)
                            .foregroundStyle(palette.muted)
                    }
                    .disabled(!store.canComposePrompts)
                    .accessibilityLabel("Take photo")

                    Button {
                        showFileImporter = true
                    } label: {
                        Image(systemName: "paperclip")
                            .font(.subheadline)
                            .foregroundStyle(palette.muted)
                    }
                    .disabled(!store.canComposePrompts)
                    .accessibilityLabel("Attach image or PDF file")

                    Button {
                        pasteClipboardAttachment()
                    } label: {
                        Image(systemName: "doc.on.clipboard")
                            .font(.subheadline)
                            .foregroundStyle(palette.muted)
                    }
                    .disabled(!store.canComposePrompts)
                    .accessibilityLabel("Paste image or PDF from clipboard")

                    // A draft of only images enhances too (as on the web); PDFs alone do not, enhance takes images.
                    if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty {
                        Button {
                            showEnhanceSheet = true
                        } label: {
                            Label("Enhance", systemImage: "sparkles")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(palette.accent)
                        }
                        .disabled(!store.canPerformMutatingActions)
                    }

                    Spacer()

                    if estimatedPromptTokens > 0 {
                        Text("~\(CompanionFormatters.formatTokens(estimatedPromptTokens)) tok")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(palette.muted)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 8)
            }
            .padding(.top, 8)
            .background(palette.surface)
            .overlay(alignment: .top) {
                Divider().overlay(palette.border)
            }
            .background {
                Button("") {
                    Task { await dispatch(type: session.isWorking ? "steer" : "prompt") }
                }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(!canSend)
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
                        store.integrateSession(updated)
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
        .alert("Edit Queued Follow-Up", isPresented: Binding(
            get: { editingQueuedItem != nil },
            set: { if !$0 { editingQueuedItem = nil } }
        )) {
            TextField("Follow-up message", text: $queuedEditText)
            Button("Save") {
                if let item = editingQueuedItem {
                    Task { await saveEditedFollowUp(item: item, message: queuedEditText) }
                }
                editingQueuedItem = nil
            }
            Button("Cancel", role: .cancel) { editingQueuedItem = nil }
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
            HStack(spacing: 4) {
                Image(systemName: "cpu")
                Text(verbatim: ClaudeCode.modelLabel(model))
                    .lineLimit(1)
                if let shownEffort {
                    Text(verbatim: "· \(shownEffort)")
                        .foregroundStyle(palette.muted)
                }
            }
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(palette.raised, in: Capsule())
            .foregroundStyle(palette.foreground)
            .overlay(Capsule().stroke(palette.border, lineWidth: 1))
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
            HStack(spacing: 4) {
                Image(systemName: bypass ? "exclamationmark.shield" : "shield")
                Text(verbatim: ClaudeCode.permissionLabel(mode))
                    .lineLimit(1)
            }
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(bypass ? palette.redSoft : palette.raised, in: Capsule())
            .foregroundStyle(bypass ? palette.red : palette.foreground)
            .overlay(Capsule().stroke(bypass ? palette.red : palette.border, lineWidth: 1))
        }
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Permission mode: \(ClaudeCode.permissionLabel(mode))")

        Button {
            let next = session.autoApprove != true
            Task { await runClaudeCommand { try await $0.setAutoApprove(sessionId: session.id, enabled: next) } }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle")
                Text("Auto-approve")
                if session.autoApprove == true {
                    Text("ON")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(palette.green)
                }
            }
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(palette.raised, in: Capsule())
            .foregroundStyle(palette.foreground)
            .overlay(Capsule().stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel(session.autoApprove == true ? "Auto-approve on" : "Auto-approve off")
    }

    private func runClaudeCommand(_ op: (CompanionClient) async throws -> SessionSummary) async {
        guard let client = store.activeClient else { return }
        do {
            store.integrateSession(try await op(client))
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

    @ViewBuilder
    private func queuedMessagesBar(_ items: [QueuedMessage]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.16)) {
                        isQueueExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "text.line.first.and.arrowtriangle.forward")
                            .font(.caption)
                            .foregroundStyle(palette.amber)
                        Text(items.count == 1 ? "1 message queued" : "\(items.count) messages queued")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                        if !isQueueExpanded, let first = items.first {
                            Text("· \(queuedPreview(first))")
                                .font(.caption)
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityValue(isQueueExpanded ? "Expanded" : "Collapsed")

                Spacer()

                if items.count > 1 {
                    Button {
                        withAnimation(reduceMotion ? nil : .default) { isQueueExpanded.toggle() }
                    } label: {
                        Image(systemName: isQueueExpanded ? "chevron.down" : "chevron.up")
                            .font(.caption)
                            .foregroundStyle(palette.muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isQueueExpanded ? "Collapse queued messages" : "Expand queued messages")
                }
            }

            let visibleItems = isQueueExpanded ? items : Array(items.prefix(1))
            ForEach(visibleItems) { q in
                HStack(spacing: 8) {
                    Text(queuedPreview(q))
                        .font(.caption)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(isQueueExpanded ? 4 : 1)
                    Spacer()

                    Button {
                        Task { await sendQueuedNow(q) }
                    } label: {
                        Image(systemName: "arrow.up.circle")
                            .font(.subheadline)
                            .foregroundStyle(palette.accent)
                    }
                    .accessibilityLabel("Send queued message now")

                    Button {
                        queuedEditText = q.text
                        editingQueuedItem = q
                    } label: {
                        Image(systemName: "pencil")
                            .font(.caption)
                            .foregroundStyle(palette.muted)
                    }
                    .accessibilityLabel("Edit queued message")

                    Button {
                        Task { await cancelQueued(q) }
                    } label: {
                        Image(systemName: "trash")
                            .font(.caption)
                            .foregroundStyle(palette.red)
                    }
                    .accessibilityLabel("Remove queued message")
                }
                .buttonStyle(.borderless)
                .disabled(!store.canPerformMutatingActions)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.amberSoft.opacity(0.45))
        .overlay(alignment: .top) { Divider().overlay(palette.border) }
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
                        HStack(alignment: .top, spacing: 8) {
                            Text(fullName)
                                .font(.caption.monospaced().weight(.bold))
                                .foregroundStyle(palette.accent)
                            if let desc = sub?.description ?? cmd.description, !desc.isEmpty {
                                Text(desc)
                                    .font(.caption)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                            }
                            Spacer()
                            if let hint = cmd.hint, !hint.isEmpty, sub == nil {
                                Text(hint)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 4)
        }
        .frame(maxHeight: 190)
        .background(palette.card)
        .overlay(alignment: .top) { Divider().overlay(palette.borderStrong) }
    }

    private var fileMentionBar: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Label("Workspace Files (@)", systemImage: "doc.text.magnifyingglass")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(palette.accent)
                Spacer()
                if isSearchingFiles {
                    ProgressView().controlSize(.mini)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if fileMatches.isEmpty && !isSearchingFiles {
                        Text("No matching files found")
                            .font(.caption)
                            .foregroundStyle(palette.muted)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                    } else {
                        ForEach(fileMatches) { file in
                            Button {
                                insertFileMention(file.rel)
                            } label: {
                                HStack {
                                    Image(systemName: "doc")
                                        .font(.caption2)
                                        .foregroundStyle(palette.muted)
                                    Text(file.rel)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(1)
                                        .truncationMode(.head)
                                    Spacer()
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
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
        .overlay(alignment: .top) { Divider().overlay(palette.borderStrong) }
    }

    // MARK: - Attachments Strip

    private var attachmentsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(attachments) { att in
                    ZStack(alignment: .topTrailing) {
                        VStack(alignment: .leading, spacing: 3) {
                            if let preview = att.previewDataURL {
                                DataURLImageView(dataURL: preview)
                                    .frame(width: 70, height: 54)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            } else if let raw = Data(base64Encoded: att.base64Data) {
                                PlatformRawImageView(data: raw)
                                    .frame(width: 70, height: 54)
                                    .clipShape(RoundedRectangle(cornerRadius: 8))
                            }
                            Text("~\(att.estimatedTokens) tok")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(palette.muted)
                        }
                        .padding(4)
                        .background(palette.raised, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))

                        Button {
                            attachments.removeAll { $0.id == att.id }
                            hasLocalUnpushedEdits = true
                            scheduleDraftSave()
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.white, palette.red)
                        }
                        .offset(x: 5, y: -5)
                        .accessibilityLabel("Remove image \(att.name)")
                    }
                }
                ForEach(pdfAttachments) { pdf in
                    ZStack(alignment: .topTrailing) {
                        HStack(spacing: 8) {
                            Image(systemName: "doc.richtext.fill")
                                .font(.title2)
                                .foregroundStyle(palette.red)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(pdf.name)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(pdf.detail)
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                Text("~\(CompanionFormatters.formatTokens(pdf.estimatedTokens)) tok")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .frame(maxWidth: 190, minHeight: 54, alignment: .leading)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(palette.raised, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.border, lineWidth: 1))
                        .accessibilityElement(children: .combine)

                        Button {
                            pdfAttachments.removeAll { $0.id == pdf.id }
                            hasLocalUnpushedEdits = true
                            scheduleDraftSave()
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(.white, palette.red)
                        }
                        .offset(x: 5, y: -5)
                        .accessibilityLabel("Remove PDF \(pdf.name)")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(palette.surface)
        .overlay(alignment: .top) { Divider().overlay(palette.border) }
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
            return
        }

        let totalWireBytes = totalAttachmentsBytes + bodyText.utf8.count
        guard totalWireBytes < CompanionClient.largeBodyLimit - 65_536 else {
            store.showToast(String(localized: "Payload exceeds 48 MB companion upload limit. Remove an image or PDF.", bundle: .main), isError: true)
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
            store.integrateSession(updated)
            store.setLocalDraft("", sessionID: session.id)
            store.notificationManager.triggerHaptic(.lightTap)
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
            store.integrateSession(updated)
            store.notificationManager.triggerHaptic(.lightTap)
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
            store.integrateSession(updated)
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func saveEditedFollowUp(item: QueuedMessage, message: String) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.editFollowUp(sessionId: session.id, itemId: item.id, message: message)
            store.integrateSession(updated)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func cancelQueued(_ item: QueuedMessage) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.cancelFollowUp(sessionId: session.id, itemId: item.id)
            store.integrateSession(updated)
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
