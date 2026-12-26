import SwiftUI

struct EngineComparison: Decodable, Sendable {
    struct Entry: Decodable, Identifiable, Sendable {
        struct File: Decodable, Sendable {
            let path: String
            let diff: String
        }
        let id: String
        let engine: String
        let status: String
        let error: String?
        let elapsedMs: Double
        let cost: Double?
        let files: [File]
        let removed: Bool?
    }

    let id: String
    let winner: String?
    let entries: [Entry]
}

struct EngineReview: Decodable, Sendable {
    let id: String
    let engine: String
    let status: String
    let text: String
    let error: String?
}

struct QuotaPending: Codable, Hashable, Sendable {
    let engine: String
    let lastId: String
}

struct QuotaHandoff: Codable, Hashable, Sendable {
    let engine: String
    let allowMetered: Bool
}

private let workflowEngines = ["omp", ClaudeCode.engine, CodexCLI.engine, AntigravityCLI.engine]
private func engineName(_ id: String) -> String {
    switch id {
    case "omp": return "OMP"
    case ClaudeCode.engine: return "Claude Code"
    case CodexCLI.engine: return "Codex"
    case AntigravityCLI.engine: return "Antigravity"
    default: return id
    }
}

struct SessionWorkflowView: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var tab = "Compare"

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Workflow", selection: $tab) {
                    ForEach(["Compare", "Review", "Handoff", "Tasks"], id: \.self) { Text($0).tag($0) }
                }.pickerStyle(.segmented).padding()
                switch tab {
                case "Compare": ComparisonView(store: store, session: session)
                case "Review": EngineReviewView(store: store, session: session)
                case "Handoff": HandoffView(store: store, session: session)
                default: AutomationView(store: store, sessionID: session.id)
                }
            }
            .navigationTitle("Engines and tasks")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
    }
}

private struct ComparisonView: View {
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var task = ""
    @State private var selected: Set<String> = []
    @State private var result: EngineComparison?
    @State private var busy = false
    @State private var failure: String?
    @State private var winner: EngineComparison.Entry?

    var body: some View {
        List {
            Section {
                TextField("Task to run in isolated folders", text: $task, axis: .vertical).lineLimit(2...8)
                ForEach(workflowEngines, id: \.self) { id in
                    Toggle(engineName(id), isOn: Binding(
                        get: { selected.contains(id) },
                        set: { checked in
                            if checked { selected.insert(id) } else { selected.remove(id) }
                        }
                    ))
                }
                Button("Run comparison") { Task { await request("start") } }
                    .disabled(selected.count < 2 || task.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                              busy || !store.canPerformMutatingActions)
            } footer: {
                Text("Each engine runs separately and can incur its own charges.")
            }
            if let failure { Text(verbatim: failure).foregroundStyle(.red) }
            if busy { ProgressView() }
            if let result, !result.entries.isEmpty {
                Section("Results") {
                    ScrollView(.horizontal) {
                        HStack(alignment: .top, spacing: 14) {
                            ForEach(result.entries, id: \.engine) { entry in
                                column(entry, chosen: result.winner == entry.id)
                            }
                        }
                    }
                }
            }
        }
        .task {
            await request("status")
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                guard !Task.isCancelled else { return }
                if !busy && result?.entries.isEmpty == false { await request("status") }
            }
        }
        .refreshable { await request("status") }
        .confirmationDialog("Keep this result and delete the other isolated folders?",
                            isPresented: Binding(get: { winner != nil }, set: { if !$0 { winner = nil } }),
                            titleVisibility: .visible, presenting: winner) { entry in
            Button("Keep \(engineName(entry.engine)) and clean up", role: .destructive) {
                Task { await request("choose", winnerID: entry.id) }
            }
        } message: { _ in
            Text("Review the other diffs before deleting them. This does not merge the winner.")
        }
    }

    private func column(_ entry: EngineComparison.Entry, chosen: Bool) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(engineName(entry.engine)).font(.headline)
            Text(entry.removed == true ? "Removed" : entry.status)
            Text("\((entry.elapsedMs / 1000).formatted(.number.precision(.fractionLength(1)))) s")
            Text(entry.cost?.formatted(.currency(code: "USD").precision(.fractionLength(2...5))) ?? "Cost unavailable")
            if let error = entry.error { Text(verbatim: error).foregroundStyle(.red) }
            ForEach(entry.files, id: \.path) { file in
                DisclosureGroup(file.path) {
                    Text(verbatim: file.diff)
                        .font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                }
            }
            if chosen {
                Label("Selected", systemImage: "checkmark")
            } else if entry.removed != true {
                Button("Keep this result…") { winner = entry }
                    .buttonStyle(.bordered)
                    .disabled(busy || !store.canPerformMutatingActions || ["running", "queued"].contains(entry.status))
            }
        }.frame(width: 245, alignment: .leading)
    }

    @MainActor private func request(_ action: String, winnerID: String? = nil) async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let comparison: EngineComparison
            if let winnerID {
                comparison = try await client.post("/api/compare/choose", jsonObject: [
                    "session": session.id, "winner": winnerID, "cleanup": true
                ], timeout: 120)
            } else if action == "start" {
                comparison = try await client.post("/api/compare", jsonObject: [
                    "session": session.id, "engines": selected.sorted(), "task": task
                ], timeout: 120)
            } else {
                comparison = try await client.get("/api/compare", query: [URLQueryItem(name: "session", value: session.id)])
            }
            guard !Task.isCancelled, client.host.id == store.activeHostID else { return }
            result = comparison
            failure = nil
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}

