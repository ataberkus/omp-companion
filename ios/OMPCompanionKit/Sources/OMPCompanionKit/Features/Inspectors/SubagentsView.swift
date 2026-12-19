import SwiftUI

public struct SubagentsView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var backgroundData: BackgroundViewResponse?
    @State private var etag: String?
    @State private var isLoading = false
    @State private var errorMessage: String?

    @State private var inspectingJob: BackgroundJob?
    @State private var inspectingLogJob: BackgroundJob?
    @State private var steeringJob: BackgroundJob?
    @State private var steerMessageInput: String = ""
    @State private var stoppingJob: BackgroundJob?

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var jobs: [BackgroundJob] {
        if let backgroundData {
            return backgroundData.resolvedJobs(session: session)
        }
        return BackgroundViewResponse(
            dir: nil,
            live: session.isWorking,
            tasks: nil,
            agents: session.subagentList,
            subagents: nil,
            jobs: nil
        ).resolvedJobs(session: session)
    }

    public var body: some View {
        List {
            if let errorMessage {
                errorRow(errorMessage)
                    .ompListRow(palette, density: density, tint: palette.redSoft)
            }

            if isLoading && backgroundData == nil && jobs.isEmpty {
                SkeletonListPlaceholder(count: 4)
                    .listRowInsets(EdgeInsets(top: OMPSpace.md, leading: OMPSpace.md, bottom: OMPSpace.md, trailing: OMPSpace.md))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            } else if jobs.isEmpty {
                OMPEmptyStateView(
                    systemImage: "cpu",
                    title: String(localized: "No subagents or background jobs", bundle: .main),
                    message: String(localized: "Spawned subagents, background tasks, and async logs for this session appear here.", bundle: .main)
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else {
                // Split as on the web: background bash jobs apart from subagents.
                let agents = jobs.filter { $0.type != "bash" }
                let tasks = jobs.filter { $0.type == "bash" }
                if !agents.isEmpty {
                    Section {
                        ForEach(agents) { job in
                            jobRow(job)
                                .ompListRow(palette, density: density)
                        }
                    } header: {
                        jobsHeader(String(localized: "Subagents", bundle: .main), jobs: agents)
                    }
                }
                if !tasks.isEmpty {
                    Section {
                        ForEach(tasks) { job in
                            jobRow(job)
                                .ompListRow(palette, density: density)
                        }
                    } header: {
                        jobsHeader(String(localized: "Background tasks", bundle: .main), jobs: tasks)
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(palette.background)
        .refreshable {
            await loadBackground(force: true)
        }
        .task(id: session.id) {
            await loadBackground(force: true)
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: session.isWorking ? 2_500_000_000 : 7_000_000_000)
                guard !Task.isCancelled else { break }
                await loadBackground(force: false)
            }
        }
        .sheet(item: $inspectingJob) { job in
            SubagentTranscriptSheet(store: store, session: session, job: job)
        }
        .sheet(item: $inspectingLogJob) { job in
            if let logFile = job.logFile {
                BackgroundLogSheet(store: store, title: job.title, file: logFile)
            }
        }
        .confirmationDialog("Stop subagent?", isPresented: Binding(
            get: { stoppingJob != nil },
            set: { if !$0 { stoppingJob = nil } }
        ), titleVisibility: .visible, presenting: stoppingJob) { job in
            Button("Stop subagent", role: .destructive) {
                Task { await cancelJob(job) }
                stoppingJob = nil
            }
            Button("Keep running", role: .cancel) { stoppingJob = nil }
        } message: { _ in
            Text("Only this subagent stops; the main turn keeps going and is told it was stopped. If Claude Code refuses, the whole turn is stopped instead. What it did so far stays in its transcript.")
        }
        .alert("Message subagent", isPresented: Binding(
            get: { steeringJob != nil },
            set: { if !$0 { steeringJob = nil } }
        )) {
            TextField("Instruction for subagent", text: $steerMessageInput)
            Button("Send") {
                if let job = steeringJob {
                    let msg = steerMessageInput.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !msg.isEmpty {
                        Task { await sendSteerOrMessage(job: job, message: msg) }
                    }
                }
                steeringJob = nil
            }
            Button("Cancel", role: .cancel) { steeringJob = nil }
        }
    }

    private func errorRow(_ message: String) -> some View {
        HStack(alignment: .center, spacing: OMPSpace.sm) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.red)
                .accessibilityHidden(true)
            Text(message)
                .font(OMPFont.meta)
                .foregroundStyle(palette.foreground)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await loadBackground(force: true) }
            } label: {
                Text("Retry")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
        }
        .accessibilityElement(children: .combine)
    }

    private func jobsHeader(_ title: String, jobs: [BackgroundJob]) -> some View {
        HStack(spacing: OMPSpace.sm) {
            OMPSectionHeader(title, count: jobs.count)
            SessionGlanceSummary(glances: jobs.map { Self.glance(for: $0.status) })
        }
    }

    private func jobRow(_ job: BackgroundJob) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                SessionGlanceIndicator(Self.glance(for: job.status))
                    .padding(.top, 1)
                    .accessibilityHidden(true)
                Text(job.title)
                    .font(OMPFont.rowTitle)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                OMPTag(statusLabel(job.status), tint: Self.glance(for: job.status).color(palette))
                    .fixedSize()
            }
            .accessibilityElement(children: .combine)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) { jobMeta(job) }
                VStack(alignment: .leading, spacing: density.rowLineSpacing) { jobMeta(job) }
            }

            if let summary = job.summary ?? job.output, !summary.isEmpty {
                Text(summary)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .lineLimit(density == .compact ? 2 : 3)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.lg) { jobActions(job) }
                VStack(alignment: .leading, spacing: 0) { jobActions(job) }
            }
            .buttonStyle(.borderless)

            if !job.isSteerable && job.isRunning {
                Text(ClaudeSubagentNote.noSteer)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, density.rowVerticalPadding)
    }

    @ViewBuilder
    private func jobMeta(_ job: BackgroundJob) -> some View {
        if let agent = job.agent, !agent.isEmpty {
            OMPTag(agent, systemImage: "cpu", tint: palette.accent, monospaced: true)
        }
        if let label = modelLabel(job) {
            Text(label)
                .font(OMPFont.monoMicro)
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .truncationMode(.middle)
                .ompFullValue(label, title: String(localized: "Model", bundle: .main))
        }
        if let cost = job.cost, cost > 0 {
            Text(verbatim: (job.isCostEstimated ? "≈" : "") + CompanionFormatters.formatCost(cost))
                .font(OMPFont.micro.monospacedDigit())
                .foregroundStyle(palette.muted)
                .fixedSize()
        }
        if let ms = job.durationMs, ms > 0 {
            Text("\(ms / 1000)s")
                .font(OMPFont.micro.monospacedDigit())
                .foregroundStyle(palette.muted)
                .fixedSize()
        }
    }

    private func modelLabel(_ job: BackgroundJob) -> String? {
        ModelLabel.format(job.model, thinking: job.thinking) { sel in store.availableModels.first { $0.selector == sel }?.name }
    }

    @ViewBuilder
    private func jobActions(_ job: BackgroundJob) -> some View {
        if job.transcript != nil {
            Button {
                inspectingJob = job
            } label: {
                actionLabel("Transcript", systemImage: "text.bubble")
            }
        }
        if job.logFile != nil {
            Button {
                inspectingLogJob = job
            } label: {
                actionLabel("Log", systemImage: "doc.plaintext")
            }
        }
        if job.isSteerable && (job.isRunning || (job.transcript != nil && session.isWorking)) {
            Button {
                steerMessageInput = ""
                steeringJob = job
            } label: {
                actionLabel(job.isRunning ? "Steer" : "Message", systemImage: "paperplane")
            }
            .disabled(!store.canPerformMutatingActions)
        }
        if job.isRunning {
            Button(role: .destructive) {
                if job.isSteerable { Task { await cancelJob(job) } } else { stoppingJob = job }
            } label: {
                actionLabel(job.isSteerable ? "Cancel" : "Stop subagent", systemImage: "stop.circle")
            }
            .disabled(!store.canPerformMutatingActions)
        }
    }

    private func actionLabel(_ title: LocalizedStringKey, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .font(OMPFont.meta.weight(.semibold))
            .lineLimit(1)
            .fixedSize()
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }

    /// A job's status in the dashboard's glance language.
    static func glance(for status: String) -> SessionGlance {
        switch status.lowercased() {
        case "running": return .running
        case "done": return .done
        case "error", "cancelled": return .error
        case "queued", "pending", "starting": return .starting
        default: return .idle
        }
    }

    private func statusLabel(_ status: String) -> String {
        switch status.lowercased() {
        case "running": return String(localized: "Running", bundle: .main)
        case "done": return String(localized: "Done", bundle: .main)
        case "error": return String(localized: "Error", bundle: .main)
        case "cancelled": return String(localized: "Cancelled", bundle: .main)
        case "stale": return String(localized: "Stale", bundle: .main)
        default: return status.capitalized
        }
    }

    private func loadBackground(force: Bool) async {
        guard let client = store.activeClient else { return }
        // A Claude Code or Codex CLI session has no OMP session file: its subagents come by session id.
        let file = session.sessionFile ?? ""
        let bySession = session.isClaude || session.isCodex
        guard bySession || !file.isEmpty else { return }
        if backgroundData == nil { isLoading = true }
        defer { isLoading = false }
        do {
            let res: PollResult<BackgroundViewResponse>
            if bySession {
                res = try await client.fetchClaudeBackground(sessionId: session.id, etag: force ? nil : etag)
            } else {
                res = try await client.fetchBackground(file: file, etag: force ? nil : etag)
            }
            if case .updated(let body, let nextEtag) = res {
                backgroundData = body
                etag = nextEtag
                errorMessage = nil
            }
        } catch {
            if backgroundData == nil {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func cancelJob(_ job: BackgroundJob) async {
        guard let client = store.activeClient else { return }
        do {
            let r = try await client.stopSubagent(sessionId: session.id, subagentId: job.id)
            if !r.cancelled {
                store.showToast(String(localized: "That subagent had already finished", bundle: .main))
            } else if r.scope == "turn" {
                store.showToast(String(localized: "Claude Code could not stop just the subagent, so the whole turn was stopped", bundle: .main))
            } else {
                store.showToast(String(localized: "Cancelled subagent \(job.title)", bundle: .main))
            }
            await loadBackground(force: true)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func sendSteerOrMessage(job: BackgroundJob, message: String) async {
        guard let client = store.activeClient else { return }
        do {
            if job.isRunning {
                _ = try await client.steerSubagent(sessionId: session.id, subagentId: job.id, message: message)
                store.showToast(String(localized: "Steered subagent", bundle: .main))
            } else if let file = job.transcript {
                _ = try await client.messageSubagent(sessionId: session.id, file: file, message: message)
                store.showToast(String(localized: "Sent message to subagent", bundle: .main))
            }
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}

/// Why a Claude Code subagent has no Steer or Message (the one Claude Code limit the panel shows).
enum ClaudeSubagentNote {
    static let noSteer = String(localized: "Claude Code can't send a message to a running subagent: its headless mode doesn't support it (send_task_message). Stop the subagent, or tell the main conversation what to change.", bundle: .main)
}

private struct SubagentTranscriptSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let session: SessionSummary
    let job: BackgroundJob

    @State private var transcript: SubagentTranscriptResponse?
    @State private var etag: String?
    @State private var followUpText = ""
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var lightboxImage: LightboxImagePayload?

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let errorMessage {
                    HStack(spacing: OMPSpace.sm) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(palette.red)
                            .accessibilityHidden(true)
                        Text(errorMessage)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .font(OMPFont.meta)
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.sm)
                    .background(palette.redSoft)
                    .accessibilityElement(children: .combine)
                }
                if let label = ModelLabel.format(job.model, thinking: job.thinking, name: { sel in store.availableModels.first { $0.selector == sel }?.name }) {
                    Label(label, systemImage: "diamond.fill")
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, OMPSpace.md)
                        .padding(.vertical, OMPSpace.xs)
                        .background(palette.surface)
                        .overlay(alignment: .bottom) { Rectangle().fill(palette.border).frame(height: 1) }
                        .ompFullValue(label, title: String(localized: "Model", bundle: .main))
                }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: density.transcriptSpacing) {
                        if isLoading && transcript == nil {
                            SkeletonListPlaceholder(count: 5)
                        } else if let transcript {
                            if transcript.messages.isEmpty {
                                OMPEmptyStateView(
                                    systemImage: "text.bubble",
                                    title: String(localized: "No messages yet", bundle: .main),
                                    message: String(localized: "No messages recorded in this subagent yet.", bundle: .main)
                                )
                            } else {
                                ForEach(transcript.messages) { msg in
                                    // Tool calls and thinking as the main chat shows them.
                                    switch msg.role {
                                    case .tool:
                                        ToolExecutionCard(store: store, sessionCwd: transcript.cwd ?? session.cwd, message: msg) { payload in
                                            presentLightbox(payload, in: $lightboxImage)
                                        }
                                    case .thinking:
                                        ThinkingTraceCard(message: msg)
                                    default:
                                        VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                            Text(roleLabel(msg.role))
                                                .font(OMPFont.micro.weight(.semibold))
                                                .foregroundStyle(msg.role == .user ? palette.accent : palette.green)
                                            if msg.role == .user, !(msg.imagePreview ?? []).isEmpty || !(msg.images ?? []).isEmpty {
                                                MessageImageStrip(store: store, previews: msg.imagePreview ?? [], refs: msg.images ?? []) { payload in
                                                    presentLightbox(payload, in: $lightboxImage)
                                                }
                                            }
                                            if !msg.text.isEmpty {
                                                MarkdownView(text: msg.text)
                                            }
                                        }
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
                                    }
                                }
                            }
                        }
                    }
                    .padding(OMPSpace.md)
                }

                if !job.isSteerable || transcript?.steerable == false {
                    Text(ClaudeSubagentNote.noSteer)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(OMPSpace.md)
                        .background(palette.surface)
                        .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
                } else if store.canPerformMutatingActions && (job.isRunning || session.status != .done) {
                    let canSend = !followUpText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    HStack(spacing: OMPSpace.sm) {
                        TextField(job.isRunning ? "Steer subagent…" : "Message subagent…", text: $followUpText, axis: .vertical)
                            .font(OMPFont.body)
                            .lineLimit(1...4)
                            .padding(.horizontal, OMPSpace.sm)
                            .padding(.vertical, OMPSpace.sm)
                            .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous).stroke(palette.border, lineWidth: 1))
                        Button {
                            Task { await sendFollowUp() }
                        } label: {
                            Text("Send")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(canSend ? palette.accentForeground : palette.muted)
                                .padding(.horizontal, OMPSpace.md)
                                .frame(minHeight: 32)
                                .background(canSend ? palette.accent : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .fixedSize()
                        .disabled(!canSend)
                    }
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.xs)
                    .background(palette.surface)
                    .overlay(alignment: .top) { Rectangle().fill(palette.border).frame(height: 1) }
                }
            }
            .background(palette.background)
            .imageLightbox(item: $lightboxImage, store: store)
            .navigationTitle(job.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                while !Task.isCancelled {
                    await pollTranscript()
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                }
            }
        }
    }

    private func roleLabel(_ role: MessageRole) -> String {
        switch role {
        case .user: return String(localized: "You", bundle: .main)
        case .assistant: return String(localized: "Subagent", bundle: .main)
        case .system: return String(localized: "System", bundle: .main)
        case .advisor, .advisorUpdate: return String(localized: "Advisor", bundle: .main)
        case .thinking: return String(localized: "Thinking", bundle: .main)
        case .tool: return String(localized: "Tool", bundle: .main)
        case .liveUser: return String(localized: "You · live", bundle: .main)
        case .liveAssistant: return String(localized: "Live voice", bundle: .main)
        case .liveDelegation: return String(localized: "Delegated to agent", bundle: .main)
        }
    }

    private func pollTranscript() async {
        guard let client = store.activeClient, let file = job.transcript else { return }
        do {
            let res = try await client.fetchSubagentTranscript(file: file, etag: etag)
            if case .updated(let body, let nextEtag) = res {
                transcript = body
                etag = nextEtag
                isLoading = false
            } else {
                isLoading = false
            }
        } catch {
            errorMessage = error.localizedDescription
            isLoading = false
        }
    }

    private func sendFollowUp() async {
        let msg = followUpText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !msg.isEmpty, let client = store.activeClient else { return }
        followUpText = ""
        do {
            if job.isRunning {
                _ = try await client.steerSubagent(sessionId: session.id, subagentId: job.id, message: msg)
            } else if let file = job.transcript {
                _ = try await client.messageSubagent(sessionId: session.id, file: file, message: msg)
            }
            await pollTranscript()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct BackgroundLogSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    let title: String
    let file: String

    @State private var logText: String = ""
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Group {
                if let errorMessage {
                    OMPEmptyStateView(
                        systemImage: "exclamationmark.triangle",
                        title: String(localized: "Couldn't load the log", bundle: .main),
                        message: errorMessage,
                        actionTitle: String(localized: "Retry", bundle: .main)
                    ) {
                        Task { await loadLog() }
                    }
                    .frame(maxHeight: .infinity)
                } else if isLoading && logText.isEmpty {
                    ScrollView {
                        SkeletonListPlaceholder(count: 6)
                            .padding(OMPSpace.md)
                    }
                } else if logText.isEmpty {
                    OMPEmptyStateView(
                        systemImage: "doc.plaintext",
                        title: String(localized: "Log is empty", bundle: .main),
                        message: String(localized: "Nothing has been written to this log yet.", bundle: .main)
                    )
                    .frame(maxHeight: .infinity)
                } else {
                    ScrollView([.vertical, .horizontal]) {
                        Text(SGRParser.stripANSI(logText))
                            .font(OMPFont.mono)
                            .foregroundStyle(palette.foreground)
                            .textSelection(.enabled)
                            .padding(OMPSpace.md)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(palette.codeBackground)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await loadLog() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(isLoading)
                    .accessibilityLabel("Refresh log")
                }
            }
            .task {
                await loadLog()
            }
        }
    }

    private func loadLog() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            logText = try await client.fetchLog(file: file).text
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
