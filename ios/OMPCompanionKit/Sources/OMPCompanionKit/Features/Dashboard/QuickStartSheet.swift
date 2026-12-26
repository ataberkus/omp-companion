import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

#if canImport(UIKit)
import UIKit
#endif

public struct QuickStartSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var folderPath: String = ""
    @State private var title: String = ""
    @State private var prompt: String = ""
    @State private var isolate: Bool = false
    @State private var selectedModel: String = ""
    @State private var selectedThinking: String = ""
    @State private var autoApprove: Bool = false
    @State private var fastMode: Bool = false
    @State private var advisorEnabled: Bool = false
    @State private var launchOptions: SessionLaunchOptions?
    @State private var attachments: [PendingImageAttachment] = []
    @State private var engine: String = "omp"
    @State private var claudeModel: String = "sonnet"
    @State private var claudeEffort: String = ""
    @State private var agyModel: String = "gemini-4-carbon"
    @State private var agyEffort: String = ""
    /// "" is Codex's own default (Settings › Codex CLI, else its config.toml, else its model list's).
    @State private var codexModel: String = ""
    @State private var codexEffort: String = ""
    /// The engine last picked here; until there is one, Settings › Default engine decides.
    @AppStorage("omp.newSessionEngine") private var lastEngine: String = ""

    @State private var showWorktreeSetup = false
    @State private var showFolderPicker = false
    @State private var showLaunchOptions = false
    @State private var showEnhanceSheet = false
    @State private var showCamera = false
    @State private var showFileImporter = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var videoUploader = VideoUploader()
    @State private var isStarting = false
    @State private var errorMessage: String?
    /// How the picked folder would be isolated (GET /api/browse's isolation): "worktree" in a repository with a commit,
    /// "copy" otherwise (a folder copy). Nil until the folder is read.
    @State private var folderIsolation: String?
    /// What a folder copy of the picked folder would take, read while isolation is on in copy mode.
    @State private var copySize: CopyEstimate?
    /// Start was tapped for a copy past 1 GB: the alert asks first, then starts this way.
    @State private var pendingBigCopy: StartMode?
    @State private var confirmingLiveVoice = false

    private enum StartMode {
        case prompt, draft
        /// A `/live` call in the new session, on this phone's audio or the companion computer's; the prompt stays unsent in its composer.
        case liveHere, liveOnComputer

        var isLive: Bool { self == .liveHere || self == .liveOnComputer }
    }

    public init(store: AppStore) {
        self.store = store
    }

    private var isClaude: Bool { engine == ClaudeCode.engine }
    private var isAgy: Bool { engine == AntigravityCLI.engine }
    private var isCodex: Bool { engine == CodexCLI.engine }
    private var isCli: Bool { isClaude || isAgy || isCodex }

    private var codexAvailableModels: [CodexCLI.Model] {
        if let m = store.codexStatus?.models, !m.isEmpty { return m }
        return CodexCLI.defaultModels
    }

    private var agyAvailableModels: [AntigravityCLI.Choice] {
        if let m = store.agyStatus?.models, !m.isEmpty { return m }
        return AntigravityCLI.defaultModels
    }

    private var copyMode: Bool { folderIsolation == "copy" }

    /// What the isolation toggle does for the engine and folder picked, as on the web's New session.
    private var isolateHint: Text {
        guard isolate else { return copyMode ? Text("Works in the folder itself") : Text("Works in the folder on its current branch") }
        if copyMode {
            return isClaude
                ? Text("Works in a copy of the folder (without node_modules and build output); you apply its changes to the folder afterwards. Claude Code’s own worktrees are turned off")
                : isAgy || isCodex
                ? Text("Works in a copy of the folder (without node_modules and build output); you apply its changes to the folder afterwards")
                : Text("Works in a copy of the folder (without node_modules and build output); you apply its changes to the folder afterwards")
        }
        return isClaude
            ? Text("Claude Code also runs only in this worktree; its own worktrees are turned off")
            : isAgy
            ? Text("Antigravity CLI runs only in this worktree")
            : isCodex
            ? Text("Codex CLI runs only in this worktree; its sandbox writes there and to the extra folders")
            : Text("Creates an isolated `omp-web/...` branch & working directory")
    }
    private var bigCopyText: String? {
        guard isolate, copyMode, let est = copySize, est.big == true else { return nil }
        let size = CompanionFormatters.formatBytes(est.bytes)
        let files = est.files ?? 0
        return est.partial == true
            ? String(localized: "The copy will take about \(size) (\(files) files or more).", bundle: .main)
            : String(localized: "The copy will take about \(size) (\(files) files).", bundle: .main)
    }

    /// Reads the folder's isolation mode, and while isolation is on in copy mode, its copy size.
    private func loadIsolation() async {
        let path = folderPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !path.isEmpty, let client = store.activeClient else { folderIsolation = nil; copySize = nil; return }
        try? await Task.sleep(nanoseconds: 400_000_000)
        guard !Task.isCancelled else { return }
        if let listing = try? await client.browse(path: path) {
            folderIsolation = listing.isolation ?? (listing.isGit == true ? "worktree" : "copy")
        }
        guard isolate, copyMode, !Task.isCancelled else { copySize = nil; return }
        copySize = try? await client.copyEstimate(path: path)
    }

    private var currentModelEntry: ModelEntry? {
        store.availableModels.first { $0.selector == selectedModel }
    }

    private var availableThinkingLevels: [String] {
        if let entry = currentModelEntry, let levels = entry.thinking, !levels.isEmpty {
            return levels
        }
        return store.thinkingLevels
    }

    private var estimatedTotalTokens: Int {
        let imgTokens = attachments.reduce(0) { $0 + $1.estimatedTokens }
        let textTokens = max(0, (prompt.utf8.count + 3) / 4)
        return imgTokens + textTokens
    }

    private enum EngineChoice: String, CaseIterable, Identifiable {
        case omp
        case claude
        case agy
        case codex

        var id: String { rawValue }

        var title: String {
            switch self {
            case .omp: return "OMP"
            case .claude: return String(localized: "Claude Code", bundle: .main)
            case .agy: return String(localized: "Antigravity", bundle: .main)
            case .codex: return "Codex"
            }
        }
    }

    private var engineChoice: Binding<EngineChoice> {
        Binding(
            get: {
                if engine == ClaudeCode.engine { return .claude }
                if engine == AntigravityCLI.engine { return .agy }
                if engine == CodexCLI.engine { return .codex }
                return .omp
            },
            set: {
                switch $0 {
                case .omp: engine = "omp"
                case .claude: engine = ClaudeCode.engine
                case .agy: engine = AntigravityCLI.engine
                case .codex: engine = CodexCLI.engine
                }
            }
        )
    }

    private var promptMinHeight: CGFloat { density == .compact ? 96 : 128 }

    private func projectChip(_ project: WorkspaceProject) -> some View {
        let isSelected = folderPath == project.path
        return Button {
            folderPath = project.path
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Circle()
                    .fill(Color.fromCSS(project.color))
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(project.name)
                    .font(OMPFont.meta.weight(.medium))
                    .lineLimit(1)
            }
            .padding(.horizontal, OMPSpace.sm)
            .padding(.vertical, OMPSpace.xs)
            .foregroundStyle(isSelected ? palette.foreground : palette.muted)
            .background(isSelected ? palette.accentSoft : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous)
                    .stroke(isSelected ? palette.accentLine : Color.clear, lineWidth: 1)
            )
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityHint(project.path)
    }

    /// Photos, camera, files, paste and Enhance under the prompt.
    private func attachmentBar(iconOnly: Bool) -> some View {
        HStack(spacing: iconOnly ? OMPSpace.xs : OMPSpace.md) {
            PhotosPicker(selection: $photoItems, maxSelectionCount: 6, matching: .any(of: [.images, .videos])) {
                attachmentLabel("Photos", systemImage: "photo.on.rectangle", iconOnly: iconOnly)
            }

            Button {
                showCamera = true
            } label: {
                attachmentLabel("Camera", systemImage: "camera", iconOnly: iconOnly)
            }

            Button {
                showFileImporter = true
            } label: {
                attachmentLabel("Files", systemImage: "doc", iconOnly: iconOnly)
            }

            #if canImport(UIKit)
            Button {
                pasteClipboardImage()
            } label: {
                attachmentLabel("Paste", systemImage: "doc.on.clipboard", iconOnly: iconOnly)
            }
            #endif

            Spacer(minLength: 0)

            // A prompt of only images enhances too (as on the web).
            if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty {
                Button {
                    // The enhance sheet has no text input; close the prompt editor's keyboard first.
                    #if canImport(UIKit)
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    #endif
                    showEnhanceSheet = true
                } label: {
                    attachmentLabel("Enhance", systemImage: "sparkles", iconOnly: iconOnly)
                        .fontWeight(.semibold)
                }
                .tint(palette.accent)
            }
        }
        .tint(palette.accent)
    }

    private func attachmentLabel(_ title: LocalizedStringKey, systemImage: String, iconOnly: Bool) -> some View {
        Label(title, systemImage: systemImage)
            .font(OMPFont.meta.weight(.medium))
            .labelStyle(AttachmentLabelStyle(iconOnly: iconOnly))
            .lineLimit(1)
            .fixedSize()
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }

    public var body: some View {
        NavigationStack {
            Form {
                if let errorMessage {
                    Section {
                        Label {
                            Text(errorMessage)
                                .fixedSize(horizontal: false, vertical: true)
                        } icon: {
                            Image(systemName: "exclamationmark.triangle.fill")
                        }
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.red)
                    }
                    .listRowBackground(palette.redSoft)
                }

                Section {
                    if !store.visibleProjects.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: OMPSpace.xs) {
                                ForEach(store.orderedProjects()) { project in
                                    projectChip(project)
                                }
                            }
                        }
                        .listRowInsets(EdgeInsets(top: 0, leading: OMPSpace.sm, bottom: 0, trailing: OMPSpace.sm))
                    }

                    HStack(spacing: OMPSpace.sm) {
                        TextField("/path/to/workspace", text: $folderPath)
                            .font(OMPFont.mono)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .frame(minHeight: 44)

                        OMPIconButton("folder.badge.plus", label: String(localized: "Browse host folders", bundle: .main), tint: palette.accent) {
                            showFolderPicker = true
                        }
                    }

                    // Sent for both engines (quick-start's isolate, off unless toggled here): the companion's worktree is
                    // the only one a session gets, since neither engine makes its own (claude-runner.mjs
                    // CLAUDE_BLOCKED_TOOLS, omp-git-guard.js).
                    Toggle(isOn: $isolate) {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text(copyMode ? "Isolate in a Folder Copy" : "Isolate in Git Worktree")
                                .font(OMPFont.body)
                            isolateHint
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            if let bigCopyText {
                                Text(bigCopyText)
                                    .font(OMPFont.meta.weight(.semibold))
                                    .foregroundStyle(palette.amber)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .tint(palette.accent)
                    .padding(.vertical, density.formRowVerticalPadding)
                    .task(id: "\(folderPath)|\(isolate)") { await loadIsolation() }

                    if isolate && folderIsolation == "worktree" {
                        Button { showWorktreeSetup = true } label: {
                            Label("Configure worktree setup", systemImage: "hammer")
                        }
                        .disabled(!store.canPerformMutatingActions)
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Workspace folder", bundle: .main))
                }
                .listRowBackground(palette.card)

                Section {
                    TextField("Session Title (optional — auto-generated from prompt)", text: $title)
                        .font(OMPFont.body)
                        .frame(minHeight: 44)

                    // The engine: OMP, Claude Code, Antigravity CLI or Codex CLI (each a CLI on the PC), as on the web's New session.
                    OMPSegmentedControl(EngineChoice.allCases, selection: engineChoice, title: { $0.title })
                        .listRowInsets(EdgeInsets(top: OMPSpace.xs, leading: OMPSpace.md, bottom: OMPSpace.xs, trailing: OMPSpace.md))

                    // `/live` is OMP's.
                    if !isCli {
                        Button { confirmingLiveVoice = true } label: {
                            Label("Start live voice", systemImage: "mic")
                                .font(OMPFont.body)
                                .frame(minHeight: 44)
                        }
                        .tint(palette.accent)
                        .disabled(!canStart)
                        .alert("Start live voice?", isPresented: $confirmingLiveVoice) {
                            Button("Talk on this iPhone") { Task { await launchSession(.liveHere) } }
                            Button("Use the computer’s microphone") { Task { await launchSession(.liveOnComputer) } }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text("Talk through this iPhone’s microphone and speaker, or through the companion computer’s.")
                        }
                    }

                    if isClaude {
                        if store.claudeStatus?.found == false {
                            Label {
                                Text("The Claude Code CLI was not found on the PC. Install it there, then try again.")
                                    .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                Image(systemName: "exclamationmark.triangle.fill")
                            }
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.amber)
                        }

                        Picker("Model", selection: $claudeModel) {
                            ForEach(ClaudeCode.models) { m in
                                Text(m.label).tag(m.id)
                            }
                            if !ClaudeCode.models.contains(where: { $0.id == claudeModel }) {
                                Text(verbatim: ClaudeCode.modelLabel(claudeModel)).tag(claudeModel)
                            }
                        }
                        .font(OMPFont.body)

                        Picker("Effort", selection: $claudeEffort) {
                            if let def = ClaudeCode.effort(store.claudeStatus?.prefs?.effort) {
                                Text("Default (\(def))").tag("")
                            } else {
                                Text("Default").tag("")
                            }
                            ForEach(ClaudeCode.efforts, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                        .font(OMPFont.body)

                        Toggle("Auto-Approve Tool Prompts", isOn: $autoApprove)
                            .font(OMPFont.body)
                            .tint(palette.accent)
                    } else if isAgy {
                        if store.agyStatus?.found == false {
                            Label {
                                Text("Antigravity CLI (`agy`) was not found on the PC. Install it there, then try again.")
                                    .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                Image(systemName: "exclamationmark.triangle.fill")
                            }
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.amber)
                        } else if store.agyStatus?.login?.loggedIn == false {
                            Label {
                                Text("Antigravity CLI is not signed in. Run `agy` once in a terminal to sign in.")
                                    .fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                Image(systemName: "exclamationmark.triangle.fill")
                            }
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.amber)
                        }

                        Picker("Model", selection: $agyModel) {
                            ForEach(agyAvailableModels) { m in
                                Text(m.label).tag(m.id)
                            }
                            if !agyAvailableModels.contains(where: { $0.id == agyModel }) {
                                Text(verbatim: AntigravityCLI.modelLabel(agyModel, models: agyAvailableModels)).tag(agyModel)
                            }
                        }
                        .font(OMPFont.body)

                        Picker("Effort", selection: $agyEffort) {
                            if let def = AntigravityCLI.effort(store.agyStatus?.prefs?.effort) {
                                Text("Default (\(def))").tag("")
                            } else {
                                Text("Default").tag("")
                            }
                            ForEach(AntigravityCLI.efforts, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                        .font(OMPFont.body)

                        Toggle("Auto-Approve Tool Prompts", isOn: $autoApprove)
                            .font(OMPFont.body)
                            .tint(palette.accent)
                    } else if isCodex {
                        // Not found, too old or signed out: what to do on the PC, and Re-check once it is done.
                        if let status = store.codexStatus, !status.usable {
                            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                Label {
                                    Text(verbatim: status.reason?.isEmpty == false ? status.reason! + "." : String(localized: "Codex CLI cannot start a session on the PC right now.", bundle: .main))
                                        .fixedSize(horizontal: false, vertical: true)
                                } icon: {
                                    Image(systemName: "exclamationmark.triangle.fill")
                                }
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.amber)
                                Button("Re-check") { Task { await store.recheckCodexStatus() } }
                                    .font(OMPFont.meta.weight(.semibold))
                                    .buttonStyle(.bordered)
                                    .frame(minHeight: 44)
                            }
                        }

                        Picker("Model", selection: $codexModel) {
                            Text(verbatim: CodexCLI.modelLabel("", models: codexAvailableModels, configured: store.codexStatus?.prefs?.model)).tag("")
                            ForEach(codexAvailableModels) { m in
                                Text(verbatim: m.label).tag(m.id)
                            }
                            if !codexModel.isEmpty, !codexAvailableModels.contains(where: { $0.id == codexModel }) {
                                Text(verbatim: codexModel).tag(codexModel)
                            }
                        }
                        .font(OMPFont.body)

                        Picker("Effort", selection: $codexEffort) {
                            if let def = CodexCLI.effort(store.codexStatus?.prefs?.effort) {
                                Text("Default (\(def))").tag("")
                            } else {
                                Text("Default").tag("")
                            }
                            ForEach(CodexCLI.modelEfforts(codexModel, models: codexAvailableModels), id: \.self) { level in
                                Text(verbatim: level).tag(level)
                            }
                        }
                        .font(OMPFont.body)

                        Toggle("Auto-Approve Tool Prompts", isOn: $autoApprove)
                            .font(OMPFont.body)
                            .tint(palette.accent)
                    } else {
                        Picker("Model", selection: $selectedModel) {
                            Text("OMP Default").tag("")
                            ForEach(store.availableModels) { model in
                                Text("\(model.name) (\(model.provider))").tag(model.selector)
                            }
                        }
                        .font(OMPFont.body)

                        Picker("Reasoning Effort", selection: $selectedThinking) {
                            Text("Auto").tag("")
                            ForEach(availableThinkingLevels, id: \.self) { level in
                                Text(level).tag(level)
                            }
                        }
                        .font(OMPFont.body)

                        Toggle("Auto-Approve Tool Prompts", isOn: $autoApprove)
                            .font(OMPFont.body)
                            .tint(palette.accent)
                        Toggle("Fast Mode", isOn: $fastMode)
                            .font(OMPFont.body)
                            .tint(palette.accent)
                        Toggle("Enable Advisor", isOn: $advisorEnabled)
                            .font(OMPFont.body)
                            .tint(palette.accent)

                        Button {
                            showLaunchOptions = true
                        } label: {
                            HStack(spacing: OMPSpace.sm) {
                                Label("Launch Options", systemImage: "slider.horizontal.3")
                                    .font(OMPFont.body)
                                    .foregroundStyle(palette.foreground)
                                Spacer(minLength: OMPSpace.sm)
                                let count = launchOptions?.activeCount ?? 0
                                Text(count > 0 ? "\(count) active" : "Default")
                                    .font(OMPFont.meta)
                                    .foregroundStyle(count > 0 ? palette.accent : palette.muted)
                                Image(systemName: "chevron.right")
                                    .font(OMPFont.micro.weight(.semibold))
                                    .foregroundStyle(palette.muted)
                                    .accessibilityHidden(true)
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Session & model", bundle: .main))
                }
                .listRowBackground(palette.card)

                Section {
                    ZStack(alignment: .topLeading) {
                        if prompt.isEmpty {
                            (isClaude ? Text("Describe the task, bug, or feature for Claude Code…") : isAgy ? Text("Describe the task, bug, or feature for Antigravity CLI…") : isCodex ? Text("Describe the task, bug, or feature for Codex…") : Text("Describe the task, bug, or feature for OMP…"))
                                .font(OMPFont.body)
                                .foregroundStyle(palette.muted.opacity(0.7))
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .accessibilityHidden(true)
                        }
                        TextEditor(text: $prompt)
                            .font(OMPFont.body)
                            .frame(minHeight: promptMinHeight, maxHeight: 240)
                            .scrollContentBackground(.hidden)
                            .autocorrectionDisabled()
                            .accessibilityLabel("Initial prompt")
                    }

                    if !attachments.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: OMPSpace.sm) {
                                ForEach(attachments) { att in
                                    ZStack(alignment: .topTrailing) {
                                        if let preview = att.previewDataURL {
                                            DataURLImageView(dataURL: preview)
                                                .frame(width: 64, height: 64)
                                                .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                                        } else {
                                            RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous)
                                                .fill(palette.raised)
                                                .frame(width: 64, height: 64)
                                                .overlay(Image(systemName: "photo").foregroundStyle(palette.muted))
                                        }
                                        Button {
                                            attachments.removeAll { $0.id == att.id }
                                        } label: {
                                            Image(systemName: "xmark.circle.fill")
                                                .font(.body)
                                                .foregroundStyle(palette.foreground, palette.raised)
                                                .frame(width: 44, height: 44, alignment: .topTrailing)
                                                .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .offset(x: 6, y: -6)
                                        .accessibilityLabel("Remove attachment")
                                    }
                                    .padding(.top, OMPSpace.sm)
                                    .padding(.trailing, OMPSpace.xs)
                                }
                            }
                        }
                    }
                    if !videoUploader.uploads.isEmpty {
                        VideoUploadStrip(uploads: videoUploader.uploads) { videoUploader.cancel($0) }
                    }

                    // Titles when they fit, icons alone (still labelled for VoiceOver) at narrow widths or large text.
                    ViewThatFits(in: .horizontal) {
                        attachmentBar(iconOnly: false)
                        attachmentBar(iconOnly: true)
                    }
                    .buttonStyle(.borderless)
                } header: {
                    HStack(spacing: OMPSpace.sm) {
                        OMPSectionHeader(String(localized: "Initial prompt", bundle: .main))
                        if estimatedTotalTokens > 0 {
                            Text("~\(CompanionFormatters.formatTokens(estimatedTotalTokens)) tokens")
                                .font(OMPFont.monoMicro)
                                .foregroundStyle(palette.muted)
                                .textCase(nil)
                                .lineLimit(1)
                                .fixedSize()
                        }
                    }
                }
                .listRowBackground(palette.card)
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(palette.background)
            .safeAreaInset(edge: .top, spacing: 0) {
                SyncStatusStrip(store: store)
            }
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                Task { await loadPhotos(items) }
            }
            .navigationTitle("New Session")
            .navigationBarTitleDisplayMode(.inline)
            .alert("Copy This Folder?", isPresented: Binding(get: { pendingBigCopy != nil }, set: { if !$0 { pendingBigCopy = nil } })) {
                Button("Copy and Start") {
                    let mode = pendingBigCopy ?? .prompt
                    pendingBigCopy = nil
                    Task { await launchSession(mode, confirmedBigCopy: true) }
                }
                Button("Cancel", role: .cancel) { pendingBigCopy = nil }
            } message: {
                Text(bigCopyText.map { $0 + " " } ?? "")
                    + Text("node_modules and build output are left out. Cancel to go back, for example to turn isolation off.")
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Menu {
                        Button {
                            start()
                        } label: {
                            Label("Start Session", systemImage: "play.fill")
                        }
                        Button {
                            Task { await launchSession(.draft) }
                        } label: {
                            Label("Create as Draft Session", systemImage: "doc.badge.plus")
                        }
                    } label: {
                        if isStarting {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("Start")
                                .fontWeight(.semibold)
                        }
                    } primaryAction: {
                        start()
                    }
                    .disabled(!canStart)
                }
            }
            .onAppear {
                if let initial = store.quickStartInitialPath, !initial.isEmpty {
                    folderPath = initial
                    store.quickStartInitialPath = nil
                } else if let selectedProj = store.selectedProjectID,
                          let p = store.snapshot.projects.first(where: { $0.id == selectedProj }) {
                    folderPath = p.path
                } else if let first = store.visibleProjects.first {
                    folderPath = first.path
                }
                if lastEngine == "omp" || lastEngine == ClaudeCode.engine || lastEngine == AntigravityCLI.engine || lastEngine == CodexCLI.engine { engine = lastEngine }
            }
            .task {
                async let c: Void = store.refreshClaudeStatus()
                async let a: Void = store.refreshAgyStatus()
                async let x: Void = store.refreshCodexStatus()
                _ = await (c, a, x)
                if let prefs = store.claudeStatus?.prefs {
                    if lastEngine.isEmpty {
                        if prefs.defaultEngine == ClaudeCode.engine { engine = ClaudeCode.engine }
                        else if prefs.defaultEngine == AntigravityCLI.engine { engine = AntigravityCLI.engine }
                        else if prefs.defaultEngine == CodexCLI.engine { engine = CodexCLI.engine }
                    }
                    if let m = prefs.model, !m.isEmpty { claudeModel = m }
                }
                if let aPrefs = store.agyStatus?.prefs {
                    if lastEngine.isEmpty, aPrefs.defaultEngine == AntigravityCLI.engine { engine = AntigravityCLI.engine }
                    if let m = aPrefs.model, !m.isEmpty { agyModel = m }
                }
                if let xPrefs = store.codexStatus?.prefs {
                    if lastEngine.isEmpty, xPrefs.defaultEngine == CodexCLI.engine { engine = CodexCLI.engine }
                    if let m = xPrefs.model, !m.isEmpty, codexModel.isEmpty { codexModel = m }
                }
            }
            .sheet(isPresented: $showWorktreeSetup) {
                WorktreeSetupView(store: store, path: folderPath.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            .sheet(isPresented: $showFolderPicker) {
                HostDirectoryPickerSheet(store: store, initialPath: folderPath) { chosen in
                    folderPath = chosen
                }
            }
            .sheet(isPresented: $showLaunchOptions) {
                LaunchOptionsSheet(
                    title: "Session Launch Options",
                    applyButtonTitle: "Use Options",
                    initial: launchOptions,
                    availableModels: store.availableModels
                ) { next in
                    launchOptions = next
                    return true
                }
            }
            .sheet(isPresented: $showEnhanceSheet) {
                PromptEnhanceSheet(
                    store: store,
                    originalText: prompt,
                    path: folderPath.isEmpty ? nil : folderPath,
                    model: isAgy ? agyModel : isCodex ? (codexModel.isEmpty ? nil : codexModel) : isClaude || selectedModel.isEmpty ? nil : selectedModel,
                    thinking: isAgy ? (agyEffort.isEmpty ? nil : agyEffort) : isCodex ? (codexEffort.isEmpty ? nil : codexEffort) : isClaude || selectedThinking.isEmpty ? nil : selectedThinking,
                    engine: isAgy ? AntigravityCLI.engine : isCodex ? CodexCLI.engine : nil,
                    images: attachments
                ) { enhanced in
                    prompt = enhanced
                }
            }
            #if canImport(UIKit)
            .sheet(isPresented: $showCamera) {
                CameraImagePicker { image in
                    let existingBytes = attachments.reduce(0) { $0 + $1.base64Data.utf8.count }
                    do {
                        let processed = try ImageAttachmentProcessor.processUIImage(image, suggestedName: "camera.jpg", existingBase64Bytes: existingBytes)
                        attachments.append(processed)
                    } catch {
                        errorMessage = error.localizedDescription
                    }
                }
            }
            #endif
            .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.image], allowsMultipleSelection: true) { result in
                guard case .success(let urls) = result else { return }
                Task { await importImageFiles(urls) }
            }
        }
    }

    private func loadPhotos(_ items: [PhotosPickerItem]) async {
        defer { photoItems = [] }
        for item in items {
            if VideoUploader.isVideo(item) {
                await startVideoUpload(item)
                continue
            }
            if let data = try? await item.loadTransferable(type: Data.self) {
                let existingBytes = attachments.reduce(0) { $0 + $1.base64Data.utf8.count }
                do {
                    let processed = try ImageAttachmentProcessor.processRawImageData(
                        data,
                        suggestedName: "photo.jpg",
                        existingBase64Bytes: existingBytes
                    )
                    attachments.append(processed)
                } catch {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }

    /// Uploads a picked video to the host; once stored, its line ("Attached video: … — path") goes at the prompt's end.
    @MainActor
    private func startVideoUpload(_ item: PhotosPickerItem) {
        guard let client = store.activeClient else { return }
        videoUploader.start(item, client: client, onRef: { ref in
            prompt = appendingVideoRef(ref, to: prompt)
        }, onError: { message in
            errorMessage = message
        })
    }

    private func importImageFiles(_ urls: [URL]) async {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            let existingBytes = attachments.reduce(0) { $0 + $1.base64Data.utf8.count }
            do {
                let processed = try ImageAttachmentProcessor.processRawImageData(
                    data,
                    suggestedName: url.lastPathComponent,
                    existingBase64Bytes: existingBytes
                )
                attachments.append(processed)
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    #if canImport(UIKit)
    private func pasteClipboardImage() {
        guard let image = UIPasteboard.general.image else {
            store.showToast(String(localized: "No image on clipboard.", bundle: .main), isError: true)
            return
        }
        let existingBytes = attachments.reduce(0) { $0 + $1.base64Data.utf8.count }
        do {
            let processed = try ImageAttachmentProcessor.processUIImage(image, suggestedName: "clipboard.jpg", existingBase64Bytes: existingBytes)
            attachments.append(processed)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
    #endif

    private var canStart: Bool {
        !folderPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isStarting && videoUploader.uploads.isEmpty && store.canPerformMutatingActions
    }

    private var isLivePrompt: Bool {
        ["/live", "/live start"].contains(prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
    }

    /// The Start button. A typed /live means this phone, as in a session's composer.
    private func start() {
        let mode: StartMode = !isCli && attachments.isEmpty && isLivePrompt ? .liveHere : .prompt
        Task { await launchSession(mode) }
    }

    private func launchSession(_ mode: StartMode, confirmedBigCopy: Bool = false) async {
        guard !isStarting, let client = store.activeClient else { return }
        // In the sheet itself: a toast would show behind it.
        if mode.isLive, let problem = store.secondCallProblem(in: nil) {
            errorMessage = problem
            return
        }
        let cleanPath = folderPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanPath.isEmpty else { return }
        if isolate, copyMode, !confirmedBigCopy {
            if copySize == nil { copySize = try? await client.copyEstimate(path: cleanPath) }
            if copySize?.big == true { pendingBigCopy = mode; return }
        }
        isStarting = true
        errorMessage = nil
        defer { isStarting = false }

        do {
            let previews = mode.isLive ? [] : attachments.compactMap(\.previewDataURL)
            let created = try await client.quickStart(
                path: cleanPath,
                title: title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : title,
                prompt: mode.isLive ? "" : prompt.trimmingCharacters(in: .whitespacesAndNewlines),
                images: mode.isLive ? [] : attachments.map(\.wireImagePart),
                preview: previews.isEmpty ? nil : previews,
                isolate: isolate,
                model: isClaude ? claudeModel : isAgy ? agyModel : isCodex ? (codexModel.isEmpty ? nil : codexModel) : (selectedModel.isEmpty ? nil : selectedModel),
                thinking: isClaude ? (claudeEffort.isEmpty ? nil : claudeEffort) : isAgy ? (agyEffort.isEmpty ? nil : agyEffort) : isCodex ? (codexEffort.isEmpty ? nil : codexEffort) : (selectedThinking.isEmpty ? nil : selectedThinking),
                autoApprove: autoApprove ? true : nil,
                fast: !isCli && fastMode ? true : nil,
                advisor: !isCli && advisorEnabled ? true : nil,
                draft: mode == .draft,
                launch: isCli ? nil : launchOptions?.toDictionary(),
                engine: isClaude ? ClaudeCode.engine : isAgy ? AntigravityCLI.engine : isCodex ? CodexCLI.engine : nil
            )
            lastEngine = engine
            store.integrateSession(created, from: client)
            if mode.isLive { await keepUnsentPrompt(in: created, client: client) }
            store.notificationManager.triggerHaptic(.success)
            // Closed while it started: the session opens, but no microphone.
            let stillOpen = store.isQuickStartPresented
            dismiss()
            // The host was switched while it started: the session is not in this host's list.
            guard store.activeHostID == client.host.id else { return }
            // Puts the session in the list if another session's update made the store refuse the reply above.
            await store.openSession(created)
            if mode.isLive, stillOpen { await startLive(in: created, here: mode == .liveHere, client: client) }
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    /// Text and images typed before a live start wait in the new session's composer, which reads them from the companion.
    private func keepUnsentPrompt(in created: SessionSummary, client: CompanionClient) async {
        let text = isLivePrompt ? "" : prompt
        guard !text.isEmpty || !attachments.isEmpty else { return }
        // Picked photos share one name; a draft's attachments are told apart by theirs.
        var taken = Set<String>()
        var images: [[String: Any]] = []
        for var item in attachments {
            item.name = PdfAttachmentProcessor.uniqueName(item.name, taken: taken)
            taken.insert(item.name)
            images.append(item.wireDraftImageEntry())
        }
        do {
            _ = try await client.saveDraft(key: created.draftKey, text: text, images: images)
        } catch {
            store.setLocalDraft(text, sessionID: created.id)
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    /// Starts the call in the session just opened; left meanwhile, no microphone opens.
    private func startLive(in created: SessionSummary, here: Bool, client: CompanionClient) async {
        guard store.selectedSessionID == created.id, !store.refusesSecondCall(in: created.id) else { return }
        do {
            if created.copying == true {
                store.showToast(String(localized: "Start Live once the folder copy is ready.", bundle: .main))
                return
            }
            if here {
                try await store.liveAudio.start(sessionID: created.id, client: client)
            } else {
                store.integrateSession(try await client.sendSessionPrompt(sessionId: created.id, type: "prompt", message: "/live start", control: true), from: client)
            }
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
        store.startPolling()
    }
}

/// Title and icon, or the icon alone (the title stays the VoiceOver label) when the bar is too narrow.
private struct AttachmentLabelStyle: LabelStyle {
    let iconOnly: Bool

    @ViewBuilder
    func makeBody(configuration: Configuration) -> some View {
        if iconOnly {
            Label(configuration)
                .labelStyle(.iconOnly)
        } else {
            Label(configuration)
                .labelStyle(.titleAndIcon)
        }
    }
}
