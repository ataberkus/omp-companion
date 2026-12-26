import SwiftUI

struct WorktreeSetupView: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: AppStore
    let path: String
    @State private var config = SetupConfig()
    @State private var files = ""
    @State private var failure: String?
    @State private var busy = false
    @State private var ready = false
    @State private var confirming = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Project") {
                    Text(verbatim: path).font(.footnote).textSelection(.enabled)
                    if let warning = config.warning { Text(verbatim: warning).foregroundStyle(.orange) }
                    if config.source == "repository" {
                        Label("Repository suggestion. Review the command and files before approving.",
                              systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    }
                    if busy { ProgressView() }
                    if let failure {
                        Text(failure).foregroundStyle(.red)
                        if !ready { Button("Retry") { Task { await load() } } }
                    }
                }
                if ready {
                    Section("Setup command") {
                        TextField("Optional command", text: $config.command, axis: .vertical)
                            .font(.system(.body, design: .monospaced)).lineLimit(2...8)
                    }
                    Section {
                        TextField(".env", text: $files, axis: .vertical).lineLimit(2...8)
                            .font(.system(.body, design: .monospaced))
                    } header: {
                        Text("Copy ignored files")
                    } footer: {
                        Text("One relative path per line. The setup command and the agent can read these copies.")
                    }
                    Section {
                        number("First port", $config.portStart)
                        number("Last port", $config.portEnd)
                        number("Ports per worktree", $config.ports)
                    } header: {
                        Text("Project port pool")
                    } footer: {
                        Text("Each new worktree gets consecutive ports from this range. Set all three to zero to disable.")
                    }
                }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .disabled(busy)
            .navigationTitle("Worktree setup")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Review") { confirming = true }
                        .disabled(!ready || busy || !store.canPerformMutatingActions)
                }
            }
            .alert("Approve setup for new worktrees?", isPresented: $confirming) {
                Button("Approve and save") { Task { await save() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(verbatim: "\(path)\n\nCommand\n\(config.command.isEmpty ? "None" : config.command)\n\nCopy\n\(files.isEmpty ? "None" : files)")
            }
            .task { await load() }
        }
    }

    private func number(_ title: String, _ value: Binding<Int>) -> some View {
        LabeledContent(title) {
            TextField(title, value: value, format: .number.grouping(.never))
                .keyboardType(.numberPad).multilineTextAlignment(.trailing)
        }
    }

    @MainActor private func load() async {
        guard let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let saved = try await client.setupConfig(path: path)
            guard client.host.id == store.activeHostID else { dismiss(); return }
            config = saved
            files = saved.files.joined(separator: "\n")
            ready = true
            failure = nil
        } catch {
            failure = error.localizedDescription
        }
    }

    @MainActor private func save() async {
        guard !busy, ready, store.canPerformMutatingActions, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        config.files = files.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        do {
            try await client.approveSetup(config, path: path)
            dismiss()
        } catch {
            failure = error.localizedDescription
        }
    }
}
