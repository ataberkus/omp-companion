import SwiftUI
import QuickLook

#if canImport(UIKit)
import UIKit
#endif

/// Which queued follow-up the composer opened in the sheet, and whether straight in the editor.
struct QueuedMessageSheetRequest: Identifiable {
    let id = UUID()
    let item: QueuedMessage
    let startEditing: Bool
}

/// A queued follow-up read in full and edited in a full-height editor, as the web's queue viewer: formatted as in the
/// chat (or its raw text), its images and PDFs, where it stands in the queue ("2 / 5", ‹ ›) and when it goes out.
/// It follows the session as the host reports it, so a message sent, removed or changed elsewhere while it is open keeps
/// the text being edited and says what happened. Closing with unsaved changes asks first.
@MainActor
struct QueuedMessageSheet: View {
    private enum Busy { case save, send, remove, requeue }
    /// The companion's limit for a queued message's text (`edit_follow_up` / `follow_up` in session-command.mjs).
    private static let maxCharacters = 200_000
    /// Past this a message opens as plain text, which lays out at once; Formatted stays one tap away.
    private static let formattedLimit = 100_000

    @Environment(\.ompPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: AppStore
    let sessionID: String

    @State private var currentID: String
    @State private var isEditing: Bool
    @State private var draft: String
    /// The text the edit started from; the host's text differing from it means it was changed elsewhere meanwhile.
    @State private var baseText: String
    /// The message as last seen in the queue, still shown once it has left it.
    @State private var lastKnown: QueuedMessage
    @State private var rawOverride: Bool?
    @State private var busy: Busy?
    @State private var showDiscardConfirm = false
    @State private var afterDiscard: (() -> Void)?
    @State private var showRemoveConfirm = false
    @State private var lightboxImage: LightboxImagePayload?
    @State private var pdfPreviewURL: URL?
    @State private var openingPdfID: String?
    @FocusState private var editorFocused: Bool

    init(store: AppStore, sessionID: String, item: QueuedMessage, startEditing: Bool) {
        self.store = store
        self.sessionID = sessionID
        _currentID = State(initialValue: item.id)
        _isEditing = State(initialValue: startEditing)
        _draft = State(initialValue: item.text)
        _baseText = State(initialValue: item.text)
        _lastKnown = State(initialValue: item)
    }

    // MARK: - State from the host

    private var session: SessionSummary? { store.snapshot.sessions.first { $0.id == sessionID } }
    private var items: [QueuedMessage] { session?.queuedMessages ?? [] }
    private var index: Int? { items.firstIndex { $0.id == currentID } }
    private var item: QueuedMessage { index.map { items[$0] } ?? lastKnown }
    private var isGone: Bool { index == nil }
    /// While OMP works a queued message goes when it finishes; otherwise with the user's next message.
    private var isLive: Bool { session?.status == .running || session?.status == .queued }
    private var hasAttachments: Bool { item.hasImage == true || !(item.imagePreview ?? []).isEmpty || !(item.pdfs ?? []).isEmpty }
    private var showsRaw: Bool { rawOverride ?? (item.text.count > Self.formattedLimit) }
    private var isDirty: Bool {
        guard isEditing else { return false }
        return isGone ? !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : draft != baseText
    }
    private var changedElsewhere: Bool { isEditing && !isGone && busy == nil && item.text != baseText }
    private var canAct: Bool { store.canPerformMutatingActions && busy == nil }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                infoBar
                if let notice {
                    noticeBanner(notice)
                }
                Divider()
                if isEditing { editor } else { reader }
                // Editing a queued message, Save and Cancel sit in the toolbar; nothing else applies.
                if !isEditing || isGone {
                    Divider()
                    actionBar
                }
            }
            .background(palette.background)
            .navigationTitle(isEditing ? Text("Edit Queued Message") : Text("Queued Message"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbarContent }
        }
        .interactiveDismissDisabled(isDirty || busy != nil)
        .confirmationDialog("Discard your changes?", isPresented: $showDiscardConfirm, titleVisibility: .visible) {
            Button("Discard Changes", role: .destructive) {
                let next = afterDiscard
                afterDiscard = nil
                next?()
            }
            Button("Keep Editing", role: .cancel) { afterDiscard = nil }
        } message: {
            Text("Your edit to this queued message has not been saved.")
        }
        .confirmationDialog("Remove this queued message?", isPresented: $showRemoveConfirm, titleVisibility: .visible) {
            Button("Remove", role: .destructive) { Task { await remove() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("It has not been sent to OMP.")
        }
        .imageLightbox(item: $lightboxImage, store: store)
        .quickLookPreview($pdfPreviewURL)
        .onChange(of: items) { _, new in
            if let i = new.firstIndex(where: { $0.id == currentID }) { lastKnown = new[i] }
        }
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            if isEditing {
                Button(isGone ? LocalizedStringKey("Discard") : LocalizedStringKey("Cancel")) { cancelEdit() }
                    .keyboardShortcut(.escape, modifiers: [])
                    .disabled(busy != nil)
            } else {
                Button("Done") { dismiss() }
                    .keyboardShortcut(.escape, modifiers: [])
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            if isEditing {
                if isGone {
                    Button(busy == .requeue ? LocalizedStringKey("Sending…") : isLive ? LocalizedStringKey("Queue as New") : LocalizedStringKey("Send as New")) {
                        Task { await requeue() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(!canAct)
                } else {
                    Button(busy == .save ? LocalizedStringKey("Saving…") : LocalizedStringKey("Save")) { Task { await save() } }
                        .fontWeight(.semibold)
                        .keyboardShortcut(.return, modifiers: .command)
                        .disabled(!canAct)
                }
            }
        }
    }

    // MARK: - Info bar: position, size, when it goes out, how it is shown

    private var infoBar: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            HStack(spacing: OMPSpace.xs) {
                if !isEditing && (isGone ? !items.isEmpty : items.count > 1) {
                    OMPIconButton("chevron.left", label: String(localized: "Previous queued message", bundle: .main), tint: palette.foreground) {
                        step(-1)
                    }
                    Text(positionLabel)
                        .font(OMPFont.meta.monospacedDigit().weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .accessibilityLabel(positionAccessibilityLabel)
                    OMPIconButton("chevron.right", label: String(localized: "Next queued message", bundle: .main), tint: palette.foreground) {
                        step(1)
                    }
                } else if !isGone && items.count > 1 {
                    Text(positionLabel)
                        .font(OMPFont.meta.monospacedDigit().weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .frame(minHeight: 44)
                        .accessibilityLabel(positionAccessibilityLabel)
                }
                Spacer(minLength: OMPSpace.sm)
                if !isEditing && !item.text.isEmpty {
                    Picker("Show as", selection: Binding(get: { showsRaw }, set: { rawOverride = $0 })) {
                        Text("Formatted").tag(false)
                        Text("Raw").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .fixedSize()
                    .frame(minHeight: 44)
                }
            }
            HStack(spacing: OMPSpace.md) {
                let text = isEditing ? draft : item.text
                if !text.isEmpty {
                    Text(sizeLabel(text))
                        .foregroundStyle(text.count > Self.maxCharacters ? palette.red : palette.muted)
                }
                if !isGone {
                    Text(isLive ? LocalizedStringKey("Sends when OMP finishes") : LocalizedStringKey("Sends after your next message"))
                        .foregroundStyle(palette.muted)
                }
            }
            .font(OMPFont.meta.monospacedDigit())
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
        .padding(.horizontal, OMPSpace.lg)
        .padding(.vertical, OMPSpace.xs)
    }

    private var positionLabel: String {
        guard let index else { return String(localized: "– / \(items.count)", bundle: .main) }
        return String(localized: "\(index + 1) / \(items.count)", bundle: .main)
    }

    private var positionAccessibilityLabel: String {
        guard let index else { return String(localized: "Not in the queue", bundle: .main) }
        return String(localized: "Message \(index + 1) of \(items.count)", bundle: .main)
    }

    private func sizeLabel(_ text: String) -> String {
        var lines = 1
        for ch in text.utf8 where ch == 10 { lines += 1 }
        let chars = text.count
        let linePart = lines == 1 ? String(localized: "1 line", bundle: .main) : String(localized: "\(lines) lines", bundle: .main)
        let charPart = chars == 1 ? String(localized: "1 character", bundle: .main) : String(localized: "\(chars) characters", bundle: .main)
        let size = "\(linePart) · \(charPart)"
        return chars > Self.maxCharacters
            ? size + " · " + String(localized: "over the \(Self.maxCharacters) limit", bundle: .main)
            : size
    }

    // MARK: - Notices

    private var notice: String? {
        if !store.canPerformMutatingActions {
            return String(localized: "The PC is not reachable: you can read this message, and change it once it answers.", bundle: .main)
        }
        if busy != nil { return nil }
        if isGone {
            if isEditing {
                return String(localized: "This message left the queue while you were editing: it was sent or removed. Your text is still here, to send as a new message or copy.", bundle: .main)
            }
            return items.isEmpty
                ? String(localized: "The queue is empty: this message was sent or removed.", bundle: .main)
                : String(localized: "This message is no longer queued: it was sent or removed.", bundle: .main)
        }
        if changedElsewhere {
            return String(localized: "This message was changed elsewhere while you were editing. Saving replaces that version with yours.", bundle: .main)
        }
        return nil
    }

    private func noticeBanner(_ text: String) -> some View {
        HStack(alignment: .center, spacing: OMPSpace.sm) {
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(palette.amber)
                .accessibilityHidden(true)
            Text(text)
                .font(OMPFont.meta)
                .foregroundStyle(palette.foreground)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if changedElsewhere {
                Button("Load That Version") { loadHostVersion() }
                    .font(OMPFont.meta.weight(.semibold))
                    .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, OMPSpace.lg)
        .padding(.vertical, OMPSpace.sm)
        .background(palette.amberSoft)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Reader and editor

    private var reader: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: OMPSpace.md) {
                if item.text.isEmpty {
                    Text(emptyLabel)
                        .font(OMPFont.body)
                        .foregroundStyle(palette.muted)
                } else if showsRaw {
                    Text(verbatim: item.text)
                        .font(.callout.monospaced())
                        .foregroundStyle(palette.foreground)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    MarkdownView(text: item.text)
                        .textSelection(.enabled)
                }
                attachments
            }
            .padding(OMPSpace.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        // A new message starts at its top.
        .id(currentID)
    }

    private var emptyLabel: String {
        let hasImage = item.hasImage == true || !(item.imagePreview ?? []).isEmpty
        let hasPdf = !(item.pdfs ?? []).isEmpty
        if hasImage && hasPdf { return String(localized: "No text: this message sends only its attachments.", bundle: .main) }
        return hasImage
            ? String(localized: "No text: this message sends only its image.", bundle: .main)
            : String(localized: "No text: this message sends only its PDF.", bundle: .main)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextEditor(text: $draft)
                .font(.body)
                // Prompts are full of paths and identifiers: no autocorrect rewriting them (as the composer).
                .autocorrectionDisabled()
                .foregroundStyle(palette.foreground)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, OMPSpace.md)
                .padding(.vertical, OMPSpace.xs)
                .background(palette.card)
                .focused($editorFocused)
                .disabled(busy != nil)
                .accessibilityLabel(Text("Queued message text"))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if hasAttachments {
                Divider()
                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                    Text("Attachments stay as they are")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                    attachments
                }
                .padding(.horizontal, OMPSpace.lg)
                .padding(.vertical, OMPSpace.sm)
            }
        }
        .onAppear { editorFocused = true }
    }

    @ViewBuilder
    private var attachments: some View {
        let previews = item.imagePreview ?? []
        let refs = item.images ?? []
        if !previews.isEmpty || !refs.isEmpty {
            MessageImageStrip(store: store, previews: previews, refs: refs) { payload in
                presentLightbox(payload, in: $lightboxImage)
            }
        } else if item.hasImage == true {
            Label("Image attached", systemImage: "photo")
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
        }
        if let pdfs = item.pdfs, !pdfs.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: OMPSpace.sm) {
                    ForEach(Array(pdfs.enumerated()), id: \.offset) { _, pdf in
                        pdfChip(pdf)
                    }
                }
            }
        }
    }

