import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - CLI Tools & Background Jobs

public struct CliToolsAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var catalog: [String: CliToolCatalogEntry] = [:]
    @State private var jobsById: [String: CliJob] = [:]
    @State private var jobOrder: [String] = []
    @State private var isLoading = false
    @State private var errorMessage: String?

    @State private var selectedToolId: String = ""
    @State private var selectedActionId: String = ""
    @State private var stringValues: [String: String] = [:]
    @State private var boolValues: [String: Bool] = [:]
    @State private var intValues: [String: Int] = [:]
    @State private var cwdInput: String = ""
    @State private var showFolderPicker = false
    @State private var pendingConfirmation: String?
    @State private var inspectingJob: CliJob?
    @State private var pollTask: Task<Void, Never>?

    public init(store: AppStore) {
        self.store = store
    }

    private var sortedToolIds: [String] {
        catalog.keys.sorted { (catalog[$0]?.title ?? $0) < (catalog[$1]?.title ?? $1) }
    }

    private var currentTool: CliToolCatalogEntry? {
        catalog[selectedToolId]
    }

    private var sortedActionIds: [String] {
        (currentTool?.actions.keys.sorted()) ?? []
    }

    private var currentAction: CliToolAction? {
        currentTool?.actions[selectedActionId]
    }

    private var orderedJobs: [CliJob] {
        jobOrder.compactMap { jobsById[$0] }
    }

    public var body: some View {
        List {
            if let errorMessage {
                Section {
                    AdminErrorRow(message: errorMessage) {
                        Task { await pollCli(initial: true) }
                    }
                    .ompFormRow(palette, density: density, background: palette.redSoft)
                }
            }

            if isLoading && catalog.isEmpty {
                Section {
                    SkeletonListPlaceholder(count: 4).listRowBackground(Color.clear)
                }
            } else if !catalog.isEmpty {
                Section {
                    Picker("Tool", selection: $selectedToolId) {
                        ForEach(sortedToolIds, id: \.self) { id in
                            Text(catalog[id]?.title ?? id).tag(id)
                        }
                    }
                    .foregroundStyle(palette.foreground)
                    .onChange(of: selectedToolId) { _, _ in
                        syncDefaultActionAndFields()
                    }
                    .ompFormRow(palette, density: density)

                    if let desc = currentTool?.description, !desc.isEmpty {
                        Text(desc)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .ompFormRow(palette, density: density)
                    }

                    if !sortedActionIds.isEmpty {
                        Picker("Action", selection: $selectedActionId) {
                            ForEach(sortedActionIds, id: \.self) { act in
                                Text(currentTool?.actions[act]?.label ?? act).tag(act)
                            }
                        }
                        .foregroundStyle(palette.foreground)
                        .onChange(of: selectedActionId) { _, _ in
                            resetFieldValues()
                        }
                        .ompFormRow(palette, density: density)
                    }

                    if let action = currentAction {
                        Text(action.command)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.accent)
                            .lineLimit(2)
                            .truncationMode(.middle)
                            .ompFullValue(action.command, title: String(localized: "Command", bundle: .main))
                            .ompFormRow(palette, density: density)

                        ForEach(action.fields) { field in
                            fieldEditor(field)
                                .foregroundStyle(palette.foreground)
                                .tint(palette.accent)
                                .ompFormRow(palette, density: density)
                        }

                        if action.cwd != nil {
                            HStack(spacing: OMPSpace.xs) {
                                TextField(action.cwd == "required" ? "Working directory (required)" : "Working directory (optional)", text: $cwdInput)
                                    .font(OMPFont.mono)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                OMPIconButton("folder", label: String(localized: "Browse folders", bundle: .main), tint: palette.accent) {
                                    showFolderPicker = true
                                }
                            }
                            .ompFormRow(palette, density: density)
                        }

                        Button {
                            triggerRun(action)
                        } label: {
                            Label("Run \(action.label)", systemImage: "play.fill")
                                .font(OMPFont.rowTitle)
                                .foregroundStyle(store.canPerformMutatingActions ? palette.accent : palette.muted)
                        }
                        .disabled(!store.canPerformMutatingActions)
                        .ompFormRow(palette, density: density)
                    }
                } header: {
                    AdminSectionHeader("Run an OMP CLI tool")
                }
            } else {
                Section {
                    OMPEmptyStateView(
                        systemImage: "wrench.and.screwdriver",
                        title: String(localized: "No CLI tools yet", bundle: .main),
                        message: String(localized: "The host has not reported its OMP CLI tools. Pull to refresh.", bundle: .main)
                    )
                    .listRowBackground(Color.clear)
                }
            }

            Section {
                if orderedJobs.isEmpty {
                    Text("No CLI jobs run in this companion session yet.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .ompFormRow(palette, density: density)
                } else {
                    ForEach(orderedJobs) { job in
                        jobRow(job)
                            .ompFormRow(palette, density: density)
                    }
                }
            } header: {
                AdminSectionHeader("Recent and running jobs", count: orderedJobs.count)
            }
        }
        .ompAdminForm(palette)
        .refreshable {
            await pollCli(initial: true)
        }
        .navigationTitle("OMP CLI tools")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await pollCli(initial: true)
            pollTask = Task {
                while !Task.isCancelled {
                    let hasRunning = orderedJobs.contains(where: { $0.status == "running" })
                    try? await Task.sleep(nanoseconds: hasRunning ? 1_200_000_000 : 5_000_000_000)
                    guard !Task.isCancelled else { break }
                    await pollCli(initial: false)
                }
            }
        }
        .onDisappear {
            pollTask?.cancel()
            pollTask = nil
        }
        .sheet(isPresented: $showFolderPicker) {
            HostDirectoryPickerSheet(store: store, initialPath: cwdInput) { chosen in
                cwdInput = chosen
            }
        }
        .sheet(item: $inspectingJob) { job in
            let liveJob = jobsById[job.id] ?? job
            CliJobOutputSheet(job: liveJob, canMutate: store.canPerformMutatingActions) {
                Task { await stopJob(liveJob) }
            }
        }
        .alert("Confirm Command", isPresented: Binding(
            get: { pendingConfirmation != nil },
            set: { if !$0 { pendingConfirmation = nil } }
        )) {
            Button("Run Command", role: .destructive) {
                pendingConfirmation = nil
                Task { await executeCurrentAction() }
            }
            Button("Cancel", role: .cancel) { pendingConfirmation = nil }
        } message: {
            Text(pendingConfirmation ?? "")
        }
    }

    @ViewBuilder
    private func fieldEditor(_ field: CliToolField) -> some View {
        switch field.type {
        case "bool":
            Toggle(field.label, isOn: Binding(
                get: { boolValues[field.name] ?? field.default?.boolValue ?? false },
                set: { boolValues[field.name] = $0 }
            ))
        case "int":
            let low = field.min ?? 0
            let high = max(low, field.max ?? 1_000_000)
            let val = intValues[field.name] ?? Int(field.default?.doubleValue ?? Double(low))
            Stepper(value: Binding(
                get: { val },
                set: { intValues[field.name] = $0 }
            ), in: low...high) {
                HStack(spacing: OMPSpace.sm) {
                    Text(field.label)
                        .font(OMPFont.body)
                    Spacer(minLength: OMPSpace.xs)
                    Text(verbatim: "\(val)")
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.accent)
                }
            }
        case "select":
            let options = field.options ?? []
            Picker(field.label, selection: Binding(
                get: { stringValues[field.name] ?? field.default?.stringValue ?? options.first ?? "" },
                set: { stringValues[field.name] = $0 }
            )) {
                ForEach(options, id: \.self) { opt in
                    Text(opt.isEmpty ? "(Default)" : opt).tag(opt)
                }
            }
        case "model":
            Picker(field.label, selection: Binding(
                get: { stringValues[field.name] ?? "" },
                set: { stringValues[field.name] = $0 }
            )) {
                Text("Default").tag("")
                ForEach(store.availableModels) { m in
                    Text(m.name).tag(m.selector)
                }
            }
        case "session":
            Picker(field.label, selection: Binding(
                get: { stringValues[field.name] ?? "" },
                set: { stringValues[field.name] = $0 }
            )) {
                Text("Select Session…").tag("")
                ForEach(store.nativeSessions.prefix(40)) { s in
                    Text(s.title ?? URL(fileURLWithPath: s.file).lastPathComponent).tag(s.file)
                }
            }
        case "dir":
            TextField(field.placeholder ?? field.label, text: Binding(
                get: { stringValues[field.name] ?? "" },
                set: { stringValues[field.name] = $0 }
            ))
            .font(OMPFont.mono)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        default:
            TextField(
                field.placeholder ?? (field.required == true ? "\(field.label) (required)" : field.label),
                text: Binding(
                    get: { stringValues[field.name] ?? field.default?.stringValue ?? "" },
                    set: { stringValues[field.name] = $0 }
                )
            )
            .font(OMPFont.mono)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        }
    }

    /// A job: tap opens its full output; a running one shows Stop.
    private func jobRow(_ job: CliJob) -> some View {
        let tint = jobStatusColor(job.status)
        return VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            Button {
                inspectingJob = job
            } label: {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                        Circle()
                            .fill(tint)
                            .frame(width: 7, height: 7)
                            .accessibilityHidden(true)
                        Text(job.command ?? "\(job.tool ?? "omp") \(job.action ?? "")")
                            .font(OMPFont.mono.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .lineLimit(2)
                            .truncationMode(.middle)
                        Spacer(minLength: OMPSpace.xs)
                        OMPTag(jobStatusLabel(job.status), tint: tint)
                    }

                    if let out = job.output, !out.isEmpty {
                        Text(SGRParser.stripANSI(out))
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(density == .compact ? 2 : 3)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Shows the full output")

            if job.status == "running" {
                HStack(spacing: OMPSpace.sm) {
                    ProgressView().controlSize(.mini)
                    Text("Running…")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.amber)
                    Spacer(minLength: OMPSpace.xs)
                    Button("Stop", role: .destructive) {
                        Task { await stopJob(job) }
                    }
                    .font(OMPFont.meta.weight(.semibold))
                    .buttonStyle(.borderless)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
            }
        }
    }

    private func jobStatusLabel(_ status: String) -> String {
        switch status {
        case "running": return String(localized: "Running", bundle: .main)
        case "done": return String(localized: "Done", bundle: .main)
        case "error": return String(localized: "Error", bundle: .main)
        default: return status.capitalized
        }
    }

    private func syncDefaultActionAndFields() {
        selectedActionId = sortedActionIds.first ?? ""
        resetFieldValues()
    }

    private func resetFieldValues() {
        stringValues = [:]
        boolValues = [:]
        intValues = [:]
        if let action = currentAction {
            for f in action.fields {
                if let b = f.default?.boolValue { boolValues[f.name] = b }
                if let s = f.default?.stringValue { stringValues[f.name] = s }
                if let d = f.default?.doubleValue { intValues[f.name] = Int(d) }
                if f.type == "select", stringValues[f.name] == nil, let first = f.options?.first {
                    stringValues[f.name] = first
                }
            }
        }
        if cwdInput.isEmpty {
            cwdInput = store.selectedSession?.cwd ?? store.visibleProjects.first?.path ?? ""
        }
    }

    private func triggerRun(_ action: CliToolAction) {
        if let msg = action.confirm {
            if let cond = action.confirmIf {
                if boolValues[cond] == true {
                    pendingConfirmation = msg
                    return
                }
            } else {
                pendingConfirmation = msg
                return
            }
        }
        Task { await executeCurrentAction() }
    }

    private func executeCurrentAction() async {
        guard let client = store.activeClient, let action = currentAction else { return }
        var values: [String: Any] = [:]
        for field in action.fields {
            switch field.type {
            case "bool":
                if boolValues[field.name] == true {
                    values[field.name] = true
                }
            case "int":
                if let val = intValues[field.name] {
                    values[field.name] = val
                }
            default:
                if let raw = stringValues[field.name]?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
                    values[field.name] = raw
                }
            }
        }

        let trimmedCwd = cwdInput.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let job = try await client.runCli(
                tool: selectedToolId,
                action: selectedActionId,
                values: values,
                cwd: (action.cwd != nil && !trimmedCwd.isEmpty) ? trimmedCwd : nil
            )
            jobsById[job.id] = job
            jobOrder.removeAll { $0 == job.id }
            jobOrder.insert(job.id, at: 0)
            store.showToast(String(localized: "Started \(action.label)", bundle: .main))
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func stopJob(_ job: CliJob) async {
        guard let client = store.activeClient else { return }
        do {
            let updated = try await client.stopCli(id: job.id)
            jobsById[updated.id] = updated
            store.showToast(String(localized: "Stopped job", bundle: .main))
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }

    private func pollCli(initial: Bool) async {
        guard let client = store.activeClient else { return }
        if initial && catalog.isEmpty { isLoading = true }
        defer { isLoading = false }
        let have = jobOrder.compactMap { id -> String? in
            guard let rev = jobsById[id]?.rev else { return nil }
            return "\(id).\(rev)"
        }
        do {
            let res = try await client.fetchCli(revs: true, have: have, includeCatalog: catalog.isEmpty)
            if let tools = res.tools {
                catalog = tools
                if selectedToolId.isEmpty, let first = tools.keys.sorted().first {
                    selectedToolId = first
                    syncDefaultActionAndFields()
                }
            }
            var nextOrder: [String] = []
            for job in res.jobs {
                nextOrder.append(job.id)
                if job.unchanged == true, let existing = jobsById[job.id] {
                    jobsById[job.id] = existing
                } else {
                    jobsById[job.id] = job
                }
            }
            jobOrder = nextOrder
            errorMessage = nil
        } catch {
            if catalog.isEmpty { errorMessage = error.localizedDescription }
        }
    }

    private func jobStatusColor(_ status: String) -> Color {
        switch status {
        case "running": return palette.amber
        case "done": return palette.green
        default: return palette.red
        }
    }
}

private struct CliJobOutputSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    let job: CliJob
    let canMutate: Bool
    let onStop: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView([.vertical, .horizontal]) {
                VStack(alignment: .leading, spacing: OMPSpace.sm) {
                    Text(job.command ?? "omp")
                        .font(OMPFont.mono.weight(.semibold))
                        .foregroundStyle(palette.accent)
                        .textSelection(.enabled)
                    Text(SGRParser.stripANSI(job.output ?? String(localized: "(waiting for output…)", bundle: .main)))
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.foreground)
                        .textSelection(.enabled)
                }
                .padding(OMPSpace.lg)
            }
            .background(palette.codeBackground)
            .navigationTitle("Job output")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if job.status == "running" {
                        Button("Stop", role: .destructive, action: onStop)
                            .disabled(!canMutate)
                    }
                    #if canImport(UIKit)
                    Button {
                        UIPasteboard.general.string = SGRParser.stripANSI(job.output ?? "")
                    } label: {
                        Image(systemName: "doc.on.doc")
                    }
                    .accessibilityLabel("Copy output")
                    #endif
                }
            }
        }
    }
}
