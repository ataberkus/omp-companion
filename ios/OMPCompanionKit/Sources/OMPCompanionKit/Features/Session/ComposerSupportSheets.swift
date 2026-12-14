import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct HostDirectoryPickerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    @State private var currentPath: String
    @State private var listing: BrowseListing?
    @State private var isLoading = false
    @State private var errorMessage: String?

    public let onSelect: (String) -> Void

    public init(store: AppStore, initialPath: String = "", onSelect: @escaping (String) -> Void) {
        self.store = store
        self._currentPath = State(initialValue: initialPath)
        self.onSelect = onSelect
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }

                if let listing {
                    Section {
                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            Text(listing.path)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(2)
                                .truncationMode(.middle)
                                .ompFullValue(listing.path, title: String(localized: "Current folder", bundle: .main))
                            HStack(spacing: OMPSpace.sm) {
                                if listing.isGit == true {
                                    Label("Git repository", systemImage: "arrow.triangle.branch")
                                        .font(OMPFont.micro.weight(.semibold))
                                        .foregroundStyle(palette.green)
                                        .lineLimit(1)
                                }
                                Spacer(minLength: OMPSpace.sm)
                                Button {
                                    onSelect(listing.path)
                                    dismiss()
                                } label: {
                                    Text("Use Folder")
                                        .font(OMPFont.rowTitle)
                                        .foregroundStyle(palette.accentForeground)
                                        .frame(minHeight: 30)
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(palette.accent)
                            }
                        }
                        .padding(.vertical, OMPSpace.xs)

                        if let parent = listing.parent {
                            Button {
                                Task { await load(path: parent) }
                            } label: {
                                Label("Parent Folder", systemImage: "arrow.up.left.square")
                                    .font(OMPFont.body)
                                    .foregroundStyle(palette.accent)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                        }
                    } header: {
                        ComposerSheetHeader("Current folder")
                    }
                    .listRowBackground(palette.card)

                    if let recent = listing.recent, !recent.isEmpty {
                        Section {
                            ForEach(recent) { item in
                                Button {
                                    onSelect(item.path)
                                    dismiss()
                                } label: {
                                    VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                        Text(item.name)
                                            .font(OMPFont.rowTitle)
                                            .foregroundStyle(palette.foreground)
                                            .lineLimit(1)
                                        Text(item.path)
                                            .font(OMPFont.monoMicro)
                                            .foregroundStyle(palette.muted)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                                }
                            }
                        } header: {
                            ComposerSheetHeader("Recent workspaces")
                        }
                        .listRowBackground(palette.card)
                    }

                    if let roots = listing.roots, !roots.isEmpty {
                        Section {
                            ForEach(roots) { root in
                                Button {
                                    Task { await load(path: root.path) }
                                } label: {
                                    Label(root.name, systemImage: "folder.badge.gearshape")
                                        .font(OMPFont.body)
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(1)
                                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                        .contentShape(Rectangle())
                                }
                            }
                        } header: {
                            ComposerSheetHeader("Quick locations")
                        }
                        .listRowBackground(palette.card)
                    }

                    Section {
                        if listing.dirs.isEmpty {
                            Text("No subfolders")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                        } else {
                            ForEach(listing.dirs) { dir in
                                Button {
                                    Task { await load(path: dir.path) }
                                } label: {
                                    HStack(spacing: OMPSpace.sm) {
                                        Label(dir.name, systemImage: "folder")
                                            .font(OMPFont.body)
                                            .foregroundStyle(palette.foreground)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        Spacer(minLength: OMPSpace.sm)
                                        Image(systemName: "chevron.right")
                                            .font(OMPFont.meta)
                                            .foregroundStyle(palette.muted)
                                            .accessibilityHidden(true)
                                    }
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                            }
                        }
                    } header: {
                        ComposerSheetHeader("Subfolders", count: listing.dirs.count)
                    }
                    .listRowBackground(palette.card)
                } else if isLoading {
                    Section {
                        SkeletonListPlaceholder(count: 4)
                    }
                    .listRowBackground(palette.card)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Choose Host Folder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if isLoading {
                        ProgressView().controlSize(.small)
                    } else {
                        Button {
                            Task { await load(path: currentPath) }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .accessibilityLabel("Refresh folder")
                    }
                }
            }
            .task {
                await load(path: currentPath)
            }
        }
    }

    private func load(path: String) async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let res = try await client.browse(path: path, includeFiles: false)
            listing = res
            currentPath = res.path
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

