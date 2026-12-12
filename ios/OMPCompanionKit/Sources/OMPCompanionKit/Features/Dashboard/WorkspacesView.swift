import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct WorkspacesView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.ompPresentation) private var presentation
    @Environment(\.editMode) private var editMode
    @Bindable var store: AppStore

    @State private var showAddFolderPicker = false
    @State private var showHiddenProjects = false
    @State private var editingProject: WorkspaceProject?
    @State private var browsingProject: WorkspaceProject?
    @State private var draggingProjectNormKey: String?
    @State private var dropTargetProjectNormKey: String?

    public init(store: AppStore) {
        self.store = store
    }

    /// Workspaces lists every engine's folders, so it shows and edits the All engines order; the OMP, Claude Code,
    /// Antigravity CLI and Codex CLI sidebar filters keep their own.
    private static let orderEngine = "all"

    private var displayedProjects: [WorkspaceProject] {
        store.orderedProjects(includeHidden: showHiddenProjects, engine: Self.orderEngine)
    }

    private var displayedProjectPaths: [String] {
        displayedProjects.map(\.path)
    }

    /// Hold-and-drag reordering outside Edit mode, on iPhone as on iPad (it used to be iPad only, so a held row did nothing).
    private var allowsDirectDrag: Bool {
        editMode?.wrappedValue.isEditing != true
            && store.canPerformMutatingActions
            && displayedProjects.count > 1
    }

    /// Leaves a sheet presentation; embedded (a phone tab or the iPad content column) there is nothing to close.
    private func closeIfSheet() {
        if presentation == .sheet { dismiss() }
    }

    public var body: some View {
        NavigationStack {
            let projects = displayedProjects
            let sessionCounts = store.visibleSessions.reduce(into: [String: Int]()) { counts, session in
                if let projectId = session.projectId { counts[projectId, default: 0] += 1 }
            }

            List {
                if projects.isEmpty {
                    if store.isInitialLoading {
                        SkeletonListPlaceholder(count: 4)
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: OMPSpace.sm, leading: OMPSpace.md, bottom: OMPSpace.sm, trailing: OMPSpace.md))
                    } else if store.isOfflineReadOnly {
                        emptyRow(
                            OMPEmptyStateView(
                                systemImage: "wifi.slash",
                                title: String(localized: "Offline", bundle: .main),
                                message: String(localized: "Workspaces load once the host is reachable again.", bundle: .main)
                            )
                        )
                    } else {
                        emptyRow(
                            OMPEmptyStateView(
                                systemImage: "folder.badge.plus",
                                title: String(localized: "No workspaces yet", bundle: .main),
                                message: String(localized: "Add any folder on your companion computer to track git branches, browse files, and launch sessions.", bundle: .main),
                                actionTitle: String(localized: "Add Workspace Folder", bundle: .main)
                            ) {
                                showAddFolderPicker = true
                            }
                        )
                        if !store.hiddenProjects.isEmpty {
                            Button {
                                showHiddenProjects = true
                            } label: {
                                Text("Show hidden workspaces (\(store.hiddenProjects.count))")
                                    .font(OMPFont.body.weight(.medium))
                                    .foregroundStyle(palette.accent)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .listRowBackground(Color.clear)
                            .listRowSeparator(.hidden)
                        }
                    }
                } else {
                    Section {
                        ForEach(projects) { project in
                            projectRow(project, sessionCount: sessionCounts[project.id] ?? 0)
                        }
                        .onMove(perform: moveProjects)
                        .moveDisabled(!store.canPerformMutatingActions || projects.count < 2)
                    } header: {
                        HStack(spacing: OMPSpace.sm) {
                            OMPSectionHeader(String(localized: "Workspaces", bundle: .main), count: projects.count)
                            if !store.hiddenProjects.isEmpty {
                                Button(showHiddenProjects ? String(localized: "Hide hidden", bundle: .main) : String(localized: "Show hidden (\(store.hiddenProjects.count))", bundle: .main)) {
                                    showHiddenProjects.toggle()
                                }
                                .font(OMPFont.meta.weight(.semibold))
                                .buttonStyle(.borderless)
                                .tint(palette.accent)
                                .textCase(nil)
                                .frame(minHeight: 44)
                                .fixedSize()
                            }
                        }
                    } footer: {
                        Text("Hold and drag a workspace to reorder, or tap Edit. Tap a workspace to browse files or start a new session.")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .textCase(nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, OMPSpace.sm)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .safeAreaInset(edge: .top, spacing: 0) {
                SyncStatusStrip(store: store)
            }
            .refreshable {
                await store.forceSync()
            }
            .navigationTitle("Workspaces")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if presentation == .sheet {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close") { dismiss() }
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    EditButton()
                        .disabled(!store.canPerformMutatingActions || projects.count < 2)
                    Button {
                        showAddFolderPicker = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .frame(minWidth: 44, minHeight: 44)
                    .disabled(!store.canPerformMutatingActions)
                    .accessibilityLabel("Add workspace folder")
                }
            }
            .sheet(isPresented: $showAddFolderPicker) {
                HostDirectoryPickerSheet(store: store) { path in
                    Task { await addWorkspace(path: path) }
                }
            }
            .sheet(item: $editingProject) { project in
                ProjectEditSheet(store: store, project: project)
            }
            .sheet(item: $browsingProject) { project in
                WorkspaceFileBrowserSheet(store: store, project: project) {
                    closeIfSheet()
                }
            }
            .task(id: "\(draggingProjectNormKey ?? "")|\(dropTargetProjectNormKey ?? "")") {
                guard draggingProjectNormKey != nil, dropTargetProjectNormKey == nil else { return }
                try? await Task.sleep(nanoseconds: 8_000_000_000)
                guard !Task.isCancelled else { return }
                draggingProjectNormKey = nil
                dropTargetProjectNormKey = nil
            }
            .onChange(of: allowsDirectDrag) { _, allowed in
                if !allowed {
                    draggingProjectNormKey = nil
                    dropTargetProjectNormKey = nil
                }
            }
        }
    }

    private func emptyRow<Content: View>(_ content: Content) -> some View {
        content
            .frame(maxWidth: .infinity)
            .padding(.top, OMPSpace.xl)
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }

    /// The row's actions, shared by its ⋯ menu and its long-press menu.
    @ViewBuilder
    private func projectActions(_ project: WorkspaceProject) -> some View {
        Button {
            browsingProject = project
        } label: {
            Label("Browse Files", systemImage: "doc.text.magnifyingglass")
        }
        Button {
            closeIfSheet()
            store.presentQuickStart(projectPath: project.path)
        } label: {
            Label("New Session Here", systemImage: "plus.bubble")
        }
        Button {
            Task { await store.openInEditor(path: project.path) }
        } label: {
            Label("Open in Host Editor", systemImage: "macwindow")
        }
        Button {
            Task { await store.openTerminalOnHost(path: project.path) }
        } label: {
            Label("Open Host Terminal", systemImage: "terminal")
        }
        Button {
            #if canImport(UIKit)
            UIPasteboard.general.string = project.path
            store.showToast(String(localized: "Copied path", bundle: .main))
            #endif
        } label: {
            Label("Copy Path", systemImage: "doc.on.doc")
        }
        Divider()
        Button {
            editingProject = project
        } label: {
            Label("Rename & Color", systemImage: "pencil")
        }
        Button {
            Task { await refreshBranch(project) }
        } label: {
            Label("Refresh Git Branch", systemImage: "arrow.clockwise")
        }
        Button {
            Task { await store.updateProject(project, hidden: !(project.hidden == true)) }
        } label: {
            Label(project.hidden == true ? "Show Workspace" : "Hide Workspace", systemImage: project.hidden == true ? "eye" : "eye.slash")
        }
    }

    /// The long-press preview: the full name, path and branch a compact row truncates.
    private func projectPreview(_ project: WorkspaceProject, sessionCount: Int) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                Circle()
                    .fill(Color.fromCSS(project.color))
                    .frame(width: 10, height: 10)
                Text(project.name)
                    .font(OMPFont.title)
                    .foregroundStyle(palette.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(project.path)
                .font(OMPFont.mono)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: OMPSpace.sm) {
                if let branch = project.branch, !branch.isEmpty, branch != "workspace" {
                    OMPTag(branch, systemImage: "arrow.triangle.branch", tint: palette.accent, monospaced: true)
                }
                Text(sessionCount == 1 ? "1 session" : "\(sessionCount) sessions")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
            }
        }
        .padding(OMPSpace.lg)
        .frame(width: 320, alignment: .leading)
        .background(palette.surface)
    }

    @ViewBuilder
    private func projectRow(_ project: WorkspaceProject, sessionCount count: Int) -> some View {
        let normPath = SidebarLayoutHelper.normalizePathKey(project.path)
        let isDropTarget = dropTargetProjectNormKey == normPath && draggingProjectNormKey != normPath
        let idx = displayedProjects.firstIndex(where: { $0.id == project.id })

        let rowContent = HStack(alignment: .center, spacing: OMPSpace.md) {
            Circle()
                .fill(Color.fromCSS(project.color))
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                HStack(spacing: OMPSpace.xs) {
                    Text(project.name)
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if project.hidden == true {
                        OMPTag(String(localized: "Hidden", bundle: .main), systemImage: "eye.slash")
                    }
                }
                Text(project.path)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
                HStack(spacing: OMPSpace.sm) {
                    if let branch = project.branch, !branch.isEmpty, branch != "workspace" {
                        Label {
                            Text(branch)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        } icon: {
                            Image(systemName: "arrow.triangle.branch")
                                .imageScale(.small)
                        }
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(palette.accent)
                        .layoutPriority(-1)
                    }
                    Text(count == 1 ? "1 session" : "\(count) sessions")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .fixedSize()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("Browse files")

            Menu {
                projectActions(project)
            } label: {
                Image(systemName: "ellipsis")
                    .font(.body.weight(.medium))
                    .foregroundStyle(palette.muted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Workspace actions")
        }
        .padding(.vertical, density.rowVerticalPadding)
        .contentShape(Rectangle())
        .onTapGesture {
            guard editMode?.wrappedValue.isEditing != true else { return }
            browsingProject = project
        }
        .contextMenu {
            projectActions(project)
        } preview: {
            projectPreview(project, sessionCount: count)
        }
        .overlay(alignment: .top) {
            if isDropTarget {
                Rectangle()
                    .fill(palette.accent)
                    .frame(height: 2)
                    .accessibilityHidden(true)
            }
        }
        .ompListRow(palette, density: density, selected: isDropTarget)
        .accessibilityAction(named: "Move up") {
            guard store.canPerformMutatingActions, let idx, idx > 0 else { return }
            Task {
                await store.moveGroup(key: project.path, beforeKey: displayedProjects[idx - 1].path, visibleKeys: displayedProjectPaths, engine: Self.orderEngine)
            }
        }
        .accessibilityAction(named: "Move down") {
            guard store.canPerformMutatingActions, let idx, idx < displayedProjects.count - 1 else { return }
            let nextAfter: String? = (idx + 2 < displayedProjects.count) ? displayedProjects[idx + 2].path : nil
            Task {
                await store.moveGroup(key: project.path, beforeKey: nextAfter, visibleKeys: displayedProjectPaths, engine: Self.orderEngine)
            }
        }
        .accessibilityAction(named: "Move to top") {
            guard store.canPerformMutatingActions else { return }
            Task {
                await store.moveGroup(key: project.path, beforeKey: displayedProjects.first?.path, visibleKeys: displayedProjectPaths, engine: Self.orderEngine)
            }
        }
        .accessibilityAction(named: "Move to bottom") {
            guard store.canPerformMutatingActions else { return }
            Task {
                await store.moveGroup(key: project.path, beforeKey: nil, visibleKeys: displayedProjectPaths, engine: Self.orderEngine)
            }
        }

        if allowsDirectDrag {
            rowContent
                .draggable(project.path) {
                    HStack(spacing: OMPSpace.sm) {
                        Circle()
                            .fill(Color.fromCSS(project.color))
                            .frame(width: 10, height: 10)
                        Text(project.name)
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.sm)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.borderStrong, lineWidth: 1))
                    .onAppear {
                        draggingProjectNormKey = normPath
                        store.notificationManager.triggerHaptic(.lightTap)
                    }
                }
                .dropDestination(for: String.self) { items, _ in
                    let draggedPath = items.first ?? draggingProjectNormKey
                    draggingProjectNormKey = nil
                    dropTargetProjectNormKey = nil
                    guard let draggedPath,
                          SidebarLayoutHelper.normalizePathKey(draggedPath) != normPath else {
                        return false
                    }
                    store.notificationManager.triggerHaptic(.lightTap)
                    Task {
                        await store.moveGroup(key: draggedPath, beforeKey: project.path, visibleKeys: displayedProjectPaths, engine: Self.orderEngine)
                    }
                    return true
                } isTargeted: { targeted in
                    if targeted {
                        dropTargetProjectNormKey = normPath
                    } else if dropTargetProjectNormKey == normPath {
                        dropTargetProjectNormKey = nil
                    }
                }
        } else {
            rowContent
        }
    }

    private func addWorkspace(path: String) async {
        guard let client = store.activeClient else { return }
        do {
            let proj = try await client.addProject(path: path)
            store.showToast(String(localized: "Added workspace \(proj.name)", bundle: .main))
            await store.forceSync()
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func refreshBranch(_ project: WorkspaceProject) async {
        guard let client = store.activeClient else { return }
        do {
            _ = try await client.updateProject(id: project.id, refreshBranch: true)
            await store.forceSync()
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func moveProjects(from offsets: IndexSet, to destination: Int) {
        var reordered = displayedProjects.map(\.path)
        reordered.move(fromOffsets: offsets, toOffset: destination)
        let displayedNorms = Set(reordered.map(SidebarLayoutHelper.normalizePathKey))
        let existingExtras = store.effectiveGroupOrder(engine: Self.orderEngine).filter {
            !displayedNorms.contains(SidebarLayoutHelper.normalizePathKey($0))
        }
        let merged = reordered + existingExtras
        store.notificationManager.triggerHaptic(.lightTap)
        Task { await store.updateProjectsOrder(merged, engine: Self.orderEngine) }
    }
}

private struct ProjectEditSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let project: WorkspaceProject

    @State private var name: String
    @State private var color: String
    @State private var isHidden: Bool
    @State private var isSaving = false

    private let colorPresets: [String] = [
        "#6366f1", "#ec4899", "#10b981", "#f59e0b", "#06b6d4", "#a855f7", "#ef4444", "#84cc16"
    ]
    private let colorPresetNames: [String: String] = [
        "#6366f1": "Indigo", "#ec4899": "Pink", "#10b981": "Green", "#f59e0b": "Amber",
        "#06b6d4": "Cyan", "#a855f7": "Purple", "#ef4444": "Red", "#84cc16": "Lime"
    ]

    init(store: AppStore, project: WorkspaceProject) {
        self.store = store
        self.project = project
        self._name = State(initialValue: project.name)
        self._color = State(initialValue: project.color ?? "#6366f1")
        self._isHidden = State(initialValue: project.hidden == true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .font(OMPFont.body)
                        .padding(.vertical, density.formRowVerticalPadding)
                    Text(project.path)
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .ompFullValue(project.path, title: String(localized: "Folder", bundle: .main))
                } header: {
                    OMPSectionHeader(String(localized: "Workspace name", bundle: .main))
                }
                .listRowBackground(palette.card)

                Section {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: OMPSpace.sm)], spacing: OMPSpace.sm) {
                        ForEach(colorPresets, id: \.self) { preset in
                            let isSelected = color.lowercased() == preset.lowercased()
                            Button {
                                color = preset
                            } label: {
                                Circle()
                                    .fill(Color.fromCSS(preset))
                                    .frame(width: 28, height: 28)
                                    .overlay {
                                        if isSelected {
                                            Image(systemName: "checkmark")
                                                .font(.caption.bold())
                                                .foregroundStyle(.white)
                                        }
                                    }
                                    .overlay(
                                        Circle()
                                            .stroke(isSelected ? palette.foreground : Color.clear, lineWidth: 2)
                                            .padding(-4)
                                    )
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(colorPresetNames[preset] ?? preset)
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, OMPSpace.xs)

                    TextField("CSS color (#hex or oklch)", text: $color)
                        .font(OMPFont.mono)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(.vertical, density.formRowVerticalPadding)
                } header: {
                    OMPSectionHeader(String(localized: "Color", bundle: .main))
                }
                .listRowBackground(palette.card)

                Section {
                    Toggle("Hide Workspace from Sidebar", isOn: $isHidden)
                        .font(OMPFont.body)
                        .tint(palette.accent)
                        .padding(.vertical, density.formRowVerticalPadding)
                }
                .listRowBackground(palette.card)
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(palette.background)
            .navigationTitle("Edit Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") {
                        Task {
                            isSaving = true
                            await store.updateProject(project, name: name, color: color, hidden: isHidden)
                            isSaving = false
                            dismiss()
                        }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSaving)
                }
            }
        }
    }
}

private struct WorkspaceFileBrowserSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let project: WorkspaceProject
    let onStartSession: () -> Void

    @State private var currentPath: String
    @State private var listing: BrowseListing?
    @State private var searchQuery: String = ""
    @State private var searchMatches: [FileMatch] = []
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var showNewFolder = false
    @State private var newFolderName = ""
    @State private var isCreatingFolder = false

    init(store: AppStore, project: WorkspaceProject, onStartSession: @escaping () -> Void) {
        self.store = store
        self.project = project
        self.onStartSession = onStartSession
        self._currentPath = State(initialValue: project.path)
    }

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Label {
                        Text(errorMessage)
                            .fixedSize(horizontal: false, vertical: true)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                    }
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
                    .listRowBackground(palette.redSoft)
                    .listRowInsets(density.listRowInsets)
                }

                if !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Section {
                        if searchMatches.isEmpty && !isLoading {
                            Text("No files match \"\(searchQuery)\"")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                                .listRowBackground(Color.clear)
                                .listRowInsets(density.listRowInsets)
                        } else {
                            ForEach(searchMatches) { file in
                                fileActionRow(name: file.rel, fullPath: file.path)
                            }
                        }
                    } header: {
                        OMPSectionHeader(String(localized: "Matching files", bundle: .main), count: searchMatches.count)
                    }
                } else if let listing {
                    Section {
                        VStack(alignment: .leading, spacing: OMPSpace.xs) {
                            Text(listing.path)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .ompFullValue(listing.path, title: String(localized: "Folder", bundle: .main))
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: OMPSpace.lg) {
                                    folderActions(listing)
                                }
                                VStack(alignment: .leading, spacing: 0) {
                                    folderActions(listing)
                                }
                            }
                            .font(OMPFont.meta.weight(.semibold))
                            .buttonStyle(.borderless)
                            .tint(palette.accent)
                        }
                        .padding(.vertical, density.rowVerticalPadding)
                        .ompListRow(palette, density: density)

                        Button {
                            newFolderName = ""
                            showNewFolder = true
                        } label: {
                            Label(isCreatingFolder ? "Creating…" : "New Folder", systemImage: "folder.badge.plus")
                                .font(OMPFont.body)
                                .foregroundStyle(palette.accent)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(isCreatingFolder || !store.canPerformMutatingActions)
                        .ompListRow(palette, density: density)

                        if let parent = listing.parent, listing.path != project.path {
                            Button {
                                Task { await loadDir(parent) }
                            } label: {
                                Label("Up to Parent Folder", systemImage: "arrow.up.left.square")
                                    .font(OMPFont.body)
                                    .foregroundStyle(palette.accent)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .ompListRow(palette, density: density)
                        }
                    } header: {
                        OMPSectionHeader(String(localized: "Current folder", bundle: .main))
                    }

                    if !listing.dirs.isEmpty {
                        Section {
                            ForEach(listing.dirs) { dir in
                                Button {
                                    Task { await loadDir(dir.path) }
                                } label: {
                                    HStack(spacing: OMPSpace.sm) {
                                        Image(systemName: "folder.fill")
                                            .foregroundStyle(palette.muted)
                                            .accessibilityHidden(true)
                                        Text(dir.name)
                                            .font(OMPFont.body)
                                            .foregroundStyle(palette.foreground)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        Spacer(minLength: 0)
                                        Image(systemName: "chevron.right")
                                            .font(OMPFont.micro)
                                            .foregroundStyle(palette.muted)
                                            .accessibilityHidden(true)
                                    }
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .ompListRow(palette, density: density)
                            }
                        } header: {
                            OMPSectionHeader(String(localized: "Folders", bundle: .main), count: listing.dirs.count)
                        }
                    }

                    if let files = listing.files, !files.isEmpty {
                        Section {
                            ForEach(files) { file in
                                fileActionRow(name: file.name, fullPath: file.path)
                            }
                        } header: {
                            OMPSectionHeader(String(localized: "Files", bundle: .main), count: files.count)
                        }
                    }

                    if listing.dirs.isEmpty && (listing.files ?? []).isEmpty {
                        OMPEmptyStateView(
                            systemImage: "folder",
                            title: String(localized: "Empty folder", bundle: .main),
                            message: String(localized: "This folder has no files or subfolders.", bundle: .main)
                        )
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                    }
                } else if isLoading {
                    SkeletonListPlaceholder(count: 5)
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .refreshable {
                await loadDir(currentPath)
            }
            .searchable(text: $searchQuery, prompt: "Search files inside \(project.name)…")
            .onChange(of: searchQuery) { _, next in
                Task { await runSearch(next) }
            }
            .navigationTitle(project.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                await loadDir(currentPath)
            }
            .alert("New Folder", isPresented: $showNewFolder) {
                TextField("Folder name", text: $newFolderName)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Create") {
                    let name = newFolderName.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !name.isEmpty, let parent = listing?.path else { return }
                    Task { await createFolder(named: name, in: parent) }
                }
                .disabled(newFolderName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("The folder is created inside \(listing?.path ?? currentPath).")
            }
        }
    }

    @ViewBuilder
    private func folderActions(_ listing: BrowseListing) -> some View {
        Button("Open in Editor") {
            Task { await store.openInEditor(path: listing.path) }
        }
        .frame(minHeight: 44)
        Button("Open Terminal") {
            Task { await store.openTerminalOnHost(path: listing.path) }
        }
        .frame(minHeight: 44)
        Button("New Session") {
            dismiss()
            onStartSession()
            store.presentQuickStart(projectPath: listing.path)
        }
        .frame(minHeight: 44)
    }

    @ViewBuilder
    private func fileActionRow(name: String, fullPath: String) -> some View {
        HStack(spacing: OMPSpace.sm) {
            Image(systemName: "doc.text")
                .foregroundStyle(palette.muted)
                .accessibilityHidden(true)
            Text(name)
                .font(OMPFont.mono)
                .foregroundStyle(palette.foreground)
                .lineLimit(2)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity, alignment: .leading)
            Menu {
                Button {
                    Task { await store.openInEditor(path: fullPath, cwd: project.path) }
                } label: {
                    Label("Open in Host Editor", systemImage: "macwindow")
                }
                Button {
                    #if canImport(UIKit)
                    UIPasteboard.general.string = fullPath
                    store.showToast(String(localized: "Copied path", bundle: .main))
                    #endif
                } label: {
                    Label("Copy Path", systemImage: "doc.on.doc")
                }
            } label: {
                Image(systemName: "ellipsis")
                    .foregroundStyle(palette.muted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("File actions")
        }
        .ompListRow(palette, density: density)
    }

    private func loadDir(_ path: String) async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let res = try await client.browse(path: path, includeFiles: true)
            listing = res
            currentPath = res.path
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func createFolder(named name: String, in parent: String) async {
        guard let client = store.activeClient else { return }
        isCreatingFolder = true
        defer { isCreatingFolder = false }
        do {
            let res = try await client.makeDirectory(parent: parent, name: name)
            newFolderName = ""
            store.showToast(String(localized: "Created folder \(name)", bundle: .main))
            await loadDir(res.path)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func runSearch(_ q: String) async {
        let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let client = store.activeClient else {
            searchMatches = []
            return
        }
        try? await Task.sleep(nanoseconds: 220_000_000)
        guard !Task.isCancelled else { return }
        do {
            let res = try await client.searchFiles(path: project.path, query: trimmed, limit: 150)
            searchMatches = res.files
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
