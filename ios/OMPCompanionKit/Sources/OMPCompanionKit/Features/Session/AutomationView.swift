import SwiftUI

struct AutomationList: Decodable, Sendable {
    struct Job: Decodable, Identifiable, Sendable {
        let id: String
        let session: String
        let engine: String
        let name: String
        let prompt: String
        let minutes: Int
        let due: Double?
        let enabled: Bool
        let result: String?
        let hasKey: Bool
    }
    let tasks: [Job]
}

struct AutomationView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var store: AppStore
    let sessionID: String
    @State private var name = ""
    @State private var minutes = 60
    @State private var prompt = ""
    @State private var jobs: [AutomationList.Job] = []
    @State private var busy = false
    @State private var failure: String?
    @State private var confirm: Change?
    @State private var issued: Webhook?

    private struct Webhook: Identifiable, Decodable {
        let id: String
        let key: String
    }

    private struct Change {
        let name: String
        let action: String
        let task: String
    }

    var body: some View {
        Form {
            if let failure { Text(verbatim: failure).foregroundStyle(.red) }
            if busy { ProgressView() }
            Section {
                TextField("Task name", text: $name)
                TextField("Saved prompt", text: $prompt, axis: .vertical)
                    .lineLimit(2...8)
                LabeledContent("Every (minutes)") {
                    TextField("Minutes", value: $minutes, format: .number.grouping(.never))
                        .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                }
                Button("Create task") { Task { await perform("create") } }
                    .disabled(name.isEmpty || prompt.isEmpty || !(0...525600).contains(minutes))
            } header: {
                Text("New task")
            } footer: {
                Text("Runs on this session’s engine. Zero minutes means webhook only. If the companion was off, it catches up once when it starts.")
            }
            ForEach(jobs) { job in
                Section(job.name) {
                    Text(verbatim: job.prompt).textSelection(.enabled)
                    Text(job.minutes == 0 ? "Webhook only" : "Every \(job.minutes) min")
                    if let due = job.due, job.enabled {
                        LabeledContent("Next", value: Date(timeIntervalSince1970: due / 1000).formatted())
                    }
                    if let result = job.result { Text(verbatim: result).foregroundStyle(.secondary) }
                    Button(job.enabled ? "Pause" : "Enable") {
                        Task { await perform(job.enabled ? "pause" : "enable", id: job.id) }
                    }
                    Button("Run now") { Task { await perform("run", id: job.id) } }.disabled(!job.enabled)
                    Text("POST \(hookURL(job.id))")
                        .font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                    Button(job.hasKey ? "Replace webhook key…" : "Create webhook key") {
                        if job.hasKey {
                            confirm = Change(name: "Replace webhook key", action: "rotate", task: job.id)
                        } else {
                            Task { await perform("rotate", id: job.id) }
                        }
                    }
                    if job.hasKey {
                        Button("Revoke webhook key…", role: .destructive) {
                            confirm = Change(name: "Revoke webhook key", action: "revoke", task: job.id)
                        }
                    }
                    Button("Delete task…", role: .destructive) {
                        confirm = Change(name: "Delete task", action: "delete", task: job.id)
                    }
                }
            }
        }
        .disabled(busy || !store.canPerformMutatingActions)
        .task(id: sessionID) { await perform("list") }
        .refreshable { await perform("list") }
        .confirmationDialog("Existing webhook deliveries will stop working.",
                            isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
                            titleVisibility: .visible, presenting: confirm) { change in
            Button(change.name, role: .destructive) { Task { await perform(change.action, id: change.task) } }
        }
        .sheet(item: $issued) { hook in
            NavigationStack {
                Form {
                    Section("POST request") {
                        Text(verbatim: hookURL(hook.id)).textSelection(.enabled)
                        Text(verbatim: "Authorization: Bearer \(hook.key)").textSelection(.enabled).privacySensitive()
                    }
                    Text("Save this key now. It only starts the saved prompt. It will not be shown again.")
                }
                .navigationTitle("Webhook key")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { issued = nil } }
                }
            }
        }
        .onChange(of: scenePhase) { _, phase in if phase == .background { issued = nil } }
    }

    private func hookURL(_ id: String) -> String {
        HostProfile.normalizeBaseURL(store.activeHost?.baseURL ?? "") + "/api/hooks/" + id
    }

    @MainActor private func perform(_ action: String, id: String? = nil) async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let path = "/api/automations"
            if action == "create" {
                _ = try await client.postRaw(path, jsonObject: [
                    "action": action, "name": name, "minutes": minutes, "prompt": prompt, "sessionId": sessionID
                ])
                name = ""
                prompt = ""
            } else if let id {
                if action == "rotate" {
                    let key: Webhook = try await client.post(path, jsonObject: ["id": id, "action": action])
                    if store.activeHostID == client.host.id && scenePhase == .active { issued = key }
                } else {
                    _ = try await client.postRaw(path, jsonObject: ["id": id, "action": action])
                }
            }
            let response: AutomationList = try await client.get(path)
            guard !Task.isCancelled, client.host.id == store.activeHostID else { return }
            jobs = response.tasks.filter { $0.session == sessionID }
            failure = nil
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}