public struct PromptEnhanceSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore

    public let originalText: String
    public let sessionId: String?
    public let path: String?
    public let model: String?
    public let thinking: String?
    /// The engine for a folder without a session yet ("agy": the Antigravity CLI enhancer, "codex": Codex CLI's); a session
    /// brings its own.
    public let engine: String?
    public let images: [PendingImageAttachment]
    public let onApply: (String) -> Void

    @State private var selectedMode: EnhanceMode
    @State private var jobId: String?
    @State private var statusText: String = "Ready to enhance"
    @State private var enhanceModelName: String?
    @State private var enhancedText: String?
    @State private var isRunning = false
    @State private var errorMessage: String?
    @State private var pollTask: Task<Void, Never>?
    @State private var showComparison = true
    /// The current run: a reply or start that belongs to an earlier run (re-run, stopped) is dropped, never shown.
    @State private var runID = UUID()
    /// Reads are failing on the link (not the job): the status line says so and polling keeps going.
    @State private var isReconnecting = false
    @State private var errorAction: ErrorAction?
    @State private var isVisible = false

    private enum ErrorAction { case rerun, checkAgain }

    private static let pollInterval: UInt64 = 700_000_000
    private static let retryInterval: UInt64 = 2_000_000_000
    /// How long the companion may stay unreachable while the app is in front before a running enhance is reported as
    /// lost. Only time spent trying counts: the app suspended or the phone asleep starts the clock over on return.
    private static let unreachableGrace: TimeInterval = 120

    public init(
        store: AppStore,
        originalText: String,
        sessionId: String? = nil,
        path: String? = nil,
        model: String? = nil,
        thinking: String? = nil,
        engine: String? = nil,
        images: [PendingImageAttachment] = [],
        onApply: @escaping (String) -> Void
    ) {
        self.store = store
        self.originalText = originalText
        self.sessionId = sessionId
        self.path = path
        self.model = model
        self.thinking = thinking
        self.engine = engine
        self.images = images
        self.onApply = onApply
        let mode = EnhanceMode(rawValue: store.snapshot.enhanceMode ?? "full") ?? .full
        self._selectedMode = State(initialValue: mode)
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: OMPSpace.md) {
                    VStack(alignment: .leading, spacing: OMPSpace.sm) {
                        cardLabel("Enhancement mode")

                        Picker("Mode", selection: $selectedMode) {
                            ForEach(EnhanceMode.allCases) { mode in
                                Text(mode.title).tag(mode)
                            }
                        }
                        // Eight modes do not fit a segmented control at phone width; a menu lists them all.
                        .pickerStyle(.menu)
                        .disabled(isRunning)
                        .onChange(of: selectedMode) { _, newMode in
                            Task { await store.setHostEnhanceMode(newMode.rawValue) }
                        }

                        Text(selectedMode.subtitle)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)

                    if let errorMessage {
                        HStack(alignment: .top, spacing: OMPSpace.sm) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.red)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: OMPSpace.sm) {
                                Text(errorMessage)
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.red)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let errorAction {
                                    Button {
                                        switch errorAction {
                                        case .rerun: Task { await runEnhance() }
                                        case .checkAgain: checkAgain()
                                        }
                                    } label: {
                                        Text(errorAction == .rerun ? LocalizedStringKey("Run Again") : LocalizedStringKey("Check Again"))
                                            .font(OMPFont.rowTitle)
                                            .lineLimit(1)
                                            .frame(minHeight: 30)
                                    }
                                    .buttonStyle(.bordered)
                                    .disabled(errorAction == .rerun && !hasDraftText && images.isEmpty)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)
                    }

                    if isRunning {
                        HStack(spacing: OMPSpace.sm) {
                            ProgressView()
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(isReconnecting
                                     ? String(localized: "Reconnecting… The enhance keeps running on the PC.", bundle: .main)
                                     : statusText)
                                    .font(OMPFont.rowTitle)
                                    .foregroundStyle(isReconnecting ? palette.muted : palette.foreground)
                                    .lineLimit(isReconnecting ? 4 : 2)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let enhanceModelName {
                                    Text("Using \(enhanceModelName)")
                                        .font(OMPFont.monoMicro)
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                            }
                            Spacer(minLength: OMPSpace.sm)
                            Button(role: .destructive) {
                                Task { await stopJob() }
                            } label: {
                                Text("Stop")
                                    .font(OMPFont.rowTitle)
                                    .frame(minHeight: 30)
                            }
                            .buttonStyle(.bordered)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)
                    }

                    if let enhancedText {
                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: OMPSpace.sm) {
                                    enhancedTitle
                                    Spacer(minLength: OMPSpace.sm)
                                    compareToggle
                                }
                                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                    enhancedTitle
                                    compareToggle
                                }
                            }

                            if showComparison {
                                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                    Text("Before")
                                        .font(OMPFont.micro.weight(.semibold))
                                        .foregroundStyle(palette.muted)
                                    draftSummary(font: OMPFont.meta)
                                        .foregroundStyle(palette.muted)
                                        .padding(OMPSpace.sm)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                                }
                                .transition(.opacity)
                            }

                            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                if showComparison {
                                    Text("After")
                                        .font(OMPFont.micro.weight(.semibold))
                                        .foregroundStyle(palette.green)
                                }
                                MarkdownView(text: enhancedText)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .animation(OMPMotion.standard(reduceMotion), value: showComparison)
                        .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)
                    } else if !isRunning {
                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            cardLabel("Original draft")
                            draftSummary(font: OMPFont.body)
                                .foregroundStyle(palette.foreground)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)
                    }
                }
                .padding(OMPSpace.lg)
            }
            .background(palette.background)
            .navigationTitle("Enhance Prompt")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        pollTask?.cancel()
                        if isRunning { Task { await stopJob() } } else { forgetPending() }
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if let enhancedText {
                        Button("Use Enhanced") {
                            onApply(enhancedText)
                            forgetPending()
                            store.notificationManager.triggerHaptic(.success)
                            dismiss()
                        }
                    } else {
                        Button("Enhance") {
                            Task { await runEnhance() }
                        }
                        .disabled(isRunning || (!hasDraftText && images.isEmpty))
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                if enhancedText != nil {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: OMPSpace.md) {
                            rerunButton
                            replaceButton
                        }
                        VStack(spacing: OMPSpace.sm) {
                            replaceButton
                            rerunButton
                        }
                    }
                    .padding(.horizontal, OMPSpace.lg)
                    .padding(.vertical, OMPSpace.sm)
                    .background(palette.background)
                    .overlay(alignment: .top) {
                        Divider().overlay(palette.border)
                    }
                }
            }
            .onAppear {
                isVisible = true
                restorePending()
            }
            .onDisappear {
                isVisible = false
                pollTask?.cancel()
            }
            .onChange(of: scenePhase) { _, phase in
                switch phase {
                case .background:
                    // Suspension cuts the read off; the job keeps running on the PC and is read again on return.
                    if isRunning {
                        pollTask?.cancel()
                        pollTask = nil
                    }
                case .active:
                    // Back in front: ask at once rather than at the next timer tick, with a fresh reachability clock.
                    if isRunning, let jobId {
                        startPolling(jobID: jobId, run: runID, immediately: true)
                    } else if errorAction == .checkAgain {
                        checkAgain()
                    }
                default:
                    break
                }
            }
        }
    }

    private func cardLabel(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .font(OMPFont.sectionLabel)
            .foregroundStyle(palette.muted)
            .textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }

    private var enhancedTitle: some View {
        Label("Enhanced Specification", systemImage: "sparkles")
            .font(OMPFont.rowTitle)
            .foregroundStyle(palette.accent)
            .lineLimit(1)
    }

    private var compareToggle: some View {
        HStack(spacing: OMPSpace.xs) {
            Toggle("Show Original", isOn: $showComparison)
                .labelsHidden()
                .tint(palette.accent)
            Text("Compare")
                .font(OMPFont.micro)
                .foregroundStyle(palette.muted)
                .accessibilityHidden(true)
        }
        .fixedSize()
    }

    private var rerunButton: some View {
        Button {
            Task { await runEnhance() }
        } label: {
            Text("Re-run (\(selectedMode.title))")
                .font(OMPFont.rowTitle)
                .lineLimit(1)
                .frame(minHeight: 30)
        }
        .buttonStyle(.bordered)
        .disabled(isRunning)
    }

    private var replaceButton: some View {
        Button {
            if let enhancedText {
                onApply(enhancedText)
                forgetPending()
                store.notificationManager.triggerHaptic(.success)
                dismiss()
            }
        } label: {
            Label("Replace Draft", systemImage: "checkmark.circle.fill")
                .font(OMPFont.rowTitle)
                .foregroundStyle(palette.accentForeground)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.borderedProminent)
        .tint(palette.accent)
    }

    private var hasDraftText: Bool {
        !originalText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The draft's text, or for a draft of only images how many are attached.
    @ViewBuilder
    private func draftSummary(font: Font) -> some View {
        if hasDraftText {
            Text(originalText)
                .font(font)
        } else {
            Label(
                images.count == 1 ? "1 image attached" : "\(images.count) images attached",
                systemImage: "photo"
            )
            .font(font)
        }
    }

    /// Where this composer's enhance is kept on the phone (`AppStore.pendingEnhance`).
    private var enhanceScope: String {
        sessionId.map { "session:\($0)" } ?? "new-session"
    }

    /// Forgets the enhance kept for this composer; with a job ID, only when the kept one is that job.
    private func forgetPending(jobID: String? = nil) {
        if let jobID, store.pendingEnhance(scope: enhanceScope)?.jobID != jobID { return }
        store.setPendingEnhance(nil, scope: enhanceScope)
    }

    /// Reopened for the draft an enhance was started from (the sheet closed, or the app ended in the background
    /// meanwhile): show the result already read, or read the job again.
    private func restorePending() {
        guard jobId == nil, !isRunning, enhancedText == nil,
              let record = store.pendingEnhance(scope: enhanceScope),
              record.originalText == originalText, record.imageCount == images.count else { return }
        jobId = record.jobID
        enhanceModelName = record.model
        if let result = record.result {
            enhancedText = result
            return
        }
        checkAgain()
    }

    /// Reads the current job again after the sheet gave up on reaching the companion, or on reopening.
    private func checkAgain() {
        guard let jobId else { return }
        errorMessage = nil
        errorAction = nil
        isReconnecting = false
        isRunning = true
        statusText = String(localized: "Checking on the enhance…", bundle: .main)
        let run = UUID()
        runID = run
        startPolling(jobID: jobId, run: run, immediately: true)
    }

    private func runEnhance() async {
        guard let client = store.activeClient else { return }
        let run = UUID()
        runID = run
        pollTask?.cancel()
        pollTask = nil
        jobId = nil
        isRunning = true
        isReconnecting = false
        enhancedText = nil
        errorMessage = nil
        errorAction = nil
        statusText = String(localized: "Ground-checking repository…", bundle: .main)
        do {
            let start = try await client.startEnhance(
                text: originalText,
                mode: selectedMode.rawValue,
                sessionId: sessionId,
                path: path,
                model: model,
                thinking: thinking,
                engine: engine,
                images: images.map(\.wireImagePart)
            )
            // Stopped or run again while this start was on its way: the job it made is not wanted.
            guard run == runID else {
                _ = try? await client.stopEnhance(id: start.id)
                return
            }
            jobId = start.id
            enhanceModelName = start.model
            store.setPendingEnhance(
                PendingEnhance(jobID: start.id, originalText: originalText, imageCount: images.count, model: start.model),
                scope: enhanceScope
            )
            // Closed meanwhile: the kept record lets a reopened sheet read the job; nobody watches it now.
            guard isVisible else { return }
            startPolling(jobID: start.id, run: run, immediately: false)
        } catch {
            guard run == runID else { return }
            errorMessage = error.localizedDescription
            isRunning = false
        }
    }

    private func startPolling(jobID: String, run: UUID, immediately: Bool) {
        pollTask?.cancel()
        pollTask = Task { @MainActor in
            await pollLoop(jobID: jobID, run: run, immediately: immediately)
        }
    }

    /// Reads the job until it settles. A failed read is the link failing, not the job (it runs on the PC): transient
    /// failures are retried while the companion has answered within `unreachableGrace`, with the status line saying so.
    @MainActor
    private func pollLoop(jobID: String, run: UUID, immediately: Bool) async {
        guard let client = store.activeClient else { return }
        var lastContact = Date()
        var lastTry: Date?
        var delay: UInt64 = immediately ? 0 : Self.pollInterval
        while true {
            if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
            guard !Task.isCancelled, run == runID else { return }
            let began = Date()
            // Back from a suspension or sleep between reads: that time was not spent trying.
            if let lastTry, began.timeIntervalSince(lastTry) > 10 { lastContact = began }
            do {
                let status = try await client.pollEnhance(id: jobID)
                lastTry = Date()
                guard !Task.isCancelled, run == runID else { return }
                lastContact = Date()
                isReconnecting = false
                if settle(status) { return }
                delay = Self.pollInterval
            } catch {
                let now = Date()
                lastTry = now
                guard !Task.isCancelled, run == runID else { return }
                // A read that outlasted its own timeout spanned a suspension: it says nothing about the link now.
                if now.timeIntervalSince(began) > 30 { lastContact = now }
                let apiError = error as? CompanionAPIError
                if apiError?.kind == .notFound {
                    isRunning = false
                    isReconnecting = false
                    jobId = nil
                    forgetPending(jobID: jobID)
                    errorMessage = String(
                        localized: "This enhance is no longer on the companion: it restarted, or the result was kept longer than an hour. Run it again.",
                        bundle: .main
                    )
                    errorAction = .rerun
                    return
                }
                let transient = apiError?.isTransient == true
                if transient, now.timeIntervalSince(lastContact) < Self.unreachableGrace {
                    isReconnecting = true
                    delay = Self.retryInterval
                    continue
                }
                // The job may still be running (or done) on the PC; it stays kept, and Check Again reads it.
                isRunning = false
                isReconnecting = false
                errorMessage = transient
                    ? String(localized: "The companion has not answered for 2 minutes. The enhance may still be running on the PC; check again once the connection is back.", bundle: .main)
                    : error.localizedDescription
                errorAction = .checkAgain
                store.notificationManager.triggerHaptic(.error)
                return
            }
        }
    }

    /// Applies a reply; true once the job has settled.
    @MainActor
    private func settle(_ status: EnhanceStatusResponse) -> Bool {
        if let step = status.step, !step.isEmpty { statusText = step }
        if let model = status.model, !model.isEmpty { enhanceModelName = model }
        switch status.status {
        case "done":
            enhancedText = status.text
            isRunning = false
            // Kept until applied or dismissed: a closed sheet or an app ended now still finds the result.
            if var record = store.pendingEnhance(scope: enhanceScope), record.jobID == status.id {
                record.result = status.text
                store.setPendingEnhance(record, scope: enhanceScope)
            }
            store.notificationManager.triggerHaptic(.success)
        case "error":
            errorMessage = status.error ?? String(localized: "Enhance failed.", bundle: .main)
            errorAction = .rerun
            isRunning = false
            forgetPending(jobID: status.id)
            store.notificationManager.triggerHaptic(.error)
        case "cancelled":
            statusText = String(localized: "Cancelled", bundle: .main)
            isRunning = false
            forgetPending(jobID: status.id)
        default:
            return false
        }
        return true
    }

    private func stopJob() async {
        // Any start or read still on its way belongs to the run being stopped.
        runID = UUID()
        pollTask?.cancel()
        pollTask = nil
        isRunning = false
        isReconnecting = false
        forgetPending()
        guard let client = store.activeClient, let jobId else { return }
        _ = try? await client.stopEnhance(id: jobId)
    }
}

/// Sentence-case list section header with an optional count (never all caps).
private struct ComposerSheetHeader: View {
    @Environment(\.ompPalette) private var palette
    let title: LocalizedStringKey
    var count: Int?

    init(_ title: LocalizedStringKey, count: Int? = nil) {
        self.title = title
        self.count = count
    }

    var body: some View {
        HStack(spacing: OMPSpace.sm) {
            Text(title)
                .font(OMPFont.sectionLabel)
                .foregroundStyle(palette.muted)
            if let count {
                Text(verbatim: "\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted.opacity(0.8))
            }
        }
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
