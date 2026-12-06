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
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore

    public let originalText: String
    public let sessionId: String?
    public let path: String?
    public let model: String?
    public let thinking: String?
    /// The engine for a folder without a session yet ("agy": the Antigravity CLI enhancer); a session brings its own.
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
                        .pickerStyle(.segmented)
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
                            Text(errorMessage)
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.red)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .ompCard(palette, padding: OMPSpace.md, radius: OMPRadius.lg)
                    }

                    if isRunning {
                        HStack(spacing: OMPSpace.sm) {
                            ProgressView()
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(statusText)
                                    .font(OMPFont.rowTitle)
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(2)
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
                        if isRunning { Task { await stopJob() } }
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if let enhancedText {
                        Button("Use Enhanced") {
                            onApply(enhancedText)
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
            .onDisappear {
                pollTask?.cancel()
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

    private func runEnhance() async {
        guard let client = store.activeClient else { return }
        pollTask?.cancel()
        isRunning = true
        enhancedText = nil
        errorMessage = nil
        statusText = "Ground-checking repository…"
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
            jobId = start.id
            enhanceModelName = start.model
            pollTask = Task {
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 700_000_000)
                    guard !Task.isCancelled else { return }
                    do {
                        let st = try await client.pollEnhance(id: start.id)
                        await MainActor.run {
                            if let step = st.step, !step.isEmpty { statusText = step }
                            if st.status == "done" {
                                enhancedText = st.text
                                isRunning = false
                                store.notificationManager.triggerHaptic(.success)
                            } else if st.status == "error" {
                                errorMessage = st.error ?? "Enhance failed."
                                isRunning = false
                                store.notificationManager.triggerHaptic(.error)
                            } else if st.status == "cancelled" {
                                statusText = "Cancelled"
                                isRunning = false
                            }
                        }
                        if st.status != "running" { return }
                    } catch {
                        await MainActor.run {
                            errorMessage = error.localizedDescription
                            isRunning = false
                        }
                        return
                    }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
            isRunning = false
        }
    }

    private func stopJob() async {
        guard let client = store.activeClient, let jobId else { return }
        pollTask?.cancel()
        _ = try? await client.stopEnhance(id: jobId)
        isRunning = false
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
