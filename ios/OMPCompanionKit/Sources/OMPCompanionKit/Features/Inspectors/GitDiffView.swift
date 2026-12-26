import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct GitDiffView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore
    public let session: SessionSummary

    private enum DiffSectionTab: String, CaseIterable, Identifiable {
        case workingTree
        case turns
        case commits
        case worktree

        var id: String { rawValue }
    }

    private enum DiffBaseOption: String, CaseIterable, Identifiable {
        case start
        case head

        var id: String { rawValue }

        var title: String {
            switch self {
            case .start: return String(localized: "Since session start", bundle: .main)
            case .head: return String(localized: "Since HEAD", bundle: .main)
            }
        }
    }

    @State private var section: DiffSectionTab = .workingTree
    @State private var diffBase: String = "start" // "start" | "head"
    @State private var workingChanges: ChangesWorktreeResponse?
    @State private var gitLog: GitLogResponse?
    @State private var selectedCommit: GitCommitSummary?
    @State private var selectedCommitDetail: GitCommitResponse?
    @State private var worktreeStatus: WorktreeStatusResponse?
    @State private var commitDirtyChanges = true
    @State private var pendingDeleteWorktree = false
    /// Finish copy: files left unticked, and conflicts set to write the copy's version.
    @State private var copySkipped: Set<String> = []
    @State private var copyOverwrite: Set<String> = []
    @State private var pendingApplyDelete = false

    private var isCopy: Bool { session.isolated == true && session.isolation == "copy" }

    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var collapsedFiles: Set<String> = []
    @State private var showAllLinesFiles: Set<String> = []

    /// "" until the user picks a layout (split in a regular-width layout), else "unified" | "split".
    @AppStorage("omp-diff-mode") private var diffLayoutMode: String = ""
    // Working tree review, persisted per host and session by DiffReviewStore.
    @State private var viewedFiles: [String: String] = [:]
    /// Viewed files folded open again by hand; marking a file viewed folds it.
    @State private var expandedViewedFiles: Set<String> = []
    @State private var reviewNotes: [DiffReviewNote] = []
    @State private var noteDraft: DiffNoteDraft?
    @State private var isSendingReview = false

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var displayedChanges: ChangesWorktreeResponse? {
        workingChanges ?? store.cachedDiffsBySession[session.id]
    }

    private var totalStats: DiffStats {
        let files = displayedChanges?.files ?? []
        return files.reduce(DiffStats(additions: 0, deletions: 0)) { acc, file in
            let s = DiffParser.stats(for: file.diff)
            return DiffStats(additions: acc.additions + s.additions, deletions: acc.deletions + s.deletions)
        }
    }

    private var reviewScope: String {
        DiffReviewStore.scope(hostID: store.activeHostID, sessionID: session.id)
    }

    /// Side by side needs room: only in a regular-width layout, where it is the default until the user picks one (the web
    /// dashboard picks split for a wide page the same way).
    private var useSplitLayout: Bool {
        horizontalSizeClass == .regular && diffLayoutMode != "unified"
    }

    public var body: some View {
        VStack(spacing: 0) {
            // Section & Base Controls
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                OMPSegmentedControl(visibleTabs, selection: $section, title: { tabTitle($0) })

                if section == .workingTree {
                    HStack(spacing: OMPSpace.xs) {
                        OMPSegmentedControl(
                            DiffBaseOption.allCases,
                            selection: Binding(
                                get: { DiffBaseOption(rawValue: diffBase) ?? .start },
                                set: { diffBase = $0.rawValue }
                            ),
                            title: { $0.title }
                        )
                        Spacer(minLength: 0)
                        OMPIconButton("arrow.clockwise", label: String(localized: "Refresh git diff", bundle: .main), tint: palette.muted) {
                            Task { await loadWorkingTree() }
                        }
                        .disabled(isLoading || !store.canPerformMutatingActions)
                    }
                    .onChange(of: diffBase) { _, _ in
                        Task { await loadWorkingTree() }
                    }
                }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.background)
            .overlay(alignment: .bottom) { hairline }

            if let errorMessage {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.red)
                        .accessibilityHidden(true)
                    Text(errorMessage)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        Task { await loadActiveSection() }
                    } label: {
                        Text("Retry")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.accent)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, OMPSpace.md)
                .background(palette.redSoft)
                .accessibilityElement(children: .combine)
            }

            switch section {
            case .workingTree:
                workingTreeContent
            case .turns:
                TurnHistoryView(store: store, sessionID: session.id).id(session.id)
            case .commits:
                commitsContent
            case .worktree:
                worktreeContent
            }
        }
        .background(palette.background)
        .task(id: "\(session.id):\(section.rawValue)") {
            await loadActiveSection()
        }
        .task(id: reviewScope) {
            loadReviewState()
        }
        .sheet(item: $noteDraft) { draft in
            DiffNoteEditorSheet(
                draft: draft,
                displayPath: DiffReviewStore.relativePath(draft.path, cwd: session.cwd),
                onSave: { saveNote(draft, text: $0) },
                onDelete: { deleteNote(id: draft.id) }
            )
        }
        .confirmationDialog(isCopy ? "Delete folder copy?" : "Delete worktree and branch?", isPresented: $pendingDeleteWorktree, titleVisibility: .visible) {
            Button(isCopy ? "Delete folder copy" : "Delete worktree and branch", role: .destructive) {
                Task { await runWorktreeAction("delete") }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if isCopy {
                let n = worktreeStatus?.changed?.count ?? 0
                Text(n > 0
                     ? "\(n) change(s) in the copy are not applied to \(session.copyOf ?? "the folder") and will be lost. The project folder is not touched; the session transcript stays in history."
                     : "Removes the folder copy from disk. The project folder is not touched; the session transcript stays in history.")
            } else {
                Text("Removes the isolated folder and its branch from disk. Your OMP session transcript stays in history.")
            }
        }
        .confirmationDialog("Apply and delete the copy?", isPresented: $pendingApplyDelete, titleVisibility: .visible) {
            Button("Apply and delete", role: .destructive) {
                let changed = worktreeStatus?.changed ?? []
                Task { await runCopyAction("apply-delete", picked: changed.filter { !copySkipped.contains($0.path) }, total: changed.count) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The ticked files are written to the folder, then the copy is deleted. Changes not applied are lost.")
        }
        .task(id: store.openCopyFinishFor) {
            if store.openCopyFinishFor == session.id {
                store.openCopyFinishFor = nil
                section = .worktree
            }
        }
    }

    private var hairline: some View {
        Rectangle()
            .fill(palette.border)
            .frame(height: 1)
    }

    private var visibleTabs: [DiffSectionTab] {
        DiffSectionTab.allCases.filter { $0 != .worktree || session.isolated == true }
    }

    private func tabTitle(_ tab: DiffSectionTab) -> String {
        switch tab {
        case .workingTree: return String(localized: "Working tree", bundle: .main)
        case .turns: return String(localized: "Turns", bundle: .main)
        case .commits: return String(localized: "Commits", bundle: .main)
        case .worktree: return isCopy ? String(localized: "Copy", bundle: .main) : String(localized: "Worktree", bundle: .main)
        }
    }

    // MARK: - Working Tree Diff

    @ViewBuilder
    private var workingTreeContent: some View {
        if isLoading && displayedChanges == nil {
            ScrollView {
                SkeletonListPlaceholder(count: 5)
                    .padding(OMPSpace.md)
            }
        } else if let diffData = displayedChanges {
            if diffData.files.isEmpty {
                ScrollView {
                    OMPEmptyStateView(
                        systemImage: "checkmark.seal",
                        title: String(localized: "Working tree clean", bundle: .main),
                        message: diffBase == "start"
                            ? String(localized: "No uncommitted changes since this session began.", bundle: .main)
                            : String(localized: "No uncommitted changes relative to HEAD.", bundle: .main),
                        actionTitle: store.canPerformMutatingActions ? String(localized: "Refresh", bundle: .main) : nil
                    ) {
                        Task { await loadWorkingTree() }
                    }
                    .padding(.top, OMPSpace.xl)
                }
                .refreshable {
                    await loadWorkingTree()
                }
            } else {
                let reviews = Dictionary(diffData.files.map { ($0.id, fileReview($0)) }, uniquingKeysWith: { first, _ in first })
                let viewedCount = diffData.files.filter { reviews[$0.id]?.viewed == true }.count
                ScrollViewReader { proxy in
                    VStack(spacing: 0) {
                        // Summary + Jump-to-file index bar
                        VStack(alignment: .leading, spacing: OMPSpace.xs) {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: OMPSpace.sm) {
                                    diffTotals(fileCount: diffData.files.count)
                                    viewedSummary(viewedCount, of: diffData.files.count)
                                    Spacer(minLength: OMPSpace.sm)
                                    untrackedNote(diffData.untrackedOmitted)
                                }
                                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                    HStack(spacing: OMPSpace.sm) {
                                        diffTotals(fileCount: diffData.files.count)
                                    }
                                    HStack(spacing: OMPSpace.sm) {
                                        viewedSummary(viewedCount, of: diffData.files.count)
                                        untrackedNote(diffData.untrackedOmitted)
                                    }
                                }
                            }

                            if !reviewNotes.isEmpty || horizontalSizeClass == .regular {
                                HStack(spacing: OMPSpace.sm) {
                                    if !reviewNotes.isEmpty {
                                        requestChangesButton
                                    }
                                    Spacer(minLength: 0)
                                    if horizontalSizeClass == .regular {
                                        layoutPicker
                                    }
                                }
                            }

                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: OMPSpace.xs) {
                                    ForEach(diffData.files) { f in
                                        let shortName = URL(fileURLWithPath: f.path).lastPathComponent
                                        let review = reviews[f.id]
                                        Button {
                                            withAnimation(OMPMotion.standard(reduceMotion)) {
                                                if review?.viewed != true { collapsedFiles.remove(f.id) }
                                                proxy.scrollTo(f.id, anchor: .top)
                                            }
                                        } label: {
                                            HStack(spacing: OMPSpace.xs) {
                                                if review?.viewed == true {
                                                    Image(systemName: "checkmark")
                                                        .font(OMPFont.micro.weight(.bold))
                                                        .foregroundStyle(palette.green)
                                                }
                                                Text(verbatim: shortName)
                                                    .lineLimit(1)
                                                if let count = review?.notes.count, count > 0 {
                                                    Label("\(count)", systemImage: "text.bubble")
                                                        .labelStyle(.titleAndIcon)
                                                        .foregroundStyle(palette.muted)
                                                }
                                            }
                                            .font(OMPFont.monoMicro)
                                            .foregroundStyle(review?.viewed == true ? palette.muted : palette.foreground)
                                            .padding(.horizontal, OMPSpace.sm)
                                            .frame(minHeight: 28)
                                            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                                            .overlay(RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous).stroke(palette.border, lineWidth: 1))
                                            .frame(minHeight: 44)
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel(chipAccessibilityLabel(shortName, review: review))
                                        .accessibilityHint("Jumps to this file")
                                    }
                                }
                            }
                        }
                        .padding(.horizontal, OMPSpace.md)
                        .padding(.top, OMPSpace.xs)
                        .background(palette.background)
                        .overlay(alignment: .bottom) { hairline }

                        ScrollView {
                            LazyVStack(spacing: density == .compact ? OMPSpace.sm : OMPSpace.md) {
                                ForEach(diffData.files) { file in
                                    diffFileCard(file, cwd: diffData.cwd, review: reviews[file.id])
                                        .id(file.id)
                                }
                            }
                            .padding(OMPSpace.md)
                        }
                        .refreshable {
                            await loadWorkingTree()
                        }
                    }
                }
            }
        } else {
            ScrollView {
                OMPEmptyStateView(
                    systemImage: "doc.text.magnifyingglass",
                    title: String(localized: "Inspect changes", bundle: .main),
                    message: String(localized: "Load the git diff for \(session.cwd).", bundle: .main),
                    actionTitle: String(localized: "Refresh", bundle: .main)
                ) {
                    Task { await loadWorkingTree() }
                }
                .padding(.top, OMPSpace.xl)
            }
            .refreshable {
                await loadWorkingTree()
            }
        }
    }

    @ViewBuilder
    private func diffTotals(fileCount: Int) -> some View {
        Text(fileCount == 1 ? "1 file" : "\(fileCount) files")
            .font(OMPFont.meta.weight(.semibold))
            .foregroundStyle(palette.foreground)
            .fixedSize()
        Text(verbatim: "+\(totalStats.additions)")
            .font(OMPFont.meta.monospacedDigit().weight(.semibold))
            .foregroundStyle(palette.green)
            .fixedSize()
        Text(verbatim: "-\(totalStats.deletions)")
            .font(OMPFont.meta.monospacedDigit().weight(.semibold))
            .foregroundStyle(palette.red)
            .fixedSize()
    }

    private func viewedSummary(_ viewedCount: Int, of total: Int) -> some View {
        Label("\(viewedCount)/\(total) viewed", systemImage: viewedCount == total ? "checkmark.square.fill" : "checkmark.square")
            .font(OMPFont.micro.monospacedDigit())
            .foregroundStyle(viewedCount == total ? palette.green : palette.muted)
            .fixedSize()
    }

    @ViewBuilder
    private func untrackedNote(_ omitted: Int?) -> some View {
        if let omitted, omitted > 0 {
            Text("\(omitted) untracked omitted")
                .font(OMPFont.micro)
                .foregroundStyle(palette.amber)
                .fixedSize()
        }
    }

    /// Review state of one Working tree file: whether it is marked viewed at its current diff, and its comments.
    private struct FileReview {
        let signature: String
        let viewed: Bool
        let notes: [DiffReviewNote]
    }

    private func fileReview(_ file: ToolFileDiff) -> FileReview {
        let signature = DiffReviewStore.signature(of: file.diff)
        return FileReview(
            signature: signature,
            viewed: viewedFiles[file.path] == signature,
            notes: reviewNotes.filter { $0.path == file.path }
        )
    }

    /// `review` is nil where the web offers no review either (a commit's files).
    @ViewBuilder
    private func diffFileCard(_ file: ToolFileDiff, cwd: String, review: FileReview?) -> some View {
        let isViewed = review?.viewed == true
        // A viewed file stays folded until its diff changes, unless it is opened by hand.
        let isCollapsed = isViewed ? !expandedViewedFiles.contains(file.id) : collapsedFiles.contains(file.id)
        let stats = DiffParser.stats(for: file.diff)
        let raw = file.diff ?? ""
        // A new file has nothing on the left, so it stays unified.
        let split = useSplitLayout && !DiffLayout.isCreation(op: file.op, rawDiff: raw)
        let rows = isCollapsed ? [] : DiffLayout.rows(raw, split: split)
        let showAll = showAllLinesFiles.contains(file.id)
        let displayedRows = showAll ? rows : Array(rows.prefix(180))

        // Path and controls on one line; at accessibility text sizes the controls drop below the path.
        let headerLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(alignment: .center, spacing: OMPSpace.sm))

        VStack(alignment: .leading, spacing: 0) {
            headerLayout {
                Button {
                    if isViewed {
                        if isCollapsed { expandedViewedFiles.insert(file.id) } else { expandedViewedFiles.remove(file.id) }
                    } else if isCollapsed {
                        collapsedFiles.remove(file.id)
                    } else {
                        collapsedFiles.insert(file.id)
                    }
                } label: {
                    HStack(spacing: OMPSpace.xs) {
                        Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                            .font(OMPFont.micro.weight(.bold))
                            .foregroundStyle(palette.muted)
                            .accessibilityHidden(true)

                        OMPTag(opLabel(file.op), tint: opColor(file.op))
                            .fixedSize()

                        Text(verbatim: relativeDisplayPath(file.path, cwd: cwd))
                            .font(OMPFont.mono.weight(.semibold))
                            .foregroundStyle(isViewed ? palette.muted : palette.foreground)
                            .lineLimit(2)
                            .truncationMode(.middle)
                            .multilineTextAlignment(.leading)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .layoutPriority(1)
                .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")
                .accessibilityHint("Shows or hides the diff")

                HStack(spacing: OMPSpace.sm) {
                    Spacer(minLength: 0)

                    HStack(spacing: OMPSpace.xs) {
                        if stats.additions > 0 {
                            Text(verbatim: "+\(stats.additions)")
                                .font(OMPFont.micro.monospacedDigit().weight(.semibold))
                                .foregroundStyle(palette.green)
                        }
                        if stats.deletions > 0 {
                            Text(verbatim: "-\(stats.deletions)")
                                .font(OMPFont.micro.monospacedDigit().weight(.semibold))
                                .foregroundStyle(palette.red)
                        }
                    }
                    .fixedSize()

                    if let review {
                        if !review.notes.isEmpty {
                            Label("\(review.notes.count)", systemImage: "text.bubble")
                                .labelStyle(.titleAndIcon)
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(palette.accent)
                                .fixedSize()
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(review.notes.count == 1 ? "1 comment" : "\(review.notes.count) comments")
                        }

                        Button {
                            setViewed(!review.viewed, file: file, signature: review.signature)
                        } label: {
                            HStack(spacing: OMPSpace.xs) {
                                Image(systemName: review.viewed ? "checkmark.square.fill" : "square")
                                    .accessibilityHidden(true)
                                Text("Viewed")
                            }
                            .font(OMPFont.micro.weight(.semibold))
                            .foregroundStyle(review.viewed ? palette.green : palette.muted)
                            .fixedSize()
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Viewed")
                        .accessibilityValue(review.viewed ? "Marked viewed" : "Not viewed")
                        .accessibilityHint("Folds the file until its diff changes again")
                        .accessibilityAddTraits(review.viewed ? .isSelected : [])
                    }

                    Menu {
                        Button {
                            Task { await store.openInEditor(path: file.path, cwd: cwd) }
                        } label: {
                            Label("Open in host editor", systemImage: "macwindow")
                        }
                        #if canImport(UIKit)
                        Button {
                            UIPasteboard.general.string = file.path
                            store.showToast(String(localized: "Copied file path", bundle: .main))
                        } label: {
                            Label("Copy path", systemImage: "doc.on.doc")
                        }
                        if let raw = file.diff, !raw.isEmpty {
                            Button {
                                UIPasteboard.general.string = raw
                                store.showToast(String(localized: "Copied patch diff", bundle: .main))
                            } label: {
                                Label("Copy patch", systemImage: "text.alignleft")
                            }
                        }
                        #endif
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(OMPFont.body.weight(.semibold))
                            .foregroundStyle(palette.muted)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("File actions")
                }
            }
            .padding(.leading, OMPSpace.sm)
            .background(palette.card)
            .overlay(alignment: .bottom) {
                if !isCollapsed { hairline }
            }

            if !isCollapsed {
                if rows.isEmpty {
                    Text("No textual diff available (binary or empty change)")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(OMPSpace.md)
                } else {
                    if split {
                        splitDiffRows(displayedRows, file: file, review: review)
                    } else {
                        unifiedDiffRows(displayedRows, file: file, review: review)
                    }

                    if rows.count > 180 && !showAll {
                        Button {
                            showAllLinesFiles.insert(file.id)
                        } label: {
                            Text("Show all \(rows.count) lines")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.accent)
                                .padding(.horizontal, OMPSpace.md)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    // MARK: - Diff Rows

    private func unifiedDiffRows(_ rows: [DiffDisplayRow], file: ToolFileDiff, review: FileReview?) -> some View {
        ScrollView(.horizontal, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(rows) { row in
                    switch row.content {
                    case .gap(let kind, let text):
                        gapRow(kind: kind, text: text)
                    case .line(let line):
                        unifiedLineRow(line, file: file, review: review)
                        // Comments keep the visible width while the code scrolls sideways.
                        ForEach(notes(for: [line.anchor], in: review)) { note in
                            noteCard(note)
                                .containerRelativeFrame(.horizontal, alignment: .leading)
                        }
                    case .pair:
                        EmptyView()
                    }
                }
            }
        }
        .background(palette.codeBackground)
    }

    /// Old and new columns side by side; long lines wrap so both columns of a row stay aligned.
    private func splitDiffRows(_ rows: [DiffDisplayRow], file: ToolFileDiff, review: FileReview?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows) { row in
                switch row.content {
                case .gap(let kind, let text):
                    gapRow(kind: kind, text: text)
                case .pair(let oldLine, let newLine):
                    HStack(spacing: 0) {
                        splitCell(oldLine, side: .old, file: file, review: review)
                        Rectangle()
                            .fill(palette.border)
                            .frame(width: 1)
                        splitCell(newLine, side: .new, file: file, review: review)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    ForEach(notes(for: pairAnchors(oldLine, newLine), in: review)) { note in
                        noteCard(note)
                    }
                case .line:
                    EmptyView()
                }
            }
        }
        .background(palette.codeBackground)
    }

    private func gapRow(kind: DiffRowKind, text: String) -> some View {
        HStack(spacing: 8) {
            Color.clear
                .frame(width: 34, height: 1)
            Text(text)
                .font(.caption2.monospaced())
                .foregroundStyle(diffRowTextColor(kind))
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 1.5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(diffRowBgColor(kind))
    }

    private func unifiedLineRow(_ line: DiffLine, file: ToolFileDiff, review: FileReview?) -> some View {
        HStack(spacing: 8) {
            Text(line.label)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(palette.muted)
                .frame(width: 34, alignment: .trailing)

            Text(markedText(line))
                .font(.caption2.monospaced())
                .foregroundStyle(diffRowTextColor(line.kind))
                .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 1.5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(diffRowBgColor(line.kind))
        .contentShape(Rectangle())
        .contextMenu { lineMenu(line, file: file, review: review) }
    }

    @ViewBuilder
    private func splitCell(_ line: DiffLine?, side: DiffSide, file: ToolFileDiff, review: FileReview?) -> some View {
        if let line {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text((side == .old ? line.oldLine : line.newLine).map { String($0) } ?? line.label)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(palette.muted)
                    .frame(width: 34, alignment: .trailing)

                Text(markedText(line))
                    .font(.caption2.monospaced())
                    .foregroundStyle(diffRowTextColor(line.kind))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(diffRowBgColor(line.kind))
            .contentShape(Rectangle())
            .contextMenu { lineMenu(line, file: file, review: review) }
        } else {
            palette.raised.opacity(0.6)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityHidden(true)
        }
    }

    /// Long-press menu of a diff line: comment on it (Working tree only) or copy it.
    @ViewBuilder
    private func lineMenu(_ line: DiffLine, file: ToolFileDiff, review: FileReview?) -> some View {
        if review != nil, let anchor = line.anchor {
            Button {
                noteDraft = DiffNoteDraft(path: file.path, anchor: anchor, quote: line.text)
            } label: {
                Label("Comment on line \(anchor.line)", systemImage: "text.bubble")
            }
        }
        #if canImport(UIKit)
        Button {
            UIPasteboard.general.string = line.text
        } label: {
            Label("Copy line", systemImage: "doc.on.doc")
        }
        #endif
    }

    /// The line's text with the changed span of a paired removed/added line marked, as the web's `<mark>`.
    private func markedText(_ line: DiffLine) -> AttributedString {
        let text = line.text.isEmpty ? " " : line.text
        guard let mark = line.mark, !mark.isEmpty,
              let start = text.index(text.startIndex, offsetBy: mark.lowerBound, limitedBy: text.endIndex),
              let end = text.index(start, offsetBy: mark.count, limitedBy: text.endIndex) else {
            return AttributedString(text)
        }
        var changed = AttributedString(String(text[start..<end]))
        changed.backgroundColor = line.kind == .add ? palette.green.opacity(0.4) : palette.red.opacity(0.4)
        return AttributedString(String(text[..<start])) + changed + AttributedString(String(text[end...]))
    }

    private func notes(for anchors: [DiffLineAnchor?], in review: FileReview?) -> [DiffReviewNote] {
        guard let review, !review.notes.isEmpty else { return [] }
        let wanted = anchors.compactMap { $0 }
        return review.notes.filter { note in wanted.contains { $0.side == note.side && $0.line == note.line } }
    }

    /// The lines a split row's comments belong to: a context line fills both columns but is commented on by its new
    /// line number, so only a removed line counts on the old side.
    private func pairAnchors(_ oldLine: DiffLine?, _ newLine: DiffLine?) -> [DiffLineAnchor?] {
        [oldLine?.kind == .delete ? oldLine?.anchor : nil, newLine?.anchor]
    }

    private func noteCard(_ note: DiffReviewNote) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
            HStack(spacing: OMPSpace.xs) {
                Image(systemName: "text.bubble.fill")
                    .accessibilityHidden(true)
                Text(note.side == .old ? "Line \(note.line) (removed)" : "Line \(note.line)")
                    .lineLimit(1)
                Spacer(minLength: OMPSpace.sm)
                Button {
                    noteDraft = DiffNoteDraft(editing: note)
                } label: {
                    Text("Edit")
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Edit comment on line \(note.line)")
                Button(role: .destructive) {
                    deleteNote(id: note.id)
                } label: {
                    Text("Delete")
                        .foregroundStyle(palette.red)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Delete comment on line \(note.line)")
            }
            .font(OMPFont.micro.weight(.semibold))
            .foregroundStyle(palette.accent)
            .frame(minHeight: 32)

            Text(note.text)
                .font(OMPFont.meta)
                .foregroundStyle(palette.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .padding(.horizontal, OMPSpace.sm)
        .padding(.bottom, OMPSpace.sm)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.accentLine, lineWidth: 1))
        .padding(.horizontal, OMPSpace.sm)
        .padding(.vertical, OMPSpace.xs)
    }

    private var layoutPicker: some View {
        Picker("Diff Layout", selection: Binding(
            get: { useSplitLayout ? "split" : "unified" },
            set: { diffLayoutMode = $0 }
        )) {
            Text("Unified").tag("unified")
            Text("Split").tag("split")
        }
        .pickerStyle(.segmented)
        .fixedSize()
    }

    private var requestChangesButton: some View {
        Menu {
            Button(role: .destructive) {
                discardAllNotes()
            } label: {
                Label("Discard all comments", systemImage: "trash")
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                if isSendingReview {
                    ProgressView()
                        .controlSize(.mini)
                } else {
                    Image(systemName: "paperplane.fill")
                        .accessibilityHidden(true)
                }
                Text("Request changes")
                    .lineLimit(1)
                Text(verbatim: "\(reviewNotes.count)")
                    .font(OMPFont.count)
                    .padding(.horizontal, OMPSpace.xs)
                    .background(palette.accent.opacity(0.2), in: Capsule())
            }
            .font(OMPFont.meta.weight(.semibold))
            .foregroundStyle(palette.accent)
            .padding(.horizontal, OMPSpace.md)
            .frame(minHeight: 32)
            .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous).stroke(palette.accentLine, lineWidth: 1))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        } primaryAction: {
            Task { await requestChanges() }
        }
        .disabled(isSendingReview || !store.canPerformMutatingActions)
        .accessibilityLabel(reviewNotes.count == 1 ? "Request changes, 1 comment" : "Request changes, \(reviewNotes.count) comments")
        .accessibilityHint("Sends every comment to the session as one message")
    }

    private func chipAccessibilityLabel(_ name: String, review: FileReview?) -> String {
        var parts = [name]
        if review?.viewed == true { parts.append("viewed") }
        if let count = review?.notes.count, count > 0 { parts.append("\(count) \(count == 1 ? "comment" : "comments")") }
        return parts.joined(separator: ", ")
    }

    // MARK: - Commits & Commit Diff

    @ViewBuilder
    private var commitsContent: some View {
        if isLoading && gitLog == nil {
            ScrollView {
                SkeletonListPlaceholder(count: 6)
                    .padding(OMPSpace.md)
            }
        } else if let log = gitLog {
            List {
                Section {
                    HStack(spacing: OMPSpace.sm) {
                        Label {
                            Text(verbatim: log.branch)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        } icon: {
                            Image(systemName: "arrow.triangle.branch")
                        }
                        .font(OMPFont.mono.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .ompFullValue(log.branch, title: String(localized: "Branch", bundle: .main))
                        Spacer(minLength: OMPSpace.sm)
                        if log.ahead > 0 || log.behind > 0 {
                            Text("↑\(log.ahead) ↓\(log.behind)")
                                .font(OMPFont.micro.monospacedDigit())
                                .foregroundStyle(palette.muted)
                                .fixedSize()
                                .accessibilityLabel(Text("\(log.ahead) ahead, \(log.behind) behind"))
                        }
                    }
                    .frame(minHeight: 44)
                    .ompListRow(palette, density: density)
                }

                Section {
                    if log.commits.isEmpty {
                        Text("No commits yet")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .frame(minHeight: 44)
                            .ompListRow(palette, density: density)
                    }
                    ForEach(log.commits) { commit in
                        Button {
                            selectedCommit = commit
                            Task { await loadCommitDetail(sha: commit.sha) }
                        } label: {
                            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                                Text(commit.subject)
                                    .font(OMPFont.rowTitle)
                                    .foregroundStyle(palette.foreground)
                                    .lineLimit(density.rowTitleLineLimit)
                                    .multilineTextAlignment(.leading)
                                HStack(spacing: OMPSpace.sm) {
                                    Text(verbatim: commit.short)
                                        .font(OMPFont.monoMicro.weight(.semibold))
                                        .foregroundStyle(palette.accent)
                                        .fixedSize()
                                    if commit.session == true {
                                        OMPTag(String(localized: "Session", bundle: .main), tint: palette.green)
                                            .fixedSize()
                                    }
                                    Text(verbatim: commit.author)
                                        .font(OMPFont.micro)
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                    Spacer(minLength: OMPSpace.sm)
                                    Text(CompanionFormatters.relativeDate(commit.date))
                                        .font(OMPFont.micro)
                                        .foregroundStyle(palette.muted)
                                        .fixedSize()
                                }
                            }
                            .padding(.vertical, density.rowVerticalPadding)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint("Shows the commit's changes")
                        .ompListRow(palette, density: density)
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Recent commits", bundle: .main), count: log.commits.count)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .refreshable {
                await loadGitLog()
            }
            .sheet(item: $selectedCommit) { commit in
                commitDetailSheet(commit)
            }
        } else {
            ScrollView {
                OMPEmptyStateView(
                    systemImage: "clock",
                    title: String(localized: "No git history", bundle: .main),
                    message: String(localized: "Repository commit log will appear here.", bundle: .main),
                    actionTitle: String(localized: "Refresh", bundle: .main)
                ) {
                    Task { await loadGitLog() }
                }
                .padding(.top, OMPSpace.xl)
            }
            .refreshable {
                await loadGitLog()
            }
        }
    }

    @ViewBuilder
    private func commitDetailSheet(_ commit: GitCommitSummary) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: density == .compact ? OMPSpace.sm : OMPSpace.md) {
                    if let detail = selectedCommitDetail, detail.sha == commit.sha {
                        VStack(alignment: .leading, spacing: OMPSpace.xs) {
                            Text(detail.message)
                                .font(OMPFont.title)
                                .foregroundStyle(palette.foreground)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                            HStack(spacing: OMPSpace.sm) {
                                Text(verbatim: detail.author)
                                    .lineLimit(1)
                                Text(verbatim: commit.short)
                                    .font(OMPFont.mono)
                                    .fixedSize()
                            }
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)

                        ForEach(detail.files) { f in
                            diffFileCard(f, cwd: detail.cwd, review: nil)
                        }
                    } else {
                        SkeletonListPlaceholder(count: 4)
                    }
                }
                .padding(OMPSpace.md)
            }
            .background(palette.background)
            .navigationTitle("Commit \(commit.short)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { selectedCommit = nil }
                }
                ToolbarItem(placement: .primaryAction) {
                    if horizontalSizeClass == .regular {
                        layoutPicker
                    }
                }
            }
        }
    }

    // MARK: - Folder Copy Actions

    /// Finish copy for a folder-copy session (the web's Finish copy dialog): the files that differ from what was copied,
    /// each ticked to apply, a conflict (changed in the folder too) set to keep the folder's version or write the copy's.
    @ViewBuilder
    private func copyContent(_ wt: WorktreeStatusResponse) -> some View {
        let changed = wt.changed ?? []
        let picked = changed.filter { !copySkipped.contains($0.path) }
        let held = picked.filter { $0.conflict == true && !copyOverwrite.contains($0.path) }.count
        let applying = picked.count - held
        let blocked = session.isWorking || !store.canPerformMutatingActions || wt.problem != nil
        Section {
            truncatedValueRow(String(localized: "Copy folder", bundle: .main), value: wt.cwd ?? "-")
            truncatedValueRow(String(localized: "Applies to", bundle: .main), value: wt.root ?? "-")
            LabeledContent("Changes", value: copySummary(wt))
            if let n = wt.rootChanged, n > 0 {
                Text("\(n) file(s) changed in the folder since the copy; Refresh brings them in.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let problem = wt.problem, !problem.isEmpty {
                Text(problem)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } header: {
            OMPSectionHeader(String(localized: "Folder copy", bundle: .main))
        }
        .listRowBackground(palette.card)

        if !changed.isEmpty {
            Section {
                ForEach(changed.prefix(500)) { change in
                    VStack(alignment: .leading, spacing: OMPSpace.xs) {
                        Toggle(isOn: Binding(
                            get: { !copySkipped.contains(change.path) },
                            set: { on in if on { copySkipped.remove(change.path) } else { copySkipped.insert(change.path) } }
                        )) {
                            HStack(spacing: OMPSpace.xs) {
                                Text(verbatim: copyMark(change.op))
                                    .font(OMPFont.mono.weight(.bold))
                                    .foregroundStyle(change.op == "delete" ? palette.red : change.op == "create" ? palette.green : palette.accent)
                                    .accessibilityHidden(true)
                                Text(verbatim: change.path)
                                    .font(OMPFont.mono)
                                    .lineLimit(2)
                                    .truncationMode(.middle)
                            }
                        }
                        .accessibilityLabel(Text("\(change.path), \(copyWord(change.op))\(change.conflict == true ? ", also changed in the folder" : "")"))
                        if change.conflict == true {
                            Picker("Conflict", selection: Binding(
                                get: { copyOverwrite.contains(change.path) },
                                set: { write in if write { copyOverwrite.insert(change.path) } else { copyOverwrite.remove(change.path) } }
                            )) {
                                Text("Keep the folder’s").tag(false)
                                Text("Write the copy’s").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .accessibilityLabel(Text("Conflict in \(change.path)"))
                        }
                    }
                    .frame(minHeight: 44)
                    .listRowBackground(change.conflict == true ? palette.amberSoft : palette.card)
                }
                if changed.count > 500 {
                    Text("…and \(changed.count - 500) more file(s), applied with the rest.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .listRowBackground(palette.card)
                }
            } header: {
                OMPSectionHeader(String(localized: "Files to apply", bundle: .main), count: changed.count)
            } footer: {
                Text("Ticked files are written to the folder; a deleted one is removed from it. The folder’s files are backed up first, so the apply can be undone.")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
            }
        }

        Section {
            Button {
                Task { await runCopyAction("apply", picked: picked, total: changed.count) }
            } label: {
                Label(applying > 0 ? "Apply \(applying) file(s) to folder" : "Apply to folder", systemImage: "square.and.arrow.down.on.square")
            }
            .disabled(blocked || applying == 0)
            .listRowBackground(palette.card)

            Button {
                pendingApplyDelete = true
            } label: {
                Label(applying > 0 ? "Apply and delete copy" : "Delete copy", systemImage: "checkmark.circle")
            }
            .disabled(blocked)
            .listRowBackground(palette.card)

            Button {
                Task { await runCopyAction("refresh") }
            } label: {
                Label("Refresh from folder", systemImage: "arrow.clockwise")
            }
            .disabled(blocked)
            .listRowBackground(palette.card)

            if (wt.undo ?? 0) > 0 {
                Button {
                    Task { await runCopyAction("undo-apply") }
                } label: {
                    Label("Undo last apply", systemImage: "arrow.uturn.backward")
                }
                .disabled(session.isWorking || !store.canPerformMutatingActions)
                .listRowBackground(palette.card)
            }

            Button(role: .destructive) {
                pendingDeleteWorktree = true
            } label: {
                Label("Delete copy", systemImage: "trash")
            }
            .disabled(session.isWorking || !store.canPerformMutatingActions)
            .listRowBackground(palette.card)
        } header: {
            OMPSectionHeader(String(localized: "Finish copy", bundle: .main))
        }
    }

    /// A settings row whose value is a long path or name: one line, truncated in the middle, full value on long-press.
    private func truncatedValueRow(_ title: String, value: String) -> some View {
        LabeledContent {
            Text(verbatim: value)
                .font(OMPFont.mono)
                .lineLimit(1)
                .truncationMode(.middle)
                .ompFullValue(value, title: title)
        } label: {
            Text(verbatim: title)
        }
    }

    private func copyMark(_ op: String) -> String { op == "create" ? "+" : op == "delete" ? "−" : "~" }
    private func copyWord(_ op: String) -> String { op == "create" ? "new" : op == "delete" ? "deleted" : "changed" }

    /// "12 changed, 3 new, 1 deleted, 2 conflicts", as on the web.
    private func copySummary(_ wt: WorktreeStatusResponse) -> String {
        if wt.problem != nil { return String(localized: "unknown", bundle: .main) }
        guard let c = wt.counts, !(wt.changed ?? []).isEmpty else { return String(localized: "none: the copy matches the folder", bundle: .main) }
        var parts = ["\(c.modify ?? 0) changed", "\(c.create ?? 0) new", "\(c.delete ?? 0) deleted"]
        if let k = c.conflict, k > 0 { parts.append(k == 1 ? "1 conflict" : "\(k) conflicts") }
        return parts.joined(separator: ", ")
    }

    private func runCopyAction(_ action: String, picked: [CopyChange] = [], total: Int = 0) async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        let applying = action == "apply" || action == "apply-delete"
        let paths: [String]? = applying && picked.count < total ? picked.map(\.path) : nil
        let overwrite = applying ? picked.filter { $0.conflict == true && copyOverwrite.contains($0.path) }.map(\.path) : []
        do {
            let res = try await client.finishCopy(sessionId: session.id, action: action, paths: paths, overwrite: overwrite)
            store.notificationManager.triggerHaptic(.success)
            copySkipped = []
            copyOverwrite = []
            let r = res.result
            if res.deleted == true {
                store.showToast(String(localized: "Deleted the folder copy", bundle: .main))
                await store.forceSync()
                return
            }
            switch action {
            case "apply":
                let failed = r?.failed?.count ?? 0
                store.showToast(String(localized: "Applied \(r?.applied ?? 0) file(s) to the folder. Undo last apply puts them back.", bundle: .main) + (failed > 0 ? " " + String(localized: "\(failed) could not be written.", bundle: .main) : ""), isError: failed > 0)
            case "undo-apply":
                store.showToast(String(localized: "Undid the last apply: \(r?.restored ?? 0) file(s) put back", bundle: .main))
            case "refresh":
                store.showToast(String(localized: "Refreshed from the folder: \(r?.pulled ?? 0) pulled", bundle: .main))
            default:
                break
            }
            await loadWorktreeStatus()
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    // MARK: - Isolated Worktree Actions

    @ViewBuilder
    private var worktreeContent: some View {
        List {
            if let wt = worktreeStatus, wt.mode == "copy" {
                copyContent(wt)
            } else if let wt = worktreeStatus {
                PullRequestSection(store: store, session: session).id(session.id)
                Section {
                    truncatedValueRow(String(localized: "Branch", bundle: .main), value: wt.branch ?? "-")
                    truncatedValueRow(String(localized: "Base branch", bundle: .main), value: wt.base ?? "-")
                    LabeledContent("Ahead / behind", value: "+\(wt.ahead ?? 0) / -\(wt.behind ?? 0)")
                    LabeledContent("Dirty files (worktree)", value: "\(wt.dirty ?? 0)")
                    LabeledContent("Dirty files (base root)", value: "\(wt.rootDirty ?? 0)")
                    if let problem = wt.problem, !problem.isEmpty {
                        Text(problem)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Worktree status", bundle: .main))
                }
                .listRowBackground(palette.card)

                if let commits = wt.commits, !commits.isEmpty {
                    Section {
                        ForEach(commits, id: \.self) { line in
                            Text(verbatim: line)
                                .font(OMPFont.mono)
                                .lineLimit(2)
                                .listRowBackground(palette.card)
                        }
                    } header: {
                        OMPSectionHeader(String(localized: "Worktree commits", bundle: .main), count: commits.count)
                    }
                }

                Section {
                    Toggle("Auto-commit dirty worktree files before merge/squash", isOn: $commitDirtyChanges)
                        .font(OMPFont.body)
                        .tint(palette.accent)
                        .listRowBackground(palette.card)

                    Button {
                        Task { await runWorktreeAction("merge", commit: commitDirtyChanges) }
                    } label: {
                        Label("Merge into \(wt.base ?? "base")", systemImage: "arrow.triangle.merge")
                    }
                    .disabled(session.isWorking || !store.canPerformMutatingActions)
                    .listRowBackground(palette.card)

                    Button {
                        Task { await runWorktreeAction("squash", commit: commitDirtyChanges) }
                    } label: {
                        Label("Squash merge into \(wt.base ?? "base")", systemImage: "arrow.triangle.pull")
                    }
                    .disabled(session.isWorking || !store.canPerformMutatingActions)
                    .listRowBackground(palette.card)

                    Button {
                        Task { await runWorktreeAction("rebase") }
                    } label: {
                        Label("Rebase onto \(wt.base ?? "base")", systemImage: "arrow.up.arrow.down")
                    }
                    .disabled(session.isWorking || !store.canPerformMutatingActions)
                    .listRowBackground(palette.card)

                    Button {
                        Task { await runWorktreeAction("push") }
                    } label: {
                        Label("Push branch to remote", systemImage: "icloud.and.arrow.up")
                    }
                    .disabled(session.isWorking || !store.canPerformMutatingActions)
                    .listRowBackground(palette.card)

                    Button(role: .destructive) {
                        pendingDeleteWorktree = true
                    } label: {
                        Label("Delete worktree and branch", systemImage: "trash")
                    }
                    .disabled(session.isWorking || !store.canPerformMutatingActions)
                    .listRowBackground(palette.card)
                } header: {
                    OMPSectionHeader(String(localized: "Finish worktree", bundle: .main))
                }
            } else if isLoading {
                SkeletonListPlaceholder(count: 4)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: OMPSpace.md, leading: 0, bottom: OMPSpace.md, trailing: 0))
            } else {
                OMPEmptyStateView(
                    systemImage: "arrow.triangle.branch",
                    title: String(localized: "No worktree status", bundle: .main),
                    message: String(localized: "The isolated folder's status appears here once it loads.", bundle: .main),
                    actionTitle: String(localized: "Refresh", bundle: .main)
                ) {
                    Task { await loadWorktreeStatus() }
                }
                .listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(palette.background)
        .environment(\.defaultMinListRowHeight, 44)
        .refreshable {
            await loadWorktreeStatus()
        }
    }

    // MARK: - Networking

    private func loadActiveSection() async {
        if section == .turns { errorMessage = nil }
        switch section {
        case .workingTree:
            await loadWorkingTree()
        case .turns:
            break
        case .commits:
            await loadGitLog()
        case .worktree:
            await loadWorktreeStatus()
        }
    }

    private func loadWorkingTree() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let res = try await client.fetchChangesWorktree(sessionId: session.id, base: diffBase)
            workingChanges = res
            store.cacheWorktreeDiff(res, for: session.id)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadGitLog() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            gitLog = try await client.fetchGitLog(sessionId: session.id)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadCommitDetail(sha: String) async {
        guard let client = store.activeClient else { return }
        do {
            selectedCommitDetail = try await client.fetchGitCommit(sessionId: session.id, sha: sha)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadWorktreeStatus() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            worktreeStatus = try await client.fetchWorktreeStatus(sessionId: session.id)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func runWorktreeAction(_ action: String, commit: Bool = false) async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            let res = try await client.finishWorktree(sessionId: session.id, action: action, commit: commit)
            store.notificationManager.triggerHaptic(.success)
            if res.deleted == true {
                store.showToast(isCopy ? String(localized: "Deleted the folder copy", bundle: .main) : String(localized: "Worktree deleted", bundle: .main))
                await store.forceSync()
            } else {
                store.showToast(String(localized: "Worktree \(action) completed", bundle: .main))
                await loadWorktreeStatus()
            }
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    // MARK: - Review

    private func loadReviewState() {
        let reviewStore = DiffReviewStore()
        viewedFiles = reviewStore.viewedFiles(scope: reviewScope)
        reviewNotes = reviewStore.notes(scope: reviewScope)
        expandedViewedFiles = []
    }

    private func setViewed(_ viewed: Bool, file: ToolFileDiff, signature: String) {
        viewedFiles = DiffReviewStore().setViewed(viewed, path: file.path, signature: signature, scope: reviewScope)
        expandedViewedFiles.remove(file.id)
    }

    /// Adds or edits a comment; saving an existing one empty deletes it, as on the web.
    private func saveNote(_ draft: DiffNoteDraft, text: String) {
        let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20_000))
        if let index = reviewNotes.firstIndex(where: { $0.id == draft.id }) {
            if trimmed.isEmpty { reviewNotes.remove(at: index) } else { reviewNotes[index].text = trimmed }
        } else if !trimmed.isEmpty {
            reviewNotes.append(DiffReviewNote(id: draft.id, path: draft.path, side: draft.side, line: draft.line, text: trimmed))
        }
        DiffReviewStore().saveNotes(reviewNotes, scope: reviewScope)
    }

    private func deleteNote(id: String) {
        reviewNotes.removeAll { $0.id == id }
        DiffReviewStore().saveNotes(reviewNotes, scope: reviewScope)
    }

    private func discardAllNotes() {
        reviewNotes = []
        DiffReviewStore().saveNotes([], scope: reviewScope)
    }

    /// The web's "Request changes": every comment as one message, a steer while the session runs, else a prompt. Sent
    /// comments are dropped; one added while sending stays.
    private func requestChanges() async {
        guard let client = store.activeClient, !reviewNotes.isEmpty, !isSendingReview else { return }
        let notes = reviewNotes
        let scope = reviewScope
        let live = session.status == .running || session.status == .queued
        isSendingReview = true
        defer { isSendingReview = false }
        do {
            let updated = try await client.sendSessionPrompt(
                sessionId: session.id,
                type: live ? "steer" : "prompt",
                message: DiffReviewStore.reviewMessage(notes, cwd: session.cwd)
            )
            store.integrateSession(updated, from: client)
            let sent = Set(notes.map(\.id))
            let reviewStore = DiffReviewStore()
            let remaining = reviewStore.notes(scope: scope).filter { !sent.contains($0.id) }
            reviewStore.saveNotes(remaining, scope: scope)
            if scope == reviewScope { reviewNotes = remaining }
            let sentLabel = notes.count == 1
                ? String(localized: "Sent 1 comment", bundle: .main)
                : String(localized: "Sent \(notes.count) comments", bundle: .main)
            store.showToast(live ? String(localized: "\(sentLabel) as a steer", bundle: .main) : sentLabel)
            store.notificationManager.triggerHaptic(.success)
            store.selectedSessionTab = .chat
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func opColor(_ op: String?) -> Color {
        switch op {
        case "create": return palette.green
        case "delete": return palette.red
        case "rename": return palette.amber
        default: return palette.accent
        }
    }

    private func opLabel(_ op: String?) -> String {
        switch op {
        case "create": return String(localized: "Added", bundle: .main)
        case "delete": return String(localized: "Deleted", bundle: .main)
        case "rename": return String(localized: "Renamed", bundle: .main)
        default: return String(localized: "Modified", bundle: .main)
        }
    }

    private func diffRowTextColor(_ kind: DiffRowKind) -> Color {
        switch kind {
        case .add: return palette.diffAddText
        case .delete: return palette.diffDeleteText
        case .hunkHeader: return palette.cyan
        case .note: return palette.amber
        case .context: return palette.foreground
        }
    }

    private func diffRowBgColor(_ kind: DiffRowKind) -> Color {
        switch kind {
        case .add: return palette.diffAddBackground
        case .delete: return palette.diffDeleteBackground
        case .hunkHeader: return palette.raised
        default: return .clear
        }
    }

    private func relativeDisplayPath(_ fullPath: String, cwd: String) -> String {
        let normCwd = cwd.hasSuffix("/") || cwd.hasSuffix("\\") ? cwd : cwd + "/"
        if fullPath.hasPrefix(normCwd) {
            return String(fullPath.dropFirst(normCwd.count))
        }
        return fullPath
    }
}

/// A comment being added or edited on one diff line.
private struct DiffNoteDraft: Identifiable {
    /// The edited comment's id, or the id a new one will get.
    let id: String
    let path: String
    let side: DiffSide
    let line: Int
    /// The commented line's text, shown above the editor for a new comment.
    let quote: String?
    let text: String
    let isNew: Bool

    init(path: String, anchor: DiffLineAnchor, quote: String) {
        id = UUID().uuidString
        self.path = path
        side = anchor.side
        line = anchor.line
        self.quote = quote
        text = ""
        isNew = true
    }

    init(editing note: DiffReviewNote) {
        id = note.id
        path = note.path
        side = note.side
        line = note.line
        quote = nil
        text = note.text
        isNew = false
    }
}

private struct DiffNoteEditorSheet: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let draft: DiffNoteDraft
    let displayPath: String
    let onSave: (String) -> Void
    /// Offered for an existing comment only.
    let onDelete: () -> Void

    @State private var text: String
    @FocusState private var isFocused: Bool

    init(draft: DiffNoteDraft, displayPath: String, onSave: @escaping (String) -> Void, onDelete: @escaping () -> Void) {
        self.draft = draft
        self.displayPath = displayPath
        self.onSave = onSave
        self.onDelete = onDelete
        _text = State(initialValue: draft.text)
    }

    private var isEmpty: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: OMPSpace.md) {
                Text(draft.side == .old ? "\(displayPath):\(draft.line) (removed line)" : "\(displayPath):\(draft.line)")
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.muted)
                    .lineLimit(2)
                    .truncationMode(.middle)

                if let quote = draft.quote {
                    Text(verbatim: quote.isEmpty ? " " : quote)
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(draft.side == .old ? palette.diffDeleteText : palette.foreground)
                        .lineLimit(3)
                        .padding(OMPSpace.sm)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                }

                TextEditor(text: $text)
                    .focused($isFocused)
                    .font(OMPFont.body)
                    .scrollContentBackground(.hidden)
                    .padding(OMPSpace.xs)
                    .frame(minHeight: 140)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))
                    .accessibilityLabel("Comment on line \(draft.line)")

                if !draft.isNew {
                    Button(role: .destructive) {
                        onDelete()
                        dismiss()
                    } label: {
                        Label("Delete comment", systemImage: "trash")
                            .font(OMPFont.body.weight(.semibold))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                }
            }
            .padding(OMPSpace.lg)
            .frame(maxHeight: .infinity, alignment: .top)
            .background(palette.background)
            .navigationTitle(draft.isNew ? "Add comment" : "Edit comment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(draft.isNew ? "Add" : "Save") {
                        onSave(text)
                        dismiss()
                    }
                    .disabled(draft.isNew && isEmpty)
                }
            }
            .onAppear { isFocused = true }
        }
        .presentationDetents([.medium, .large])
    }
}