private struct EngineReviewView: View {
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var selected = ""
    @State private var result: EngineReview?
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        Form {
            Section("Read-only reviewer") {
                Picker("Engine", selection: $selected) {
                    Text("Choose").tag("")
                    ForEach(workflowEngines.filter { $0 != (session.engine ?? "omp") }, id: \.self) {
                        Text(engineName($0)).tag($0)
                    }
                }
                Button("Review changes") { Task { await request("start") } }
                    .disabled(selected.isEmpty || busy || !store.canPerformMutatingActions || result?.status == "running")
            }
            if busy { ProgressView() }
            if let failure { Text(verbatim: failure).foregroundStyle(.red) }
            if let result, result.status != "idle" {
                Section(engineName(result.engine)) {
                    Text(result.status)
                    if let error = result.error { Text(verbatim: error).foregroundStyle(.red) }
                    if !result.text.isEmpty { Text(verbatim: result.text).textSelection(.enabled) }
                    if result.status == "done" {
                        Button("Request changes in session") { Task { await request("changes") } }
                            .disabled(busy || !store.canPerformMutatingActions)
                    }
                }
            }
        }
        .refreshable { await request("status") }
        .task {
            await request("status")
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                if !Task.isCancelled, result?.status == "running" { await request("status") }
            }
        }
    }

    @MainActor private func request(_ action: String) async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let review: EngineReview
            if action == "changes", let result {
                review = try await client.post("/api/review/changes", jsonObject: ["session": session.id, "reviewId": result.id])
            } else if action == "start" {
                review = try await client.post("/api/review", jsonObject: ["session": session.id, "engine": selected], timeout: 120)
            } else {
                review = try await client.get("/api/review", query: [URLQueryItem(name: "session", value: session.id)])
            }
            guard !Task.isCancelled, client.host.id == store.activeHostID else { return }
            result = review
            failure = nil
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}

private struct HandoffView: View {
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var target = ""
    @State private var metered = false
    @State private var busy = false
    @State private var note: String?
    @State private var approving = false

    var body: some View {
        Form {
            if let pending = session.quotaPending {
                Section("Waiting for approval") {
                    Text("Continue the interrupted task in \(engineName(pending.engine)) using recent messages? This can incur charges.")
                    Button("Review possible charges…") { approving = true }
                        .disabled(busy || !store.canPerformMutatingActions)
                        .confirmationDialog("Allow possible charges and continue?", isPresented: $approving,
                                            titleVisibility: .visible) {
                            Button("Approve and continue", role: .destructive) {
                                Task { await save(pending: pending) }
                            }
                        }
                }
            }
            Section {
                Picker("When quota runs out", selection: $target) {
                    Text("Off").tag("")
                    ForEach(workflowEngines.filter { $0 != (session.engine ?? "omp") }, id: \.self) {
                        Text(engineName($0)).tag($0)
                    }
                }
                if !target.isEmpty {
                    Toggle("Allow metered or unknown costs", isOn: $metered)
                }
            } footer: {
                Text("Handoffs appear in chat. Only enable metered use if you accept possible charges on the target engine.")
            }
            Button("Save handoff") { Task { await save() } }
                .disabled(busy || !store.canPerformMutatingActions)
            if let note { Text(note) }
        }
        .onAppear {
            target = session.quotaHandoff?.engine ?? ""
            metered = session.quotaHandoff?.allowMetered == true
        }
        .onChange(of: target) { _, next in
            if next != session.quotaHandoff?.engine { metered = false }
        }
    }

    @MainActor private func save(pending: QuotaPending? = nil) async {
        guard let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            if let pending {
                _ = try await client.postRaw("/api/quota-handoff", jsonObject: [
                    "session": session.id, "engine": pending.engine, "approve": true, "lastId": pending.lastId
                ])
                note = "Transfer approved."
            } else {
                _ = try await client.postRaw("/api/quota-handoff", jsonObject: [
                    "session": session.id, "engine": target, "allowMetered": !target.isEmpty && metered
                ])
                note = "Handoff settings saved."
            }
            await store.forceSync()
        } catch { note = error.localizedDescription }
    }
}
