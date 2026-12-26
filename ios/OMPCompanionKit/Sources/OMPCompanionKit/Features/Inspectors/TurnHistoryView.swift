import SwiftUI

/// Independent of the Git diff. The companion checks all selected paths again on every confirmation.
struct TurnHistoryView: View {
    @Bindable var store: AppStore
    let sessionID: String

    @State private var turns: [TurnSnapshot] = []
    @State private var busy = false
    @State private var failure: String?
    @State private var pending: TurnChange?

    private var blocked: Bool {
        busy || !store.canPerformMutatingActions || store.selectedSession?.isWorking != false
    }

    var body: some View {
        List {
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.red)
            }
            if busy { ProgressView() }
            if turns.isEmpty && !busy && failure == nil {
                ContentUnavailableView("No recorded turns", systemImage: "clock.arrow.circlepath",
                                       description: Text("File changes will appear here after a turn."))
            }
            ForEach(turns) { turn in
                Section {
                    if let warning = turn.warning {
                        Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    }
                    ForEach(turn.files, id: \.path) { file in
                        HStack {
                            if file.conflict {
                                Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                                    .accessibilityLabel("Changed after the turn")
                            }
                            Text(verbatim: file.path).font(.system(.footnote, design: .monospaced))
                            Spacer()
                            Button(file.undone ? "Redo" : "Undo") {
                                pending = TurnChange(turn: turn.id, undo: !file.undone, paths: [file.path])
                            }.disabled(blocked)
                        }
                    }
                    ForEach([true, false], id: \.self) { undo in
                        let paths = turn.paths(undo: undo)
                        if paths.count > 1 {
                            Button(undo ? "Undo \(paths.count) files" : "Redo \(paths.count) files") {
                                pending = TurnChange(turn: turn.id, undo: undo, paths: paths)
                            }.disabled(blocked)
                        }
                    }
                    if !turn.excluded.isEmpty {
                        DisclosureGroup("Ignored or excluded (\(turn.excluded.count))") {
                            ForEach(turn.excluded, id: \.self) { file in
                                Text(verbatim: file).font(.system(.caption, design: .monospaced))
                            }
                        }
                    }
                } header: {
                    Text(verbatim: turn.at)
                }
            }
        }
        .task(id: sessionID) { await load() }
        .refreshable { await load() }
        .sheet(item: $pending) { change in
            NavigationStack {
                List {
                    if !change.conflicts.isEmpty {
                        Section("These files changed again. Overwrite the newer edits?") {
                            ForEach(change.conflicts, id: \.self) { Text(verbatim: $0).foregroundStyle(.red) }
                        }
                    }
                    Section(change.undo ? "Restore the versions before this turn" : "Restore the versions after this turn") {
                        ForEach(change.paths, id: \.self) { Text(verbatim: $0).textSelection(.enabled) }
                    }
                    Button(role: .destructive) {
                        pending = nil
                        Task { await apply(change) }
                    } label: {
                        Text(change.conflicts.isEmpty ? (change.undo ? "Undo changes" : "Redo changes") : "Overwrite and continue")
                    }
                    .disabled(blocked)
                }
                .navigationTitle(change.conflicts.isEmpty ? "Confirm changes" : "File conflicts")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { pending = nil } }
                }
            }
        }
    }

    @MainActor private func load() async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let list = try await client.turnSnapshots(for: sessionID)
            guard !Task.isCancelled, client.host.id == store.activeHostID else { return }
            turns = list
            failure = nil
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }

    @MainActor private func apply(_ change: TurnChange) async {
        guard !blocked, let client = store.activeClient, store.selectedSessionID == sessionID else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.changeTurn(change, sessionID: sessionID)
            guard client.host.id == store.activeHostID, store.selectedSessionID == sessionID else { return }
            if result.ok {
                store.showToast(change.undo ? "Changes undone." : "Changes restored.")
                turns = try await client.turnSnapshots(for: sessionID)
            } else if let conflicts = result.conflicts, !conflicts.isEmpty, let confirmation = result.confirmation {
                pending = TurnChange(turn: change.turn, undo: change.undo, paths: change.paths,
                                     conflicts: conflicts, confirmation: confirmation)
            } else {
                failure = "No changes were applied. Refresh the turn and try again."
                return
            }
            failure = nil
        } catch {
            failure = error.localizedDescription
        }
    }
}