    /// One PDF the message carries; one with a stored ID opens in QuickLook (as in the transcript).
    private func pdfChip(_ pdf: MessagePdf) -> some View {
        let detail = PdfAttachmentProcessor.detail(pages: pdf.pages, bytes: pdf.bytes)
        let isOpening = pdf.storedID != nil && openingPdfID == pdf.storedID
        return Button {
            Task { await openPdf(pdf) }
        } label: {
            HStack(spacing: OMPSpace.sm) {
                if isOpening {
                    ProgressView().controlSize(.small)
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
                        Text(isOpening ? String(localized: "Downloading…", bundle: .main) : detail)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: 240, minHeight: 44, alignment: .leading)
            .padding(.horizontal, 10)
            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
            .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(pdf.storedID == nil || openingPdfID != nil)
        .accessibilityLabel("Open \(pdf.name)\(detail.isEmpty ? "" : ", \(detail)")")
    }

    // MARK: - Actions bar

    /// Reading: Remove, Copy, Edit and Send/Steer Now. Once the message has left the queue only Copy remains (the
    /// text being edited, if any: the toolbar then offers to send it as a new message).
    private var actionBar: some View {
        Group {
            if isGone {
                HStack(spacing: OMPSpace.sm) {
                    actionButton("Copy", systemImage: "doc.on.doc", tint: palette.foreground) { copyText(isEditing ? draft : item.text) }
                    Spacer(minLength: 0)
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    readActions(showsTitles: true)
                    readActions(showsTitles: false)
                }
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.xs)
        .background(palette.surface)
    }

    private func readActions(showsTitles: Bool) -> some View {
        HStack(spacing: OMPSpace.xs) {
            actionButton("Remove", systemImage: "trash", tint: palette.red, showsTitle: showsTitles) { showRemoveConfirm = true }
                .disabled(!canAct)
            Spacer(minLength: OMPSpace.xs)
            actionButton("Copy", systemImage: "doc.on.doc", tint: palette.foreground, showsTitle: showsTitles) { copyText(item.text) }
            actionButton("Edit", systemImage: "pencil", tint: palette.foreground, showsTitle: showsTitles) { startEditing() }
                .disabled(!canAct)
            Button {
                Task { await sendNow() }
            } label: {
                Label(busy == .send ? LocalizedStringKey("Sending…") : isLive ? LocalizedStringKey("Steer Now") : LocalizedStringKey("Send Now"), systemImage: "arrow.up.circle.fill")
                    .font(OMPFont.body.weight(.semibold))
                    .foregroundStyle(palette.accentForeground)
                    .padding(.horizontal, OMPSpace.md)
                    .frame(minHeight: 36)
                    .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.md))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!canAct)
            .accessibilityHint(isLive
                ? String(localized: "Redirects the current work with this message", bundle: .main)
                : String(localized: "Sends this message now", bundle: .main))
        }
    }

    private func actionButton(_ title: LocalizedStringKey, systemImage: String, tint: Color, showsTitle: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Group {
                if showsTitle {
                    Label(title, systemImage: systemImage)
                } else {
                    Label(title, systemImage: systemImage).labelStyle(.iconOnly)
                }
            }
            .font(OMPFont.body.weight(.medium))
            .foregroundStyle(tint)
            .padding(.horizontal, OMPSpace.sm)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - Behaviour

    private func step(_ delta: Int) {
        guard !isEditing, !items.isEmpty else { return }
        let next: Int
        if let index {
            guard items.count > 1 else { return }
            next = (index + delta + items.count) % items.count
        } else {
            next = delta > 0 ? 0 : items.count - 1
        }
        currentID = items[next].id
        lastKnown = items[next]
        store.notificationManager.triggerHaptic(.selection)
    }

    private func startEditing() {
        guard !isGone else { return }
        draft = item.text
        baseText = item.text
        isEditing = true
    }

    /// Asks before throwing away an unsaved edit, then runs `action`.
    private func confirmingDiscard(_ action: @escaping () -> Void) {
        if isDirty {
            afterDiscard = action
            showDiscardConfirm = true
        } else {
            action()
        }
    }

    private func cancelEdit() {
        confirmingDiscard {
            isEditing = false
            editorFocused = false
            draft = item.text
        }
    }

    private func loadHostVersion() {
        confirmingDiscard {
            draft = item.text
            baseText = item.text
        }
    }

    private func copyText(_ text: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = text
        #endif
        store.notificationManager.triggerHaptic(.selection)
        store.showToast(String(localized: "Copied message", bundle: .main))
    }

    private func save() async {
        guard canAct, !isGone, let client = store.activeClient else { return }
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !hasAttachments {
            store.showToast(String(localized: "Write a message, or remove it from the queue instead.", bundle: .main), isError: true)
            store.notificationManager.triggerHaptic(.warning)
            return
        }
        if draft.count > Self.maxCharacters {
            store.showToast(String(localized: "Shorten the message to \(Self.maxCharacters) characters or fewer.", bundle: .main), isError: true)
            store.notificationManager.triggerHaptic(.warning)
            return
        }
        if draft == item.text {
            isEditing = false
            return
        }
        busy = .save
        defer { busy = nil }
        do {
            let updated = try await client.editFollowUp(sessionId: sessionID, itemId: currentID, message: draft)
            store.integrateSession(updated, from: client)
            baseText = draft
            isEditing = false
            editorFocused = false
            store.notificationManager.triggerHaptic(.success)
            store.showToast(String(localized: "Saved", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func sendNow() async {
        guard canAct, !isGone, let client = store.activeClient else { return }
        busy = .send
        defer { busy = nil }
        do {
            let updated = try await client.sendFollowUpNow(sessionId: sessionID, itemId: currentID)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.lightTap)
            dismiss()
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func remove() async {
        guard canAct, let at = index, let client = store.activeClient else { return }
        busy = .remove
        defer { busy = nil }
        do {
            let updated = try await client.cancelFollowUp(sessionId: sessionID, itemId: currentID)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.success)
            store.showToast(String(localized: "Removed from the queue", bundle: .main))
            let rest = updated.queuedMessages ?? []
            if rest.isEmpty {
                dismiss()
            } else {
                let next = rest[min(at, rest.count - 1)]
                currentID = next.id
                lastKnown = next
            }
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    /// The edited message left the queue meanwhile: its text goes again as a new message (queued while OMP works).
    private func requeue() async {
        guard canAct, let client = store.activeClient else { return }
        let message = draft
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            store.showToast(String(localized: "There is no text to send.", bundle: .main), isError: true)
            return
        }
        if message.count > Self.maxCharacters {
            store.showToast(String(localized: "Shorten the message to \(Self.maxCharacters) characters or fewer.", bundle: .main), isError: true)
            return
        }
        let live = isLive
        busy = .requeue
        defer { busy = nil }
        do {
            let updated = try await client.sendSessionPrompt(sessionId: sessionID, type: "follow_up", message: message)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.success)
            store.showToast(live
                ? String(localized: "Queued again. Sends when OMP finishes", bundle: .main)
                : String(localized: "Sent", bundle: .main))
            isEditing = false
            dismiss()
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    /// Downloads a stored PDF (`GET /api/attachment`) to a temporary file named after it and shows it in QuickLook.
    private func openPdf(_ pdf: MessagePdf) async {
        guard let id = pdf.storedID, openingPdfID == nil, let client = store.activeClient else { return }
        let base = PdfAttachmentProcessor.sanitizeName(pdf.name)
        let fileName = base.lowercased().hasSuffix(".pdf") ? base : base + ".pdf"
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
}
