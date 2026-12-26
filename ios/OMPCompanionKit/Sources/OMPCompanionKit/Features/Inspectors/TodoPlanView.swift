import SwiftUI

public struct TodoPlanView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var newPhaseName: String = ""
    @State private var newTaskContent: String = ""
    @State private var showAddTaskSheet = false
    @State private var showPlanReviewSheet = false
    @State private var isUpdatingTodos = false

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
    }

    private var phases: [TodoPhase] {
        session.todos ?? []
    }

    private var totalTasks: Int {
        phases.reduce(0) { $0 + $1.tasks.count }
    }

    private var completedTasks: Int {
        phases.reduce(0) { $0 + $1.tasks.filter { $0.status == .completed }.count }
    }

    /// Side by side at normal text sizes, stacked at accessibility sizes so nothing squeezes in a narrow column.
    private var adaptiveRowLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: OMPSpace.sm))
            : AnyLayout(HStackLayout(alignment: .center, spacing: OMPSpace.sm))
    }

    public var body: some View {
        List {
            planModeSection

            if session.goal != nil || session._loop != nil || session.advisor != nil {
                orchestrationSection
            }

            Section {
                if phases.isEmpty {
                    OMPEmptyStateView(
                        systemImage: "checklist",
                        title: String(localized: "No tasks yet", bundle: .main),
                        message: String(localized: "When OMP creates a structured implementation plan or task list, phases and items update live here.", bundle: .main),
                        actionTitle: store.canPerformMutatingActions ? String(localized: "Add task", bundle: .main) : nil
                    ) {
                        showAddTaskSheet = true
                    }
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                } else {
                    progressRow
                        .ompListRow(palette, density: density)
                }
            } header: {
                HStack(spacing: OMPSpace.sm) {
                    OMPSectionHeader(String(localized: "Tasks", bundle: .main), count: totalTasks > 0 ? totalTasks : nil)
                    if store.canPerformMutatingActions {
                        Button {
                            showAddTaskSheet = true
                        } label: {
                            Label("Add", systemImage: "plus")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.accent)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add task")
                    }
                }
            }

            ForEach(Array(phases.enumerated()), id: \.offset) { pIdx, phase in
                Section {
                    ForEach(Array(phase.tasks.enumerated()), id: \.offset) { tIdx, task in
                        taskRow(task, phaseIndex: pIdx, taskIndex: tIdx)
                            .ompListRow(palette, density: density)
                    }
                } header: {
                    OMPSectionHeader(phase.name, count: phase.tasks.count)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(palette.background)
        .sheet(isPresented: $showPlanReviewSheet) {
            PlanReviewSheet(store: store, session: session)
        }
        .sheet(isPresented: $showAddTaskSheet) {
            addTaskSheet
        }
    }

    // MARK: - Plan mode

    private var planModeSection: some View {
        Section {
            adaptiveRowLayout {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(session.planMode?.enabled == true ? "Plan mode on" : "Standard execution")
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                    if let wf = session.planMode?.workflow {
                        Text("Workflow: \(wf.capitalized)")
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                    }
                    if let path = session._planReview?.resolvedFilePath ?? session.planMode?.planFilePath, !path.isEmpty {
                        Text(path)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .ompFullValue(path, title: String(localized: "Plan file", bundle: .main))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if session.hasPlanReviewPending {
                    Button {
                        showPlanReviewSheet = true
                    } label: {
                        Text("Review plan")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.accentForeground)
                            .padding(.horizontal, OMPSpace.md)
                            .frame(minHeight: 30)
                            .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .fixedSize()
                } else if session.planMode?.available == true {
                    Button {
                        showPlanReviewSheet = true
                    } label: {
                        Text("Inspect")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .padding(.horizontal, OMPSpace.md)
                            .frame(minHeight: 30)
                            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous).stroke(palette.border, lineWidth: 1))
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .fixedSize()
                }
            }
            .padding(.vertical, density.rowVerticalPadding)
            .ompListRow(palette, density: density)

            if let planMd = session._planReview?.markdownContent, !planMd.isEmpty {
                MarkdownView(text: planMd)
                    .padding(.vertical, density.rowVerticalPadding)
                    .ompListRow(palette, density: density)
            }
        } header: {
            OMPSectionHeader(String(localized: "Plan mode", bundle: .main))
        }
    }

    // MARK: - Orchestration

    private var orchestrationSection: some View {
        Section {
            if let goal = session.goal {
                VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
                    HStack(spacing: OMPSpace.sm) {
                        Label("Goal mode", systemImage: "target")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.green)
                        Spacer(minLength: OMPSpace.sm)
                        OMPTag(goal.status ?? "active", monospaced: true)
                    }
                    if let obj = goal.objective, !obj.isEmpty {
                        Text(obj)
                            .font(OMPFont.body)
                            .foregroundStyle(palette.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let used = goal.tokensUsed, let budget = goal.tokenBudget, budget > 0 {
                        ProgressView(value: min(1.0, Double(used) / Double(budget)))
                            .tint(palette.green)
                        Text("\(CompanionFormatters.formatTokens(used)) / \(CompanionFormatters.formatTokens(budget)) tokens")
                            .font(OMPFont.micro.monospacedDigit())
                            .foregroundStyle(palette.muted)
                    }
                }
                .padding(.vertical, density.rowVerticalPadding)
                .ompListRow(palette, density: density)
            }

            if let loop = session._loop {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Label("Loop: \(loop.state.capitalized)", systemImage: "repeat")
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.cyan)
                    if let desc = loop.description, !desc.isEmpty {
                        Text(desc)
                            .font(OMPFont.body)
                            .foregroundStyle(palette.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let p = loop.prompt, !p.isEmpty {
                        Text(p)
                            .font(OMPFont.mono)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, density.rowVerticalPadding)
                .ompListRow(palette, density: density)
            }

            if let adv = session.advisor, adv.enabled == true {
                HStack(spacing: OMPSpace.sm) {
                    Label("Advisor", systemImage: "eye.trianglebadge.exclamationmark")
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.violet)
                    Spacer(minLength: OMPSpace.sm)
                    let model = adv.model ?? "enabled"
                    Text(model)
                        .font(OMPFont.monoMicro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .ompFullValue(model, title: String(localized: "Advisor model", bundle: .main))
                }
                .frame(minHeight: 44)
                .ompListRow(palette, density: density)
            }
        } header: {
            OMPSectionHeader(String(localized: "Orchestration", bundle: .main))
        }
    }

    // MARK: - Tasks

    private var progressRow: some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            HStack(spacing: OMPSpace.sm) {
                Text("\(completedTasks) of \(totalTasks) tasks completed")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                Spacer(minLength: OMPSpace.sm)
                if totalTasks > 0 {
                    Text("\(Int((Double(completedTasks) / Double(totalTasks)) * 100))%")
                        .font(OMPFont.count)
                        .foregroundStyle(palette.muted)
                }
            }
            if totalTasks > 0 {
                ProgressView(value: Double(completedTasks), total: Double(totalTasks))
                    .tint(palette.green)
            }
        }
        .padding(.vertical, density.rowVerticalPadding)
        .accessibilityElement(children: .combine)
    }

    private func taskRow(_ task: TodoItem, phaseIndex: Int, taskIndex: Int) -> some View {
        let finished = task.status == .completed || task.status == .abandoned
        let tint = colorForTodo(task.status)
        return Button {
            Task { await cycleTaskStatus(phaseIndex: phaseIndex, taskIndex: taskIndex) }
        } label: {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                TodoStatusGlyph(status: task.status)
                    .padding(.top, OMPSpace.xxs)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(task.content)
                        .font(OMPFont.body)
                        .foregroundStyle(finished ? palette.muted : palette.foreground)
                        .strikethrough(finished)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)

                    if let details = task.details, !details.isEmpty {
                        Text(details)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let blocker = task.blocker, !blocker.isEmpty {
                        Text("Blocker: \(blocker)")
                            .font(OMPFont.micro.weight(.semibold))
                            .foregroundStyle(palette.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let notes = task.notes, !notes.isEmpty {
                        ForEach(notes, id: \.self) { note in
                            Text("• \(note)")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if dynamicTypeSize.isAccessibilitySize {
                        OMPTag(task.status.label, tint: tint)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if !dynamicTypeSize.isAccessibilitySize {
                    OMPTag(task.status.label, tint: tint)
                        .fixedSize()
                }
            }
            .padding(.vertical, density.rowVerticalPadding)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Double tap to change status")
        .disabled(isUpdatingTodos || !store.canPerformMutatingActions)
    }

    // MARK: - Add task

    private var addTaskSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Phase Name (e.g. Implementation)", text: $newPhaseName)
                        .listRowBackground(palette.card)
                } header: {
                    OMPSectionHeader(String(localized: "Phase", bundle: .main))
                }
                Section {
                    TextField("Describe task…", text: $newTaskContent, axis: .vertical)
                        .lineLimit(2...5)
                        .listRowBackground(palette.card)
                } header: {
                    OMPSectionHeader(String(localized: "Task", bundle: .main))
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Add task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { showAddTaskSheet = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        Task { await addTodoTask() }
                    }
                    .disabled(newTaskContent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear {
                if newPhaseName.isEmpty {
                    newPhaseName = phases.last?.name ?? "Tasks"
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    /// The same colours the dashboard uses for a session's glance: working, done, error, idle.
    private func colorForTodo(_ status: TodoStatus) -> Color {
        TodoStatusGlyph.glance(for: status)?.color(palette) ?? palette.muted
    }

    private func cycleTaskStatus(phaseIndex: Int, taskIndex: Int) async {
        guard let client = store.activeClient else { return }
        var updatedPhases = phases
        guard updatedPhases.indices.contains(phaseIndex),
              updatedPhases[phaseIndex].tasks.indices.contains(taskIndex) else { return }
        let current = updatedPhases[phaseIndex].tasks[taskIndex].status
        let next: TodoStatus = {
            switch current {
            case .pending: return .inProgress
            case .inProgress: return .completed
            case .completed: return .pending
            case .blocked: return .inProgress
            case .abandoned: return .pending
            }
        }()
        updatedPhases[phaseIndex].tasks[taskIndex].status = next
        isUpdatingTodos = true
        defer { isUpdatingTodos = false }
        do {
            let updatedSession = try await client.setTodos(sessionId: session.id, phases: updatedPhases)
            store.integrateSession(updatedSession, from: client)
            store.notificationManager.triggerHaptic(.selection)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func addTodoTask() async {
        guard let client = store.activeClient else { return }
        let phaseTitle = newPhaseName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Tasks" : newPhaseName.trimmingCharacters(in: .whitespacesAndNewlines)
        let content = newTaskContent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty else { return }

        var updatedPhases = phases
        let item = TodoItem(content: content, status: .pending)
        if let idx = updatedPhases.firstIndex(where: { $0.name.caseInsensitiveCompare(phaseTitle) == .orderedSame }) {
            updatedPhases[idx].tasks.append(item)
        } else {
            updatedPhases.append(TodoPhase(name: phaseTitle, tasks: [item]))
        }

        newTaskContent = ""
        showAddTaskSheet = false
        isUpdatingTodos = true
        defer { isUpdatingTodos = false }
        do {
            let updatedSession = try await client.setTodos(sessionId: session.id, phases: updatedPhases)
            store.integrateSession(updatedSession, from: client)
            store.notificationManager.triggerHaptic(.success)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}

/// A todo's status glyph in the dashboard's glance language: in progress pulses like a working session (not under
/// Reduce Motion), done and blocked use the done and error marks, pending reads idle; abandoned is a quiet dash.
private struct TodoStatusGlyph: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 16
    let status: TodoStatus

    static func glance(for status: TodoStatus) -> SessionGlance? {
        switch status {
        case .pending: return .idle
        case .inProgress: return .running
        case .completed: return .done
        case .blocked: return .error
        case .abandoned: return nil
        }
    }

    var body: some View {
        if let glance = Self.glance(for: status) {
            SessionGlanceIndicator(glance)
        } else {
            Image(systemName: "minus.circle")
                .font(.system(size: size * 0.72, weight: .semibold))
                .foregroundStyle(palette.muted)
                .frame(width: size, height: size)
        }
    }
}
