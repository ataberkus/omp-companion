import SwiftUI

struct MessageSearchView: View {
    @Environment(\.dismiss) private var dismiss
    @Bindable var store: AppStore
    @Binding var selection: MessageHit?
    @State private var query = ""
    @State private var results: [MessageHit] = []
    @State private var more = false
    @State private var progress: StorageMigration?
    @State private var failure: String?
    @State private var busy = false
    @State private var revision = 0

    var body: some View {
        NavigationStack {
            List {
                if let progress {
                    if progress.done < progress.total {
                        ProgressView("Indexing \(progress.done) of \(progress.total)", value: Double(progress.done),
                                     total: Double(max(progress.total, 1)))
                    }
                    if progress.damaged > 0 {
                        Text("\(progress.damaged) histories could not be indexed.").foregroundStyle(.orange)
                    }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
                if busy { ProgressView() }
                if results.isEmpty && !busy && failure == nil {
                    if query.isEmpty {
                        Text("Search this companion’s sessions and engine history.").foregroundStyle(.secondary)
                    } else {
                        ContentUnavailableView.search(text: query)
                    }
                }
                ForEach(results, id: \.self) { hit in
                    Button { selection = hit; dismiss() } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(verbatim: hit.title).font(.headline).lineLimit(1)
                            Text("\(hit.engine ?? "omp") · \(hit.role) · \(hit.file == nil ? "Session" : "History")")
                                .font(.caption).foregroundStyle(.secondary)
                            Text(verbatim: hit.snippet).font(.subheadline).lineLimit(4)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.buttonStyle(.plain)
                }
                if more {
                    Button("More results") { Task { await search(append: true) } }.disabled(busy)
                }
            }
            .navigationTitle("Search messages")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Message text")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .refreshable { await search() }
            .task(id: query) {
                results = []
                more = false
                revision += 1
                try? await Task.sleep(for: .milliseconds(240))
                guard !Task.isCancelled else { return }
                await search()
                while let current = progress, current.done < current.total, !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled else { return }
                    if !busy { await search(progressOnly: !results.isEmpty) }
                }
            }
        }
    }

    @MainActor private func search(append: Bool = false, progressOnly: Bool = false) async {
        guard let client = store.activeClient else { return }
        revision += 1
        let ticket = revision
        busy = !progressOnly
        defer { if revision == ticket { busy = false } }
        do {
            let page = try await client.messageSearch(progressOnly ? "" : query, offset: append ? results.count : 0)
            guard !Task.isCancelled, client.host.id == store.activeHostID, revision == ticket else { return }
            let completed = page.progress.done >= page.progress.total
            progress = page.progress
            failure = nil
            if progressOnly {
                if completed && results.count <= 40 { await search() }
            } else {
                var known = Set(append ? results : [])
                results = (append ? results : []) + page.results.filter { known.insert($0).inserted }
                more = page.hasMore
            }
        } catch {
            if !Task.isCancelled && revision == ticket { failure = error.localizedDescription }
        }
    }
}

extension AppStore {
    func openSearchResult(_ hit: MessageHit) async {
        let host = activeHostID
        if let id = hit.sessionId {
            searchTarget = hit
            await selectSession(id, tab: .chat)
        } else if let file = hit.file {
            if !nativeSessions.contains(where: { $0.file == file }) {
                await refreshNativeSessions(force: true)
            }
            guard activeHostID == host else { return }
            guard nativeSessions.contains(where: { $0.file == file }) else {
                showToast("This history is no longer available.", isError: true)
                return
            }
            searchTarget = hit
            selectedNativeSessionFile = file
            open(.history)
        }
    }
}

/// Search pages can be far from the live tail. Keep their cursors out of the sync reducer and render
/// individual tool rows here so a match inside a folded group remains visible.
struct MessageContextView<Row: View>: View {
    @Bindable var store: AppStore
    let hit: MessageHit
    let row: (TranscriptMessage) -> Row
    @State private var window: MessageWindow?
    @State private var busy = false
    @State private var failure: String?
    @State private var anchor: String?

    var body: some View {
        VStack(spacing: 4) {
            HStack {
                Label("Search result", systemImage: "magnifyingglass")
                Spacer()
                Button("Jump to latest") { store.searchTarget = nil }
            }.font(.subheadline).padding(.horizontal).frame(minHeight: 44)
            if let failure {
                Text(failure).foregroundStyle(.red)
                Button("Retry") { Task { await load("around", hit.messageId) } }
            }
            if busy { ProgressView() }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if let window {
                        if window.historyIncomplete == true { Text("Some earlier messages could not be recovered.") }
                        if window.hasMore, let first = window.messages.first {
                            Button("Show earlier messages") { Task { await load("before", first.id) } }.disabled(busy)
                        }
                        ForEach(window.messages) { message in
                            row(message)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(5)
                                .background(message.id == hit.messageId ? Color.accentColor.opacity(0.14) : .clear)
                                .id(message.id)
                        }
                        if window.hasNewer, let last = window.messages.last {
                            Button("Show newer messages") { Task { await load("after", last.id) } }.disabled(busy)
                        }
                    }
                }
                .scrollTargetLayout()
                .padding(.horizontal, 12)
            }
            .scrollPosition(id: $anchor, anchor: .top)
            .scrollDismissesKeyboard(.interactively)
        }
        .task(id: hit) { await load("around", hit.messageId) }
    }

    @MainActor private func load(_ direction: String, _ boundary: String) async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            let page = try await client.messageWindow(hit, direction: direction, anchor: boundary)
            guard !Task.isCancelled, store.activeHostID == client.host.id, store.searchTarget == hit else { return }
            failure = nil
            if direction == "around" {
                guard page.messages.contains(where: { $0.id == hit.messageId }) else {
                    failure = "The message is no longer available."
                    return
                }
                window = page
                anchor = hit.messageId
            } else {
                window?.insert(page, before: direction == "before")
            }
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}
