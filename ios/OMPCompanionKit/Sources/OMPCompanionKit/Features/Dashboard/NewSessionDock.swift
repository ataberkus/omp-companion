import SwiftUI

/// The inbox's docked field: say what a new session should do and start it from the list. Its controls appear once it is
/// in use; everything else a session can start with is in New Session, which takes the typed text along.
struct NewSessionDock: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore
    /// The workspace the list is focused on, if any.
    let focusedPath: String?

    @AppStorage("omp.newSessionEngine") private var lastEngine: String = ""
    @FocusState private var isFocused: Bool
    @State private var pickedPath: String?
    @State private var isStarting = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextField("Start a new session: what should it do?", text: $store.newSessionDraft, axis: .vertical)
                .font(OMPFont.body)
                .foregroundStyle(palette.foreground)
                .lineLimit(1...6)
                .focused($isFocused)
                .disabled(isStarting)
                .padding(.horizontal, OMPSpace.md)
                .padding(.vertical, OMPSpace.sm)
                .frame(minHeight: 44)
                // Behind the text, so taps on the padding focus it and taps on the text still place the cursor.
                .background {
                    Color.clear.contentShape(Rectangle()).onTapGesture { isFocused = true }
                }
            if showsControls { controls }
        }
        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                .stroke(isFocused ? palette.accentLine : palette.borderStrong, lineWidth: 1)
        )
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.sm)
        .background(palette.background)
        .overlay(alignment: .top) {
            Rectangle().fill(palette.border).frame(height: 1)
        }
        .animation(OMPMotion.standard(reduceMotion), value: showsControls)
        // Settings' engine and model, read when the field opens, so Start does not wait for them.
        .task(id: isFocused) {
            if isFocused { await store.refreshEngineStatuses() }
        }
    }

    // MARK: - Controls

    private var showsControls: Bool { isFocused || !store.newSessionDraft.isEmpty }

    private var controls: some View {
        HStack(spacing: OMPSpace.xs) {
            workspaceMenu
            OMPIconButton("slider.horizontal.3", label: String(localized: "More options", bundle: .main), tint: palette.muted) {
                openNewSession()
            }
            .disabled(isStarting)
            Spacer(minLength: OMPSpace.xs)
            startButton
        }
        .padding(.horizontal, OMPSpace.xs)
        .padding(.bottom, OMPSpace.xs)
    }

    private var workspaceMenu: some View {
        Menu {
            ForEach(store.orderedProjects()) { project in
                Button {
                    pickedPath = project.path
                } label: {
                    if project.path == path {
                        Label(project.name, systemImage: "checkmark")
                    } else {
                        Text(project.name)
                    }
                }
            }
            Divider()
            Button {
                openNewSession()
            } label: {
                Label("Other folder…", systemImage: "folder.badge.plus")
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "folder")
                Text(workspaceName)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Image(systemName: "chevron.down")
                    .font(OMPFont.micro.weight(.semibold))
            }
            .font(OMPFont.meta.weight(.medium))
            .foregroundStyle(palette.muted)
            .padding(.horizontal, OMPSpace.sm)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .disabled(isStarting)
        .accessibilityLabel("Workspace")
        .accessibilityValue(Text(workspaceName))
    }

    private var startButton: some View {
        Button {
            Task { await start() }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                if isStarting {
                    ProgressView().controlSize(.small)
                }
                Text("Start")
            }
            .font(OMPFont.body.weight(.semibold))
            .foregroundStyle(canStart ? palette.accentForeground : palette.muted)
            .padding(.horizontal, OMPSpace.lg)
            .frame(minHeight: 44)
            .background(canStart ? palette.accent : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canStart)
        .accessibilityLabel("Start Session")
        .accessibilityHint(store.canPerformMutatingActions ? "" : String(localized: "Available once the PC is connected", bundle: .main))
    }

    // MARK: - Start

    /// The workspace picked here, else the one in focus, else New Session's own default.
    private var path: String? {
        if let pickedPath, store.visibleProjects.contains(where: { $0.path == pickedPath }) { return pickedPath }
        return focusedPath ?? store.defaultWorkspacePath
    }

    private var workspaceName: String {
        guard let path else { return String(localized: "Choose a workspace", bundle: .main) }
        return store.visibleProjects.first(where: { $0.path == path })?.name ?? SidebarLayoutHelper.baseName(path)
    }

    private var canStart: Bool {
        path != nil && !isStarting && store.canPerformMutatingActions
            && !store.newSessionDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func openNewSession() {
        store.presentQuickStart(projectPath: path, prompt: store.newSessionDraft)
    }

    /// Starts with what New Session would use untouched. The text stays until the session exists.
    private func start() async {
        guard canStart, let path, let client = store.activeClient else { return }
        isStarting = true
        defer { isStarting = false }
        if store.claudeStatus == nil || store.agyStatus == nil || store.codexStatus == nil {
            await store.refreshEngineStatuses()
        }
        let defaults = store.newSessionDefaults(lastEngine: lastEngine)
        let mode = NewSessionMode.forTyped(store.newSessionDraft, engine: defaults.engine)
        if mode.isLive, store.refusesSecondCall(in: nil) { return }
        let request = NewSessionRequest(path: path, prompt: store.newSessionDraft, mode: mode, engine: defaults.engine, model: defaults.model)
        do {
            let created = try await store.createSession(request, client: client)
            store.newSessionDraft = ""
            isFocused = false
            await store.openNewSession(created, mode: mode, client: client)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }
}
