import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - Mode Controls, Preferences, Context Actions & Modals

public struct ModeControlsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var planWorkflow: String
    @State private var goalInput: String = ""
    @State private var loopInput: String = ""
    @State private var vibeArgs: String = ""
    @State private var compactInstructions: String = ""
    @State private var handoffInstructions: String = ""
    @State private var bashCommand: String = ""
    @State private var isBusy = false
    @State private var errorMessage: String?

    @State private var showModelPicker = false
    @State private var showAdvisorModelPicker = false
    @State private var showLaunchOptions = false
    @State private var showPlanReview = false
    @State private var showRewindSheet = false
    @State private var showTreeSheet = false
    @State private var showStatsSheet = false
    @State private var showUsageSheet = false
    @State private var showLoginSheet = false
    @State private var confirmFreshSession = false

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
        self._planWorkflow = State(initialValue: session.planMode?.workflow ?? "parallel")
    }

    private var liveSession: SessionSummary {
        store.snapshot.sessions.first(where: { $0.id == session.id }) ?? session
    }

    private var isFastOn: Bool {
        liveSession.prefs?.fast ?? liveSession.fast?.enabled ?? false
    }

    private var isAutoCompactionOn: Bool {
        liveSession.prefs?.autoCompaction ?? liveSession.autoCompaction ?? false
    }

    private var isAutoRetryOn: Bool {
        liveSession.prefs?.autoRetry ?? false
    }

    private var isSlowOn: Bool {
        liveSession.prefs?.slowMode ?? liveSession._slow?.enabled ?? false
    }

    private var steeringMode: String {
        liveSession.prefs?.steeringMode ?? liveSession.modes?.steering ?? "one-at-a-time"
    }

    private var followUpMode: String {
        liveSession.prefs?.followUpMode ?? liveSession.modes?.followUp ?? "one-at-a-time"
    }

    private var interruptMode: String {
        liveSession.prefs?.interruptMode ?? liveSession.modes?.interrupt ?? "immediate"
    }

    private var cacheWarming: String {
        liveSession.prefs?.cacheWarming ?? liveSession._cacheWarming ?? "off"
    }

    public var body: some View {
        NavigationStack {
            Form {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }

                // Model & Thinking
                Section {
                    Button {
                        showModelPicker = true
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text("Model")
                                    .font(OMPFont.body)
                                    .foregroundStyle(palette.foreground)
                                Text(liveSession.effectiveModelSelector ?? liveSession.model ?? "OMP Default")
                                    .font(OMPFont.mono)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            Spacer(minLength: OMPSpace.sm)
                            if let thinking = liveSession.thinkingChoice ?? liveSession.thinking {
                                Text(thinking)
                                    .font(OMPFont.monoMicro.weight(.semibold))
                                    .lineLimit(1)
                                    .padding(.horizontal, OMPSpace.sm)
                                    .padding(.vertical, OMPSpace.xxs)
                                    .background(palette.accentSoft, in: Capsule())
                                    .foregroundStyle(palette.accent)
                                    .fixedSize()
                            }
                            Image(systemName: "chevron.right")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .disabled(!store.canPerformMutatingActions || isBusy)

                    HStack(spacing: OMPSpace.md) {
                        Button("Cycle Model") {
                            Task { await perform { try await $0.cycleModel(sessionId: liveSession.id) } }
                        }
                        .frame(minHeight: 44)
                        Spacer(minLength: OMPSpace.sm)
                        Button("Cycle Thinking") {
                            Task { await perform { try await $0.cycleThinking(sessionId: liveSession.id) } }
                        }
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(.borderless)
                    .disabled(!store.canPerformMutatingActions || isBusy)
                } header: {
                    ModeSheetHeader("Model & reasoning")
                }
                .listRowBackground(palette.card)

                // Agent Safety & Modes
                Section {
                    Toggle("Auto-Approve Tools & UI", isOn: Binding(
                        get: { liveSession.autoApprove == true },
                        set: { next in Task { await perform { try await $0.setAutoApprove(sessionId: liveSession.id, enabled: next) } } }
                    ))
                    .disabled(!store.canPerformMutatingActions || isBusy)

                    Toggle("Plan Mode", isOn: Binding(
                        get: { liveSession.planMode?.enabled == true },
                        set: { next in
                            Task { await perform { try await $0.setPlanMode(sessionId: liveSession.id, enabled: next, workflow: planWorkflow) } }
                        }
                    ))
                    .disabled(!store.canPerformMutatingActions || isBusy || liveSession.isWorking || liveSession._planSupported == false)

                    if liveSession._planSupported != false {
                        Picker("Plan Workflow", selection: $planWorkflow) {
                            Text("Parallel").tag("parallel")
                            Text("Iterative").tag("iterative")
                        }
                        .onChange(of: planWorkflow) { _, next in
                            if liveSession.planMode?.enabled == true {
                                Task { await perform { try await $0.setPlanMode(sessionId: liveSession.id, enabled: true, workflow: next) } }
                            }
                        }

                        if liveSession.hasPlanReviewPending || liveSession.planMode?.available == true {
                            Button {
                                showPlanReview = true
                            } label: {
                                Label(
                                    liveSession.hasPlanReviewPending ? "Review Pending Plan" : "Open Plan Review",
                                    systemImage: "doc.text.magnifyingglass"
                                )
                                .foregroundStyle(liveSession.hasPlanReviewPending ? palette.amber : palette.accent)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                        }
                    }

                    // Vibe Mode
                    modeRow(
                        button: liveSession.isVibeActive ? "Toggle Off" : "Enable /vibe",
                        disabled: !store.canPerformMutatingActions || isBusy,
                        action: {
                            Task { await perform { try await $0.toggleVibeMode(sessionId: liveSession.id, args: vibeArgs) } }
                        }
                    ) {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text("Vibe Mode")
                                .font(OMPFont.body)
                                .foregroundStyle(palette.foreground)
                            Text(liveSession.isVibeActive ? "Active" : "Standard coding mode")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                        }
                    }

                    // Pause Gate Mode
                    modeRow(
                        button: liveSession.isPauseGateActive ? "Resume" : "Pause",
                        disabled: !store.canPerformMutatingActions || isBusy,
                        action: {
                            Task { await perform { try await $0.togglePauseMode(sessionId: liveSession.id) } }
                        }
                    ) {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text("Pause Mode (/pause)")
                                .font(OMPFont.body)
                                .foregroundStyle(palette.foreground)
                            Text(liveSession.isPauseGateActive ? "Paused via gate" : "Run full-screen pause overlay")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                        }
                    }
                } header: {
                    ModeSheetHeader("Agent modes")
                }
                .listRowBackground(palette.card)

                // Goal & Loop Orchestration
                Section {
                    if let goal = liveSession.goal {
                        VStack(alignment: .leading, spacing: OMPSpace.xs) {
                            Text("Active Goal: \(goal.status ?? "running")")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.green)
                            if let obj = goal.objective, !obj.isEmpty {
                                Text(obj)
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.foreground)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let used = goal.tokensUsed, let budget = goal.tokenBudget, budget > 0 {
                                ProgressView(value: min(1.0, Double(used) / Double(budget)))
                                    .tint(palette.accent)
                                Text("\(CompanionFormatters.formatTokens(used)) / \(CompanionFormatters.formatTokens(budget)) tokens")
                                    .font(OMPFont.micro.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .padding(.vertical, OMPSpace.xxs)
                    }

                    HStack(spacing: OMPSpace.sm) {
                        TextField("Goal objective or /goal args…", text: $goalInput)
                        Button("Run /goal") {
                            let arg = goalInput
                            goalInput = ""
                            Task { await perform { try await $0.runGoalCommand(sessionId: liveSession.id, args: arg) } }
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.canPerformMutatingActions || isBusy)
                    }

                    Button("Start Guided Goal (/guided-goal)") {
                        let arg = goalInput
                        goalInput = ""
                        Task { await perform { try await $0.startGuidedGoal(sessionId: liveSession.id, initial: arg) } }
                    }
                    .disabled(!store.canPerformMutatingActions || isBusy)

                    if let loop = liveSession._loop {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text("Loop: \(loop.state.capitalized)")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.cyan)
                            if let desc = loop.description, !desc.isEmpty {
                                Text(desc)
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.vertical, OMPSpace.xxs)
                    }

                    HStack(spacing: OMPSpace.sm) {
                        TextField("Loop args (e.g. 5m check status)…", text: $loopInput)
                        Button("Run /loop") {
                            let arg = loopInput
                            loopInput = ""
                            Task { await perform { try await $0.runLoopCommand(sessionId: liveSession.id, args: arg) } }
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.canPerformMutatingActions || isBusy)
                    }
                } header: {
                    ModeSheetHeader("Goal & loop control")
                }
                .listRowBackground(palette.card)

                // Advisor
                Section {
                    let adv = liveSession.advisor
                    modeRow(
                        button: adv?.enabled == true ? "Turn Off" : "Turn On",
                        disabled: !store.canPerformMutatingActions || isBusy,
                        action: {
                            let action = adv?.enabled == true ? "off" : "on"
                            Task { await perform { try await $0.setAdvisor(sessionId: liveSession.id, action: action) } }
                        }
                    ) {
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text(adv?.enabled == true ? "Advisor Enabled" : "Advisor Disabled")
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(palette.foreground)
                            if let model = adv?.model ?? store.advisorConfig?.model {
                                Text(model)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                        }
                    }

                    Button("Change Advisor Model…") {
                        showAdvisorModelPicker = true
                    }
                    .disabled(!store.canPerformMutatingActions || isBusy || liveSession.isWorking)

                    Button("Refresh Advisor Status") {
                        Task { await perform { try await $0.setAdvisor(sessionId: liveSession.id, action: "status") } }
                    }
                    .disabled(!store.canPerformMutatingActions || isBusy)
                } header: {
                    ModeSheetHeader("Advisor reviewer")
                }
                .listRowBackground(palette.card)

                // Runtime Preferences
                Section {
                    Toggle("Fast Mode", isOn: Binding(
                        get: { isFastOn },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "fast", value: val) } } }
                    ))
                    Toggle("Auto-Compaction", isOn: Binding(
                        get: { isAutoCompactionOn },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "autoCompaction", value: val) } } }
                    ))
                    Toggle("Auto-Retry", isOn: Binding(
                        get: { isAutoRetryOn },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "autoRetry", value: val) } } }
                    ))
                    Toggle("Slow Mode", isOn: Binding(
                        get: { isSlowOn },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "slowMode", value: val) } } }
                    ))

                    Picker("Steering Delivery", selection: Binding(
                        get: { steeringMode },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "steeringMode", value: val) } } }
                    )) {
                        Text("One at a time").tag("one-at-a-time")
                        Text("All").tag("all")
                    }

                    Picker("Follow-up Queue", selection: Binding(
                        get: { followUpMode },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "followUpMode", value: val) } } }
                    )) {
                        Text("One at a time").tag("one-at-a-time")
                        Text("All").tag("all")
                    }

                    Picker("Interrupt Behavior", selection: Binding(
                        get: { interruptMode },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "interruptMode", value: val) } } }
                    )) {
                        Text("Immediate").tag("immediate")
                        Text("Wait").tag("wait")
                    }

                    Picker("Cache Warming", selection: Binding(
                        get: { cacheWarming },
                        set: { val in Task { await perform { try await $0.setPref(sessionId: liveSession.id, key: "cacheWarming", value: val) } } }
                    )) {
                        Text("Off").tag("off")
                        Text("Streaming").tag("streaming")
                        Text("Idle").tag("idle")
                    }

                    Button {
                        showLaunchOptions = true
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            Text("Launch Options")
                            Spacer(minLength: OMPSpace.sm)
                            let cnt = liveSession.launch?.activeCount ?? 0
                            if cnt > 0 {
                                Text("\(cnt) active")
                                    .font(OMPFont.count)
                                    .foregroundStyle(palette.accent)
                            }
                            Image(systemName: "chevron.right")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                } header: {
                    ModeSheetHeader("Session preferences")
                }
                .listRowBackground(palette.card)

                // Context & History Actions
                Section {
                    HStack(spacing: OMPSpace.sm) {
                        TextField("Compact instructions (optional)", text: $compactInstructions)
                        Button("Compact") {
                            let inst = compactInstructions.trimmingCharacters(in: .whitespacesAndNewlines)
                            compactInstructions = ""
                            Task { await perform { try await $0.compactSession(sessionId: liveSession.id, instructions: inst.isEmpty ? nil : inst) } }
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.canPerformMutatingActions || isBusy || liveSession.isWorking)
                    }

                    HStack(spacing: OMPSpace.sm) {
                        TextField("Handoff instructions (optional)", text: $handoffInstructions)
                        Button("Handoff") {
                            let inst = handoffInstructions.trimmingCharacters(in: .whitespacesAndNewlines)
                            handoffInstructions = ""
                            Task { await perform { try await $0.handoffSession(sessionId: liveSession.id, instructions: inst.isEmpty ? nil : inst) } }
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.canPerformMutatingActions || isBusy || liveSession.isWorking)
                    }

                    Button {
                        showRewindSheet = true
                    } label: {
                        Label("Rewind / Fork from Turn…", systemImage: "arrow.uturn.backward.circle")
                    }
                    .disabled(!store.canPerformMutatingActions || liveSession.isWorking)

                    Button {
                        showTreeSheet = true
                    } label: {
                        Label("Session Tree Map", systemImage: "point.3.connected.trianglepath.dotted")
                    }

                    Button("Start Fresh Session File") {
                        confirmFreshSession = true
                    }
                    .disabled(!store.canPerformMutatingActions || liveSession.isWorking)
                } header: {
                    ModeSheetHeader("Context, branch & rewind")
                }
                .listRowBackground(palette.card)

                // Host Shell, Stats, Usage & Login
                Section {
                    HStack(spacing: OMPSpace.sm) {
                        TextField("Run host bash command in session cwd…", text: $bashCommand)
                            .font(OMPFont.body.monospaced())
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Run") {
                            let cmd = bashCommand.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !cmd.isEmpty else { return }
                            bashCommand = ""
                            Task { await perform { try await $0.runBash(sessionId: liveSession.id, command: cmd) } }
                        }
                        .frame(minHeight: 44)
                        .disabled(!store.canPerformMutatingActions || isBusy || bashCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }

                    if liveSession._bash != nil {
                        Button("Abort Running Bash", role: .destructive) {
                            Task { await perform { try await $0.abortBash(sessionId: liveSession.id) } }
                        }
                    }

                    Button {
                        showStatsSheet = true
                    } label: {
                        Label("Session Stats & HTML Export", systemImage: "chart.bar.doc.horizontal")
                    }

                    Button {
                        showUsageSheet = true
                    } label: {
                        Label("Provider Quotas & Rate Limits", systemImage: "gauge.with.needle")
                    }

                    Button {
                        showLoginSheet = true
                    } label: {
                        Label("Log in to a provider…", systemImage: "person.badge.key")
                    }
                    .disabled(!store.canPerformMutatingActions)
                } header: {
                    ModeSheetHeader("Diagnostics, shell & auth")
                }
                .listRowBackground(palette.card)
            }
            .formStyle(.grouped)
            .font(OMPFont.body)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Session Controls")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .sheet(isPresented: $showModelPicker) {
                ModelPickerSheet(
                    store: store,
                    selectedModel: liveSession.effectiveModelSelector ?? "",
                    selectedThinking: liveSession.thinkingChoice ?? liveSession.thinking ?? ""
                ) { model, thinking in
                    Task {
                        await perform {
                            try await $0.setModel(
                                sessionId: liveSession.id,
                                model: model.isEmpty ? nil : model,
                                thinking: thinking.isEmpty ? nil : thinking
                            )
                        }
                    }
                }
            }
            .sheet(isPresented: $showAdvisorModelPicker) {
                ModelPickerSheet(
                    store: store,
                    title: "Advisor Model",
                    selectedModel: liveSession.advisor?.model ?? store.advisorConfig?.model ?? "",
                    selectedThinking: ""
                ) { model, thinking in
                    guard !model.isEmpty else { return }
                    let spec = thinking.isEmpty ? model : "\(model):\(thinking)"
                    Task {
                        await perform { try await $0.setAdvisorModel(sessionId: liveSession.id, model: spec) }
                    }
                }
            }
            .sheet(isPresented: $showLaunchOptions) {
                LaunchOptionsSheet(
                    initial: liveSession.launch,
                    availableModels: store.availableModels
                ) { opts in
                    guard let client = store.activeClient else { return false }
                    do {
                        let updated = try await client.updateLaunchOptions(sessionId: liveSession.id, launch: opts?.toDictionary())
                        store.integrateSession(updated, from: client)
                        return true
                    } catch {
                        errorMessage = error.localizedDescription
                        return false
                    }
                }
            }
            .sheet(isPresented: $showPlanReview) {
                PlanReviewSheet(store: store, session: liveSession)
            }
            .sheet(isPresented: $showRewindSheet) {
                BranchRewindSheet(store: store, session: liveSession)
            }
            .sheet(isPresented: $showTreeSheet) {
                TreeViewerSheet(store: store, session: liveSession)
            }
            .sheet(isPresented: $showStatsSheet) {
                SessionStatsSheet(store: store, session: liveSession)
            }
            .sheet(isPresented: $showUsageSheet) {
                UsagePopoverSheet(store: store, session: liveSession)
            }
            .sheet(isPresented: $showLoginSheet) {
                LoginProvidersSheet(store: store, session: liveSession)
            }
            .confirmationDialog("Start a Fresh Session File?", isPresented: $confirmFreshSession, titleVisibility: .visible) {
                Button("Start Fresh Session", role: .destructive) {
                    Task { await perform { try await $0.startFreshSession(sessionId: liveSession.id) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Resets the live conversation into a brand-new transcript file in this workspace.")
            }
        }
    }

    /// A setting with its state on the left and one action on the right; stacks the action below at large text sizes
    /// or narrow widths instead of clipping.
    private func modeRow<Content: View>(
        button: LocalizedStringKey,
        disabled: Bool,
        action: @escaping () -> Void,
        @ViewBuilder content: () -> Content
    ) -> some View {
        let label = content()
        let actionButton = Button(action: action) {
            Text(button)
                .font(OMPFont.rowTitle)
                .lineLimit(1)
                .frame(minHeight: 30)
        }
        .buttonStyle(.bordered)
        .disabled(disabled)

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: OMPSpace.md) {
                label
                Spacer(minLength: OMPSpace.sm)
                actionButton
            }
            VStack(alignment: .leading, spacing: OMPSpace.sm) {
                label
                actionButton
            }
        }
        .padding(.vertical, OMPSpace.xxs)
    }

    private func perform(_ op: (CompanionClient) async throws -> SessionSummary) async {
        guard let client = store.activeClient else { return }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }
        do {
            let updated = try await op(client)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.selection)
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }
}

