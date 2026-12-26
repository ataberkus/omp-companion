import SwiftUI

struct WorktreeStatusBar: View {
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var showingSetup = false

    var body: some View {
        if let setup = session.setup, setup.status != "skipped" {
            Button { showingSetup = true } label: {
                HStack {
                    Label("Setup \(setup.status)", systemImage: setup.status == "failed" ? "exclamationmark.triangle" : "hammer")
                    Spacer()
                    if let start = setup.portStart, let end = setup.portEnd, start > 0 {
                        Text("Ports \(String(start))–\(String(end))")
                    }
                    Image(systemName: "chevron.right")
                }
            }
            .font(.subheadline)
            .padding(.horizontal).frame(minHeight: 44)
            .disabled(!store.canPerformMutatingActions)
            .sheet(isPresented: $showingSetup) {
                SetupDetailView(store: store, sessionID: session.id)
            }
        }
        if let pr = session.pr, let number = pr.number {
            Button {
                store.openCopyFinishFor = session.id
                store.selectedSessionTab = .changes
            } label: {
                Label("PR #\(String(number)) · \(pr.summary)", systemImage: "arrow.triangle.pull")
                    .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.subheadline)
            .padding(.horizontal).frame(minHeight: 44)
        }
    }
}

private struct SetupDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: AppStore
    let sessionID: String
    @State private var setup: SetupStatus?
    @State private var failure: String?
    @State private var busy = false
    @State private var confirmContinue = false

    var body: some View {
        NavigationStack {
            List {
                if let setup {
                    LabeledContent("Status", value: setup.status)
                    if let error = setup.error {
                        Text(verbatim: error).foregroundStyle(.red)
                    }
                    if let output = setup.output, !output.isEmpty {
                        Text(verbatim: output).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                    }
                    if setup.status == "failed" {
                        Section {
                            Button("Retry setup") { Task { await perform("retry") } }
                            Button("Continue anyway", role: .destructive) { confirmContinue = true }
                        }.disabled(busy || !store.canPerformMutatingActions)
                    }
                }
                if busy { ProgressView() }
                if let failure { Text(failure).foregroundStyle(.red) }
                Button("Refresh") { Task { await perform("status") } }.disabled(busy)
            }
            .navigationTitle("Worktree setup")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .confirmationDialog("Send the waiting message without completing setup?", isPresented: $confirmContinue,
                                titleVisibility: .visible) {
                Button("Continue anyway", role: .destructive) { Task { await perform("continue") } }
            }
            .task(id: store.selectedSession?.setup?.status) { await perform("status") }
        }
    }

    @MainActor private func perform(_ action: String) async {
        guard !busy, store.canPerformMutatingActions, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            setup = try await client.worktreeSetup(id: sessionID, action: action)
            failure = nil
            if action != "status" { await store.forceSync() }
        } catch {
            failure = error.localizedDescription
        }
    }
}
