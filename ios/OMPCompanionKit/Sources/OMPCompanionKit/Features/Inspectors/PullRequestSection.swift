import SwiftUI

struct PullRequestSection: View {
    @Bindable var store: AppStore
    let session: SessionSummary
    @State private var title = ""
    @State private var description = ""
    @State private var commit = false
    @State private var result: PullRequest?
    @State private var busy = false
    @State private var problem: String?
    @State private var confirming = false
    @State private var preview: PullRequest.Target?

    var body: some View {
        Section {
            if let pr = result ?? session.pr, let number = pr.number {
                if let url = pr.url.flatMap({ URL(string: $0) }), url.scheme == "https" {
                    Link("#\(String(number)) \(pr.title ?? "")", destination: url)
                } else {
                    Text("PR #\(String(number))")
                }
                Text(pr.summary).font(.subheadline)
                ForEach(pr.checks.indices, id: \.self) { index in
                    LabeledContent(pr.checks[index].name, value: pr.checks[index].status)
                }
                Button("Send failed CI logs to session") { Task { await request("logs") } }
                Button("Send review comments to session") { Task { await request("comments") } }
            } else if let target = result?.target {
                TextField("PR title", text: $title)
                TextField("Description", text: $description, axis: .vertical).lineLimit(2...8)
                Toggle("Commit worktree changes", isOn: $commit)
                Button("Create pull request…") { preview = target; confirming = true }
                    .disabled(session.isWorking || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if let problem { Text(verbatim: problem).foregroundStyle(.red).textSelection(.enabled) }
            if busy { ProgressView() }
            Button("Refresh pull request") { Task { await request("status") } }
        } header: {
            Text("GitHub pull request")
        }
        .disabled(busy || !store.canPerformMutatingActions)
        .confirmationDialog("Publish this worktree to GitHub?", isPresented: $confirming, titleVisibility: .visible, presenting: preview) { target in
            Button(commit ? "Commit, push and open PR" : "Push and open PR") { Task { await request("create", target: target) } }
        } message: { target in
            Text("Push \(target.branch) (\(String(target.head.prefix(10)))) to \(target.remote) · \(target.repo) and open a pull request into \(target.base)?")
        }
        .task(id: session.id) {
            title = session.title
            await request("status")
        }
        .onChange(of: session.pr) { _, fresh in
            if let fresh { result = fresh }
        }
    }

    @MainActor private func request(_ action: String, target: PullRequest.Target? = nil) async {
        guard !busy, store.canPerformMutatingActions, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let pr = try await client.pullRequest(id: session.id, action: action, title: title, body: description, commit: commit, target: target)
            guard client.host.id == store.activeHostID, session.id == store.selectedSessionID else { return }
            if pr.sent == true {
                store.showToast("Sent to this session.")
                store.selectedSessionTab = .chat
            } else {
                result = pr
            }
            problem = nil
        } catch {
            problem = error.localizedDescription
        }
    }
}