// MARK: - Model & Thinking Picker Sheet

public struct ModelPickerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    public var title: String
    @State private var searchText = ""
    /// Same key and format as the web companion's localStorage (`omp-fav-models`): a JSON array of selectors.
    @AppStorage("omp-fav-models") private var favoriteModelsJSON: String = "[]"
    @State private var selectedModel: String
    @State private var selectedThinking: String
    public let onApply: (String, String) -> Void

    public init(
        store: AppStore,
        title: String = "Select Model & Thinking",
        selectedModel: String,
        selectedThinking: String,
        onApply: @escaping (String, String) -> Void
    ) {
        self.store = store
        self.title = title
        self._selectedModel = State(initialValue: selectedModel)
        self._selectedThinking = State(initialValue: selectedThinking)
        self.onApply = onApply
    }

    private var favoriteSelectors: [String] {
        guard let data = favoriteModelsJSON.data(using: .utf8),
              let list = try? JSONDecoder().decode([String].self, from: data) else { return [] }
        return list
    }

    /// Search puts favorites first, as the web picker does.
    private var filteredModels: [ModelEntry] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return store.availableModels }
        let favs = Set(favoriteSelectors)
        let hits = store.availableModels.filter {
            $0.name.lowercased().contains(q)
                || $0.selector.lowercased().contains(q)
                || $0.provider.lowercased().contains(q)
        }
        return hits.filter { favs.contains($0.selector) } + hits.filter { !favs.contains($0.selector) }
    }

    private var groupedProviders: [String] {
        var seen = Set<String>()
        var out: [String] = []
        for m in filteredModels where !seen.contains(m.provider) {
            seen.insert(m.provider)
            out.append(m.provider)
        }
        return out
    }

    /// Favorites in the order saved (newest first), limited to models the host offers.
    private var favoriteModels: [ModelEntry] {
        let bySelector = Dictionary(store.availableModels.map { ($0.selector, $0) }, uniquingKeysWith: { first, _ in first })
        return favoriteSelectors.compactMap { bySelector[$0] }
    }

    private func toggleFavorite(_ selector: String) {
        var favs = favoriteSelectors
        if let i = favs.firstIndex(of: selector) {
            favs.remove(at: i)
        } else {
            favs.insert(selector, at: 0)
        }
        favoriteModelsJSON = (try? String(data: JSONEncoder().encode(favs), encoding: .utf8)) ?? "[]"
        store.notificationManager.triggerHaptic(.selection)
    }

    @ViewBuilder
    private func modelRow(_ model: ModelEntry) -> some View {
        let isFavorite = favoriteSelectors.contains(model.selector)
        HStack(spacing: OMPSpace.xs) {
            Button {
                selectedModel = model.selector
                onApply(model.selector, selectedThinking)
                dismiss()
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                        HStack(spacing: OMPSpace.xs) {
                            Text(model.name)
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                            if model.fast == true {
                                Text("Fast")
                                    .font(OMPFont.micro.weight(.semibold))
                                    .padding(.horizontal, OMPSpace.xs)
                                    .padding(.vertical, OMPSpace.xxs / 2)
                                    .background(palette.cyan.opacity(0.18), in: Capsule())
                                    .foregroundStyle(palette.cyan)
                                    .fixedSize()
                            }
                        }
                        Text(model.selector)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: OMPSpace.xs)
                    if let ctx = model.contextWindow, ctx > 0 {
                        Text("\(CompanionFormatters.formatTokens(ctx)) ctx")
                            .font(OMPFont.micro.monospacedDigit())
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                    if selectedModel == model.selector {
                        Image(systemName: "checkmark.circle.fill")
                            .font(OMPFont.body)
                            .foregroundStyle(palette.accent)
                            .accessibilityHidden(true)
                    }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selectedModel == model.selector ? .isSelected : [])

            Button {
                toggleFavorite(model.selector)
            } label: {
                Image(systemName: isFavorite ? "star.fill" : "star")
                    .font(OMPFont.body)
                    .foregroundStyle(isFavorite ? palette.amber : palette.muted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(isFavorite ? "Remove \(model.name) from favorites" : "Add \(model.name) to favorites")
            .accessibilityAddTraits(isFavorite ? .isSelected : [])
        }
        .listRowBackground(selectedModel == model.selector ? palette.accentSoft : palette.card)
    }

    private var thinkingOptions: [String] {
        if let entry = store.availableModels.first(where: { $0.selector == selectedModel }),
           let levels = entry.thinking, !levels.isEmpty {
            return levels
        }
        return store.thinkingLevels
    }

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: OMPSpace.sm) {
                            thinkingChip("auto", label: "Auto")
                            ForEach(thinkingOptions, id: \.self) { lvl in
                                thinkingChip(lvl, label: lvl.capitalized)
                            }
                        }
                    }
                    .listRowBackground(palette.card)
                } header: {
                    ModeSheetHeader("Thinking level")
                }

                if store.availableModels.isEmpty {
                    Section {
                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            Text("Loading available models from host…")
                                .font(OMPFont.meta)
                                .foregroundStyle(palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            Button("Refresh Models") {
                                Task { await store.refreshModels() }
                            }
                            .font(OMPFont.body)
                            .frame(minHeight: 44)
                        }
                        .padding(.vertical, OMPSpace.xs)
                    }
                    .listRowBackground(palette.card)
                } else {
                    if searchText.trimmingCharacters(in: .whitespaces).isEmpty, !favoriteModels.isEmpty {
                        Section {
                            ForEach(favoriteModels) { model in
                                modelRow(model)
                            }
                        } header: {
                            ModeSheetHeader("Favorites", systemImage: "star.fill")
                        }
                    }
                    ForEach(groupedProviders, id: \.self) { provider in
                        Section {
                            ForEach(filteredModels.filter { $0.provider == provider }) { model in
                                modelRow(model)
                            }
                        } header: {
                            ModeSheetHeader(verbatim: provider)
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .searchable(text: $searchText, prompt: "Filter models or providers…")
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        onApply(selectedModel, selectedThinking)
                        dismiss()
                    }
                }
            }
            .task {
                if store.availableModels.isEmpty {
                    await store.refreshModels()
                }
            }
        }
    }

    @ViewBuilder
    private func thinkingChip(_ value: String, label: String) -> some View {
        let active = selectedThinking == value || (value == "auto" && selectedThinking.isEmpty)
        Button {
            selectedThinking = value == "auto" ? "" : value
            store.notificationManager.triggerHaptic(.selection)
        } label: {
            Text(label)
                .font(OMPFont.meta.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, OMPSpace.md)
                .padding(.vertical, OMPSpace.xs + OMPSpace.xxs)
                .background(active ? palette.accentSoft : palette.raised, in: Capsule())
                .foregroundStyle(active ? palette.foreground : palette.muted)
                .overlay(Capsule().stroke(active ? palette.accentLine : palette.border, lineWidth: 1))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

// MARK: - Rewind & Branch Sheet

public struct BranchRewindSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary
    public var onPrefillComposer: ((String) -> Void)?

    @State private var messages: [BranchMessageItem] = []
    @State private var isLoading = true
    @State private var errorMessage: String?

    public init(store: AppStore, session: SessionSummary, onPrefillComposer: ((String) -> Void)? = nil) {
        self.store = store
        self.session = session
        self.onPrefillComposer = onPrefillComposer
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }

                Section {
                    Button {
                        Task { await editLast() }
                    } label: {
                        Label("Rewind to Before Last Message (Edit)", systemImage: "pencil.and.outline")
                            .font(OMPFont.body)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    Button {
                        Task { await regenerateLast() }
                    } label: {
                        Label("Regenerate Last Reply", systemImage: "arrow.clockwise")
                            .font(OMPFont.body)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                } header: {
                    ModeSheetHeader("Quick actions")
                }
                .listRowBackground(palette.card)

                Section {
                    if isLoading {
                        SkeletonListPlaceholder(count: 4)
                    } else if messages.isEmpty {
                        Text("No user turns available to branch from yet.")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        ForEach(messages) { item in
                            Button {
                                Task { await branchFrom(entryId: item.entryId) }
                            } label: {
                                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                    Text(item.text)
                                        .font(OMPFont.body)
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(3)
                                    Text("Entry \(item.entryId)")
                                        .font(OMPFont.monoMicro)
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                        }
                    }
                } header: {
                    ModeSheetHeader("Fork before earlier prompt", count: messages.count)
                }
                .listRowBackground(palette.card)
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Rewind & Branch")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task {
                await loadBranchMessages()
            }
        }
    }

    private func loadBranchMessages() async {
        guard let client = store.activeClient else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            messages = try await client.fetchBranchMessages(sessionId: session.id).messages
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func branchFrom(entryId: String) async {
        guard let client = store.activeClient else { return }
        do {
            let res = try await client.branchSession(sessionId: session.id, entryId: entryId)
            store.integrateSession(res.session, from: client)
            if !res.text.isEmpty {
                onPrefillComposer?(res.text)
                if let client = store.activeClient {
                    _ = try? await client.saveDraft(key: session.draftKey, text: res.text)
                }
            }
            store.showToast(String(localized: "Branched session; message placed in composer", bundle: .main))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func editLast() async {
        guard let client = store.activeClient else { return }
        do {
            let res = try await client.editLastMessage(sessionId: session.id)
            store.integrateSession(res.session, from: client)
            if !res.text.isEmpty {
                onPrefillComposer?(res.text)
                _ = try? await client.saveDraft(key: session.draftKey, text: res.text)
            }
            store.showToast(String(localized: "Rewound before last prompt", bundle: .main))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func regenerateLast() async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.regenerateLastMessage(sessionId: session.id)
            store.integrateSession(updated, from: client)
            store.showToast(String(localized: "Regenerating last turn", bundle: .main))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Session Tree Viewer Sheet

public struct TreeViewerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var nodes: [TreeNodeItem] = []
    @State private var leafId: String?
    @State private var isLoading = true
    @State private var errorMessage: String?

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }
                if isLoading {
                    SkeletonListPlaceholder(count: 6)
                        .listRowBackground(palette.card)
                } else if nodes.isEmpty {
                    OMPEmptyStateView(
                        systemImage: "point.3.connected.trianglepath.dotted",
                        title: String(localized: "No Tree Entries", bundle: .main),
                        message: String(localized: "Conversation tree nodes appear once turns are recorded in this session.", bundle: .main)
                    )
                    .listRowBackground(Color.clear)
                } else {
                    ForEach(nodes) { node in
                        HStack(alignment: .top, spacing: OMPSpace.sm) {
                            let indent = CGFloat(min(6, max(0, node.depth ?? 0))) * OMPSpace.md
                            Spacer().frame(width: indent)

                            Circle()
                                .fill(node.onPath == true ? palette.accent : palette.muted.opacity(0.4))
                                .frame(width: 8, height: 8)
                                .padding(.top, OMPSpace.xs + 1)
                                .accessibilityHidden(true)

                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                HStack(spacing: OMPSpace.sm) {
                                    Text(verbatim: node.kind ?? "entry")
                                        .font(OMPFont.monoMicro.weight(.semibold))
                                        .foregroundStyle(node.onPath == true ? palette.accent : palette.muted)
                                        .lineLimit(1)
                                        .fixedSize()
                                    if let label = node.label, !label.isEmpty {
                                        Text(label)
                                            .font(OMPFont.micro.weight(.semibold))
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                            .padding(.horizontal, OMPSpace.xs)
                                            .padding(.vertical, OMPSpace.xxs / 2)
                                            .background(palette.amberSoft, in: Capsule())
                                            .foregroundStyle(palette.amber)
                                    }
                                    if node.id == leafId {
                                        Text("Leaf")
                                            .font(OMPFont.micro.weight(.semibold))
                                            .foregroundStyle(palette.green)
                                            .lineLimit(1)
                                    }
                                    if let forks = node.forks, forks > 1 {
                                        Text("\(forks) branches")
                                            .font(OMPFont.micro)
                                            .foregroundStyle(palette.violet)
                                            .lineLimit(1)
                                    }
                                }
                                if let text = node.text, !text.isEmpty {
                                    Text(text)
                                        .font(OMPFont.meta)
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(3)
                                }
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .listRowBackground(node.onPath == true ? palette.accentSoft : palette.card)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Conversation Tree")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task {
                guard let client = store.activeClient else { return }
                isLoading = true
                defer { isLoading = false }
                do {
                    let res = try await client.fetchTree(sessionId: session.id)
                    nodes = res.nodes ?? []
                    leafId = res.leafId
                } catch {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }
}

// MARK: - Session Stats & HTML Export Sheet

public struct SessionStatsSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var stats: [String: JSONValue] = [:]
    @State private var exportedHtml: String?
    @State private var exportName: String = "omp-session.html"
    @State private var isLoading = true
    @State private var isExporting = false
    @State private var errorMessage: String?

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }

                if isLoading {
                    SkeletonListPlaceholder(count: 5)
                        .listRowBackground(palette.card)
                } else {
                    Section {
                        ForEach(stats.keys.sorted(), id: \.self) { key in
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                Text(key)
                                    .font(OMPFont.meta.weight(.semibold))
                                    .foregroundStyle(palette.muted)
                                Text(stats[key]?.displayString ?? "")
                                    .font(OMPFont.mono)
                                    .foregroundStyle(palette.foreground)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled)
                            }
                            .padding(.vertical, OMPSpace.xxs)
                            .accessibilityElement(children: .combine)
                        }
                    } header: {
                        ModeSheetHeader("Metrics")
                    }
                    .listRowBackground(palette.card)

                    Section {
                        Button {
                            Task { await exportHtml() }
                        } label: {
                            HStack(spacing: OMPSpace.sm) {
                                Label(isExporting ? "Generating HTML…" : "Export Session HTML", systemImage: "square.and.arrow.up")
                                    .font(OMPFont.body)
                                Spacer(minLength: OMPSpace.sm)
                                if isExporting { ProgressView().controlSize(.small) }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .disabled(isExporting || !store.canPerformMutatingActions)

                        if let exportedHtml {
                            ShareLink(item: exportedHtml, preview: SharePreview(exportName)) {
                                Label("Share \(exportName)", systemImage: "square.and.arrow.up.fill")
                                    .font(OMPFont.body)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            #if canImport(UIKit)
                            Button {
                                UIPasteboard.general.string = exportedHtml
                                store.showToast(String(localized: "Copied HTML export", bundle: .main))
                            } label: {
                                Label("Copy Raw HTML", systemImage: "doc.on.doc")
                                    .font(OMPFont.body)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                            }
                            #endif
                        }
                    } header: {
                        ModeSheetHeader("Transcript export")
                    }
                    .listRowBackground(palette.card)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Session Stats")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                guard let client = store.activeClient else { return }
                isLoading = true
                defer { isLoading = false }
                do {
                    stats = try await client.fetchSessionStats(sessionId: session.id).stats
                } catch {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }

    private func exportHtml() async {
        guard let client = store.activeClient else { return }
        isExporting = true
        defer { isExporting = false }
        do {
            let res = try await client.exportSessionHtml(sessionId: session.id)
            exportedHtml = res.html
            exportName = res.name
            store.notificationManager.triggerHaptic(.success)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Provider Usage Sheet

public struct UsagePopoverSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var usage: ProviderUsageResponse?
    @State private var isLoading = true
    @State private var isRefreshing = false
    @State private var activeUsageFetches = 0
    @State private var lastFetchedAt: Date?
    @State private var errorMessage: String?
    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }
                if isLoading && usage == nil {
                    SkeletonListPlaceholder(count: 4)
                        .listRowBackground(palette.card)
                } else if let usage {
                    Section {
                        HStack(spacing: OMPSpace.sm) {
                            let headerModel = [usage.provider, usage.model].filter { !$0.isEmpty }.joined(separator: "/")
                            Text("Usage")
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(palette.foreground)
                                .fixedSize()
                            if !headerModel.isEmpty {
                                Text(verbatim: headerModel)
                                    .font(OMPFont.mono)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .ompFullValue(headerModel)
                            }
                            Spacer(minLength: OMPSpace.sm)
                            if isRefreshing {
                                ProgressView()
                                    .controlSize(.small)
                            }
                        }
                        .frame(minHeight: 32)
                    }
                    .listRowBackground(palette.card)

                    ForEach(usage.providers) { group in
                        Section {
                            if let unavail = group.unavailable, !unavail.isEmpty {
                                Text(UsageFormatting.unavailableMessage(unavail))
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            ForEach(group.accounts) { account in
                                VStack(alignment: .leading, spacing: OMPSpace.sm) {
                                    Text(account.name)
                                        .font(OMPFont.rowTitle)
                                        .foregroundStyle(palette.foreground)
                                        .lineLimit(1)
                                        .truncationMode(.middle)

                                    ForEach(account.notes, id: \.self) { note in
                                        Text(note)
                                            .font(OMPFont.micro)
                                            .foregroundStyle(palette.muted)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }

                                    if let accUnavail = account.unavailable, !accUnavail.isEmpty {
                                        Text(UsageFormatting.unavailableMessage(accUnavail))
                                            .font(OMPFont.meta)
                                            .foregroundStyle(palette.muted)
                                            .fixedSize(horizontal: false, vertical: true)
                                    } else {
                                        ForEach(account.limits) { limit in
                                            usageLimitRow(limit)
                                        }
                                    }
                                }
                                .padding(.vertical, OMPSpace.xs)
                            }
                        } header: {
                            ModeSheetHeader(verbatim: group.provider)
                        }
                        .listRowBackground(palette.card)
                    }

                    Section {
                        HStack(spacing: OMPSpace.sm) {
                            if isRefreshing {
                                ProgressView()
                                    .controlSize(.mini)
                                Text("Refreshing…")
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                            } else if let updated = UsageFormatting.updatedClockLabel(isoString: usage.updatedAt, fallbackDate: lastFetchedAt) {
                                Text(verbatim: updated)
                                    .font(OMPFont.micro.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                                Text("Every 2 min")
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                    .listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .refreshable {
                await loadUsage()
            }
            .navigationTitle("Provider Quotas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Post /usage") {
                        Task {
                            if let client = store.activeClient,
                               let updated = try? await client.sendSessionPrompt(sessionId: session.id, type: "prompt", message: "/usage", control: true) {
                                store.integrateSession(updated, from: client)
                                dismiss()
                            }
                        }
                    }
                    .disabled(!store.canPerformMutatingActions)
                }
            }
            .task(id: session.id) {
                await loadUsage()
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 120_000_000_000)
                    guard !Task.isCancelled else { break }
                    await loadUsage()
                }
            }
        }
    }

    @ViewBuilder
    private func usageLimitRow(_ limit: UsageLimit) -> some View {
        let pct = UsageFormatting.percentage(fraction: limit.fraction)
        let resetText = UsageFormatting.resetLabel(resetsAtMs: limit.resetsAt, fallback: limit.resetLabel)
        let progressValue = pct.map { min(1.0, max(0.0, Double($0) / 100.0)) } ?? 0.0
        let isHot = (pct ?? 0) >= 90

        let labelGroup = HStack(alignment: .firstTextBaseline, spacing: OMPSpace.xs) {
            Text(limit.label)
                .font(OMPFont.meta.weight(.medium))
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
            if let detail = limit.detail, !detail.isEmpty {
                Text(detail)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
            }
        }
        let valueGroup = HStack(alignment: .firstTextBaseline, spacing: OMPSpace.xs) {
            if let resetText, !resetText.isEmpty {
                Text(resetText)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
            }
            if let pct {
                Text("\(pct)%")
                    .font(OMPFont.meta.monospacedDigit().weight(.semibold))
                    .foregroundStyle(isHot ? palette.red : palette.foreground)
                    .accessibilityLabel("\(pct) percent used")
            } else {
                Text(limit.summary)
                    .font(OMPFont.count)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
            }
        }

        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                    labelGroup
                    Spacer(minLength: OMPSpace.xs)
                    valueGroup
                }
                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                    labelGroup
                    valueGroup
                }
            }

            if limit.fraction != nil {
                ProgressView(value: progressValue)
                    .tint(isHot ? palette.red : palette.accent)
            }

            if !limit.notes.isEmpty {
                ForEach(limit.notes, id: \.self) { note in
                    Text(note)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(usageRowAccessibilityLabel(limit: limit, resetText: resetText, pct: pct))
    }

    private func usageRowAccessibilityLabel(limit: UsageLimit, resetText: String?, pct: Int?) -> String {
        var parts = [limit.label]
        if let detail = limit.detail, !detail.isEmpty { parts.append(detail) }
        if let resetText, !resetText.isEmpty { parts.append(resetText) }
        if let pct {
            parts.append("\(pct) percent used")
        } else if !limit.summary.isEmpty {
            parts.append(limit.summary)
        }
        return parts.joined(separator: ", ")
    }

    private func loadUsage() async {
        guard let client = store.activeClient else {
            isLoading = false
            return
        }
        activeUsageFetches += 1
        if usage == nil {
            isLoading = true
        } else {
            isRefreshing = true
        }
        defer {
            activeUsageFetches = max(0, activeUsageFetches - 1)
            if activeUsageFetches == 0 {
                isLoading = false
                isRefreshing = false
            }
        }
        do {
            let next = try await client.fetchUsage(sessionId: session.id)
            usage = next
            lastFetchedAt = Date()
            errorMessage = nil
        } catch {
            if let apiError = error as? CompanionAPIError, apiError.kind == .cancelled { return }
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - OAuth Login Sheet

public struct LoginProvidersSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var providers: [LoginProviderInfo] = []
    @State private var isLoading = true
    @State private var errorMessage: String?

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    public var body: some View {
        NavigationStack {
            List {
                if let errorMessage {
                    Section {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(palette.redSoft)
                }
                if isLoading {
                    SkeletonListPlaceholder(count: 4)
                        .listRowBackground(palette.card)
                } else if providers.isEmpty {
                    Text("OMP has no providers to log in to.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .listRowBackground(palette.card)
                } else {
                    Section {
                        ForEach(providers) { p in
                            Button {
                                Task {
                                    guard let client = store.activeClient else { return }
                                    do {
                                        let updated = try await client.startLogin(sessionId: session.id, provider: p.id)
                                        store.integrateSession(updated, from: client)
                                        store.showToast(String(localized: "Starting \(p.name) login: the sign-in link appears above the chat", bundle: .main))
                                        dismiss()
                                    } catch {
                                        errorMessage = error.localizedDescription
                                    }
                                }
                            } label: {
                                HStack(spacing: OMPSpace.sm) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(p.name)
                                            .font(OMPFont.body)
                                            .foregroundStyle(palette.foreground)
                                            .lineLimit(1)
                                        Text(!p.available ? "Not available with this OMP build" : p.authenticated ? "Logged in · adds another account" : p.id)
                                            .font(OMPFont.meta)
                                            .foregroundStyle(palette.muted)
                                            .lineLimit(1)
                                    }
                                    Spacer(minLength: OMPSpace.sm)
                                    if p.authenticated {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(palette.green)
                                            .accessibilityLabel("Logged in")
                                    }
                                }
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .disabled(!p.available)
                        }
                    } header: {
                        ModeSheetHeader("Providers")
                    } footer: {
                        Text("The sign-in link appears above the chat on every device connected to this companion: open it here, or copy it to sign in elsewhere. With several accounts of one provider, choose which one sessions use in Accounts and quotas.")
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                    }
                    .listRowBackground(palette.card)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Log in to a provider")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .task {
                guard let client = store.activeClient else { return }
                isLoading = true
                defer { isLoading = false }
                do {
                    providers = try await client.fetchLoginProviders(sessionId: session.id).providers
                } catch {
                    errorMessage = error.localizedDescription
                }
            }
        }
    }
}

// MARK: - Section header

/// Sentence-case list/form section header with an optional icon and count (never all caps).
private struct ModeSheetHeader: View {
    @Environment(\.ompPalette) private var palette
    let title: Text
    var count: Int?
    var systemImage: String?

    init(_ title: LocalizedStringKey, count: Int? = nil, systemImage: String? = nil) {
        self.title = Text(title)
        self.count = count
        self.systemImage = systemImage
    }

    init(verbatim title: String) {
        self.title = Text(verbatim: title)
    }

    var body: some View {
        HStack(spacing: OMPSpace.xs) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(OMPFont.micro)
                    .accessibilityHidden(true)
            }
            title
                .font(OMPFont.sectionLabel)
                .lineLimit(1)
                .truncationMode(.middle)
            if let count {
                Text(verbatim: "\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted.opacity(0.8))
                    .padding(.leading, OMPSpace.xxs)
            }
        }
        .foregroundStyle(palette.muted)
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}
