import SwiftUI

// MARK: - Disk Space & Worktrees Storage Admin

public struct StorageAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    @State private var storage: StorageResponse?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var pollTask: Task<Void, Never>?
    @State private var pendingUnsafeRemoval: (sessionID: String?, orphanDir: String?, reason: String)?
    @State private var confirmClearAttachments = false
    @State private var confirmRemoveArchived = false

    public init(store: AppStore) {
        self.store = store
    }

    public var body: some View {
        List {
            if let err = errorMessage ?? (storage?.error?.isEmpty == false ? storage?.error : nil) {
                Section {
                    Text(err).font(.caption).foregroundStyle(palette.red)
                }
            }

            if let job = storage?.job {
                Section {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Running \(job.kind ?? "scan")…")
                                .font(.caption.weight(.semibold))
                            if let total = job.total, total > 0, let done = job.done {
                                Text("\(done) / \(total) items checked")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                            }
                        }
                    }
                    .listRowBackground(palette.amberSoft)
                }
            }

            if storage?.job == nil, let results = storage?.results, !results.isEmpty {
                let outcome = StorageOutcome(kind: storage?.resultsOf, results: results)
                Section {
                    Text(outcome.summary)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(!outcome.failed.isEmpty ? palette.red : outcome.done.isEmpty ? palette.amber : palette.foreground)
                        .listRowBackground(palette.card)
                    if !outcome.kept.isEmpty {
                        Text("\(outcome.kept.count == 1 ? "This one has" : "These have") work that is not in the project yet. Open the session to merge, apply or commit what you want to keep, then remove it, or remove it anyway.")
                            .font(.caption)
                            .foregroundStyle(palette.muted)
                            .listRowBackground(palette.card)
                    }
                    ForEach(outcome.kept) { r in
                        itemRow(
                            title: r.title ?? r.key ?? "",
                            why: "Would lose " + (r.lost ?? []).joined(separator: " and "),
                            bytes: r.bytes,
                            sessionID: r.orphan == true ? nil : r.key,
                            whyColor: palette.amber
                        ) {
                            pendingUnsafeRemoval = (
                                r.orphan == true ? nil : r.key,
                                r.orphan == true ? r.key : nil,
                                forceMessage(lost: r.lost ?? [], copy: r.copy == true, branch: r.branch, orphan: r.orphan == true, bytes: r.bytes)
                            )
                        }
                    }
                    ForEach(outcome.failed) { r in
                        itemRow(title: r.title ?? r.key ?? "", why: r.error ?? "Failed", bytes: nil, sessionID: nil, whyColor: palette.red, force: nil)
                    }
                } header: {
                    Text(storage?.resultsOf == "clean" ? "Last Cleanup" : "Last Removal")
                }
            }

            Section {
                Button {
                    Task { await startScan() }
                } label: {
                    Label(storage?.job != nil ? "Scanning…" : "Scan Disk Space & Worktrees", systemImage: "internaldrive")
                        .fontWeight(.semibold)
                }
                .disabled(!store.canPerformMutatingActions || storage?.job != nil)
                .listRowBackground(palette.card)

                if let scanned = storage?.scannedAt {
                    Text("Last scanned \(CompanionFormatters.relativeDate(scanned))")
                        .font(.caption2)
                        .foregroundStyle(palette.muted)
                        .listRowBackground(palette.card)
                }
            }

            if let s = storage, s.scannedAt != nil {
                let archived = s.worktrees.filter { $0.archived == true }
                let go = archived.filter { $0.safe == true }
                let keep = archived.filter { $0.safe != true }
                let unscanned = s.unscanned ?? []
                if !archived.isEmpty || !unscanned.isEmpty {
                    Section {
                        Button(role: .destructive) {
                            confirmRemoveArchived = true
                        } label: {
                            Label("Remove All Archived (\(go.count + unscanned.count), \(formatBytes(go.reduce(0) { $0 + ($1.bytes ?? 0) }))\(unscanned.isEmpty ? "" : " + unmeasured"))", systemImage: "trash")
                        }
                        .disabled(!store.canPerformMutatingActions || s.job != nil || go.count + unscanned.count == 0)
                        .listRowBackground(palette.card)
                        // Kept, with why: the same reasons the companion gives when it skips them. Hidden while the
                        // last removal's kept list (above) shows them.
                        if !s.results.contains(where: { $0.skipped == true }) {
                            ForEach(keep) { wt in
                                itemRow(
                                    title: wt.title ?? wt.branch ?? wt.id,
                                    why: keepReason(wt),
                                    bytes: wt.bytes,
                                    sessionID: wt.id,
                                    whyColor: palette.amber,
                                    force: wt.busy != true && wt.error == nil && !(wt.lost ?? []).isEmpty ? .some({
                                        pendingUnsafeRemoval = (wt.id, nil, forceMessage(lost: wt.lost ?? [], copy: wt.mode == "copy", branch: wt.branch, orphan: false, bytes: wt.bytes))
                                    }) : nil
                                )
                            }
                        }
                    } header: {
                        Text("Archived Worktrees")
                    } footer: {
                        Text("Removes only archived worktrees that lose nothing: nothing uncommitted and every commit in the project's branch (a folder copy: every change applied).\(keep.isEmpty ? "" : " \(keep.count) kept, each with why.")\(unscanned.isEmpty ? "" : " \(unscanned.count) archived since the last scan: checked when removing and kept if removing would lose work.")")
                    }
                }
            }

            if let worktrees = storage?.worktrees, !worktrees.isEmpty {
                Section("Session Worktrees & Folder Copies (\(worktrees.count))") {
                    ForEach(worktrees) { wt in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(wt.title ?? wt.branch ?? wt.id)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(palette.foreground)
                                Spacer()
                                if let bytes = wt.bytes {
                                    Text(formatBytes(bytes))
                                        .font(.caption.monospacedDigit().weight(.semibold))
                                        .foregroundStyle(palette.accent)
                                }
                            }
                            HStack(spacing: 6) {
                                if wt.mode == "copy" {
                                    Text("folder copy")
                                        .font(.caption2.weight(.semibold))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 1)
                                        .background(palette.amberSoft, in: Capsule())
                                        .foregroundStyle(palette.amber)
                                        .accessibilityLabel(Text("Folder copy of \(wt.copyOf ?? "the project folder")"))
                                }
                                if let branch = wt.branch {
                                    Text(branch)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(palette.muted)
                                }
                            }
                            HStack(spacing: 8) {
                                if wt.safe == true {
                                    Text("Safe to remove")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(palette.green)
                                } else {
                                    Text(wt.mode == "copy"
                                         ? "Not applied: \(wt.dirty ?? 0)\((wt.conflicts ?? 0) > 0 ? " · Conflicts: \(wt.conflicts ?? 0)" : "")"
                                         : "Dirty: \(wt.dirty ?? 0) · Ahead: \(wt.ahead ?? 0)")
                                        .font(.caption2)
                                        .foregroundStyle(palette.amber)
                                }
                                if let linked = wt.linked, linked > 0 {
                                    Text("(\(formatBytes(linked)) hardlinked)")
                                        .font(.caption2)
                                        .foregroundStyle(palette.muted)
                                }
                            }
                            if let problem = wt.problem ?? wt.error {
                                Text(problem)
                                    .font(.caption2)
                                    .foregroundStyle(palette.red)
                            }
                            HStack(spacing: 12) {
                                Button("Clean Ignored") {
                                    Task { await cleanSession(wt.id) }
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.bordered)
                                .disabled(!store.canPerformMutatingActions || wt.busy == true || storage?.job != nil || wt.mode == "copy")

                                Button(wt.mode == "copy" ? "Remove Copy" : "Remove Worktree", role: .destructive) {
                                    if wt.safe == true {
                                        Task { await remove(sessions: [wt.id], confirm: false) }
                                    } else {
                                        pendingUnsafeRemoval = (wt.id, nil, forceMessage(lost: wt.lost ?? [], copy: wt.mode == "copy", branch: wt.branch, orphan: false, bytes: wt.bytes))
                                    }
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.bordered)
                                .disabled(!store.canPerformMutatingActions || wt.busy == true || storage?.job != nil)
                            }
                        }
                        .padding(.vertical, 3)
                        .listRowBackground(palette.card)
                    }
                }
            }

            if let orphans = storage?.orphans, !orphans.isEmpty {
                Section("Orphan Worktree Folders (\(orphans.count))") {
                    ForEach(orphans) { orphan in
                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Text(orphan.name ?? URL(fileURLWithPath: orphan.dir).lastPathComponent)
                                    .font(.subheadline.weight(.semibold))
                                Spacer()
                                if let bytes = orphan.bytes {
                                    Text(formatBytes(bytes))
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(palette.amber)
                                }
                            }
                            Text(orphan.dir)
                                .font(.caption2.monospaced())
                                .foregroundStyle(palette.muted)
                                .lineLimit(2)
                            Button("Remove Orphan Folder", role: .destructive) {
                                if (orphan.dirty ?? 0) > 0 {
                                    let n = orphan.dirty ?? 0
                                    pendingUnsafeRemoval = (nil, orphan.dir, forceMessage(lost: ["\(n) uncommitted \(n == 1 ? "change" : "changes")"], copy: false, branch: nil, orphan: true, bytes: orphan.bytes))
                                } else {
                                    Task { await remove(orphans: [orphan.dir], confirm: false) }
                                }
                            }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.bordered)
                            .disabled(!store.canPerformMutatingActions || storage?.job != nil)
                        }
                        .padding(.vertical, 3)
                        .listRowBackground(palette.card)
                    }
                }
            }

            if let locations = storage?.locations, !locations.isEmpty {
                Section("OMP & Companion Locations") {
                    ForEach(locations) { loc in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(loc.label)
                                    .font(.subheadline)
                                if let path = loc.path {
                                    Text(path)
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                }
                            }
                            Spacer()
                            Text(loc.missing == true ? "Empty" : formatBytes(loc.bytes ?? 0))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(palette.muted)
                            if loc.clearable == true {
                                Button("Clear", role: .destructive) {
                                    confirmClearAttachments = true
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.bordered)
                                .disabled(!store.canPerformMutatingActions || storage?.job != nil || loc.missing == true || (loc.bytes ?? 0) == 0)
                                .accessibilityLabel("Clear all PDF and video attachments")
                            }
                        }
                        .listRowBackground(palette.card)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(palette.background)
        .navigationTitle("Disk Space & Worktrees")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await loadStorage()
            pollTask = Task {
                while !Task.isCancelled {
                    let delayNs: UInt64 = storage?.job != nil ? 1_200_000_000 : 6_000_000_000
                    try? await Task.sleep(nanoseconds: delayNs)
                    guard !Task.isCancelled else { break }
                    if storage?.job != nil {
                        await loadStorage()
                    }
                }
            }
        }
        .onDisappear {
            pollTask?.cancel()
            pollTask = nil
        }
        .alert("Remove Anyway?", isPresented: Binding(
            get: { pendingUnsafeRemoval != nil },
            set: { if !$0 { pendingUnsafeRemoval = nil } }
        )) {
            Button("Remove Anyway", role: .destructive) {
                if let p = pendingUnsafeRemoval {
                    Task {
                        await remove(
                            sessions: p.sessionID.map { [$0] } ?? [],
                            orphans: p.orphanDir.map { [$0] } ?? [],
                            confirm: true
                        )
                    }
                }
                pendingUnsafeRemoval = nil
            }
            Button("Cancel", role: .cancel) { pendingUnsafeRemoval = nil }
        } message: {
            Text(pendingUnsafeRemoval?.reason ?? "")
        }
        .alert("Delete Every Stored Attachment?", isPresented: $confirmClearAttachments) {
            Button("Delete Attachments", role: .destructive) {
                Task { await clearAttachments() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            let size = storage?.locations.first(where: { $0.clearable == true })?.bytes ?? 0
            Text(size > 0
                ? "Deletes every PDF and video sent from the dashboard (\(formatBytes(size))). Messages keep their PDF chips and video lines, but the files can no longer be opened, and OMP can no longer read them when a message is retried. Attachments waiting in a queued message are kept."
                : "Deletes every PDF and video sent from the dashboard. Messages keep their PDF chips and video lines, but the files can no longer be opened, and OMP can no longer read them when a message is retried. Attachments waiting in a queued message are kept.")
        }
        .alert("Remove All Archived Worktrees?", isPresented: $confirmRemoveArchived) {
            Button("Remove", role: .destructive) {
                Task { await remove(archived: true) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(removeArchivedMessage())
        }
    }

    private func loadStorage() async {
        guard let client = store.activeClient else { return }
        if storage == nil { isLoading = true }
        defer { isLoading = false }
        do {
            let was = storage?.job
            let next = try await client.fetchStorage()
            storage = next
            errorMessage = nil
            // A removal or cleanup just finished: say what went, what was kept and what failed, honestly.
            if let was, was.kind != "scan", next.job == nil {
                let outcome = StorageOutcome(kind: next.resultsOf, results: next.results)
                store.showToast(outcome.summary, isError: !outcome.failed.isEmpty)
                if !outcome.done.isEmpty { await store.forceSync() }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func startScan() async {
        guard let client = store.activeClient else { return }
        do {
            storage = try await client.scanStorage()
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func cleanSession(_ id: String) async {
        guard let client = store.activeClient else { return }
        do {
            storage = try await client.cleanWorktrees(sessions: [id])
            store.showToast(String(localized: "Cleaning ignored files in worktree", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func remove(sessions: [String] = [], orphans: [String] = [], archived: Bool = false, confirm: Bool = false) async {
        guard let client = store.activeClient else { return }
        do {
            storage = try await client.removeWorktrees(sessions: sessions, orphans: orphans, archived: archived, confirm: confirm)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    /// Why Remove All Archived keeps a scanned archived worktree.
    private func keepReason(_ wt: StorageWorktree) -> String {
        if wt.busy == true { return "OMP is working in it" }
        if let error = wt.error { return error }
        if let lost = wt.lost, !lost.isEmpty { return "Would lose " + lost.joined(separator: " and ") }
        return wt.problem ?? "Not safe to remove"
    }

    /// The Remove Anyway confirm: exactly what removing it loses.
    private func forceMessage(lost: [String], copy: Bool, branch: String?, orphan: Bool, bytes: Int64?) -> String {
        let size = bytes.map { " (\(formatBytes($0)))" } ?? ""
        let loses = lost.isEmpty ? "any work in it that could not be read" : lost.joined(separator: " and ")
        if orphan { return "Deletes the folder\(size) and loses \(loses). Its branch stays." }
        let what = copy ? "its folder copy\(size)" : "its worktree folder\(size) and branch \(branch ?? "")"
        return "Deletes \(what) and loses \(loses).\(copy ? " The project folder is not touched." : " Commits survive only if they were pushed somewhere else.") The session leaves the panel; its transcript stays in OMP history."
    }

    private func removeArchivedMessage() -> String {
        guard let s = storage else { return "" }
        let archived = s.worktrees.filter { $0.archived == true }
        let go = archived.filter { $0.safe == true }
        let keep = archived.filter { $0.safe != true }
        let unscanned = s.unscanned ?? []
        let n = go.count + unscanned.count
        var parts = ["Removes \(n) archived \(n == 1 ? "worktree" : "worktrees") and \(n == 1 ? "its" : "their") omp-web/ branch\(n == 1 ? "" : "es")\(go.isEmpty ? "" : ", freeing \(formatBytes(go.reduce(0) { $0 + ($1.bytes ?? 0) }))")."]
        if !go.isEmpty { parts.append("\(go.count == n ? (n == 1 ? "It has" : "Each has") : "\(go.count) of them have") nothing uncommitted and every commit already in its project's branch.") }
        if !unscanned.isEmpty { parts.append("\(unscanned.count) archived since the last scan: each is checked first and kept if removing it would lose work.") }
        if !keep.isEmpty {
            let lines = keep.prefix(8).map { "• \($0.title ?? $0.id): \(keepReason($0))" } + (keep.count > 8 ? ["• and \(keep.count - 8) more"] : [])
            parts.append("Kept (\(keep.count)):\n" + lines.joined(separator: "\n"))
        }
        return parts.joined(separator: "\n\n")
    }

    /// A kept or failed item: title on its own line, why under it, then Open Session and Remove Anyway.
    @ViewBuilder
    private func itemRow(title: String, why: String, bytes: Int64?, sessionID: String?, whyColor: Color, force: (() -> Void)?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(palette.foreground)
            Text(why + (bytes.map { " · \(formatBytes($0))" } ?? ""))
                .font(.caption)
                .foregroundStyle(whyColor)
            if sessionID != nil || force != nil {
                HStack(spacing: 12) {
                    if let sessionID {
                        Button("Open Session") {
                            store.isSettingsPresented = false
                            Task { await store.selectSession(sessionID, tab: .chat) }
                        }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.bordered)
                    }
                    if let force {
                        Button("Remove Anyway…", role: .destructive, action: force)
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.bordered)
                            .disabled(!store.canPerformMutatingActions || storage?.job != nil)
                    }
                }
            }
        }
        .padding(.vertical, 3)
        .listRowBackground(palette.card)
    }

    private func clearAttachments() async {
        guard let client = store.activeClient else { return }
        do {
            let result = try await client.clearAttachments()
            storage = result
            if let cleared = result.cleared {
                store.showToast(cleared.count == 1
                    ? String(localized: "Cleared 1 attachment · freed \(formatBytes(cleared.freed))", bundle: .main)
                    : String(localized: "Cleared \(cleared.count) attachments · freed \(formatBytes(cleared.freed))", bundle: .main))
            }
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func formatBytes(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// The last removal or cleanup as one line, as the web pane says it: what went and what it freed (unmeasured ones
/// counted apart), how many were kept because removing them would lose work, and how many failed.
struct StorageOutcome {
    let done: [StorageActionResult]
    let kept: [StorageActionResult]
    let failed: [StorageActionResult]
    let summary: String

    init(kind: String?, results: [StorageActionResult]) {
        done = results.filter { $0.ok == true }
        kept = results.filter { $0.skipped == true }
        failed = results.filter { $0.ok != true && $0.skipped != true }
        let clean = kind == "clean"
        let folders = !results.isEmpty && results.allSatisfy { $0.orphan == true }
        let noun = done.count == 1 ? (folders ? "folder" : "worktree") : (folders ? "folders" : "worktrees")
        let measured = done.compactMap(\.freed)
        let unmeasured = done.count - measured.count
        var head = done.isEmpty ? (clean ? "Nothing cleaned" : "Nothing removed") : "\(clean ? "Cleaned" : "Removed") \(done.count) \(noun)"
        if !measured.isEmpty { head += " · freed " + ByteCountFormatter.string(fromByteCount: measured.reduce(0, +), countStyle: .file) }
        if !done.isEmpty && unmeasured > 0 { head += " (\(unmeasured) not measured)" }
        var parts = [head]
        if !kept.isEmpty { parts.append("\(kept.count) kept: removing \(kept.count == 1 ? "it" : "them") would lose work") }
        if !failed.isEmpty { parts.append("\(failed.count) failed") }
        summary = parts.joined(separator: " · ")
    }
}
