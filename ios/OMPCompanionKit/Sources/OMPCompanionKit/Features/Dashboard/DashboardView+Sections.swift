import SwiftUI

extension DashboardView {
    /// Rows shown up front per section, and across all sections together. With 1,000 sessions in "All" every row was built
    /// on each update; sections past the shared budget show a few rows each and a "Show more" button.
    static let rowPageSize = 15
    private static let minRowsPerSection = 5
    static let totalRowBudget = 120

    /// Per-section row limits for this render, in display order. A section the user expanded keeps its own limit; the
    /// others share `totalRowBudget`. Collapsed sections pass a count of 0 and use none of it.
    func sectionRowLimits(_ sections: [(key: String, count: Int)], pageSize: Int = DashboardView.rowPageSize) -> [String: Int] {
        var remaining = Self.totalRowBudget
        var out: [String: Int] = [:]
        for section in sections {
            let limit = rowLimits[section.key] ?? max(Self.minRowsPerSection, min(pageSize, remaining))
            out[section.key] = limit
            remaining = max(0, remaining - min(limit, section.count))
        }
        return out
    }

    @ViewBuilder
    func cappedRows<Row: View>(
        _ items: [DashboardItem],
        key: String,
        limit: Int?,
        @ViewBuilder row: @escaping (DashboardItem) -> Row
    ) -> some View {
        let limit = limit ?? Self.rowPageSize
        let step = 100
        ForEach(items.count > limit ? Array(items.prefix(limit)) : items) { item in
            row(item)
        }
        if items.count > limit {
            Button {
                rowLimits[key] = limit + step
            } label: {
                HStack(spacing: OMPSpace.xs) {
                    Image(systemName: "chevron.down")
                        .accessibilityHidden(true)
                    Text("Show \(min(step, items.count - limit)) more of \(items.count - limit)")
                }
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.accent)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .listRowBackground(Color.clear)
            .listRowInsets(density.listRowInsets)
        }
    }

    /// Status-grouped sections; `groups` is computed once per render by the caller.
    @ViewBuilder
    func timeGroupedSections(_ groups: [TimeGroup]) -> some View {
        if groups.isEmpty {
            emptyStateSection
        } else {
            let timeCounts: [(key: String, count: Int)] = groups.map { g in
                let collapsed = parsedSearch.isEmpty && store.isGroupCollapsed(g.bucket.title)
                return (key: "time:\(g.bucket.id)", count: collapsed ? 0 : g.items.count)
            }
            let limits = sectionRowLimits(timeCounts)
            ForEach(groups) { group in
                let isCollapsed = parsedSearch.isEmpty && store.isGroupCollapsed(group.bucket.title)
                Section {
                    if !isCollapsed {
                        cappedRows(group.items, key: "time:\(group.bucket.id)", limit: limits["time:\(group.bucket.id)"]) {
                            sessionRow($0, showFolder: true)
                        }
                    }
                } header: {
                    timeSectionHeader(group.bucket, count: group.items.count, collapsed: isCollapsed)
                }
            }
        }
    }

    /// Needs-attention and workspace sections. The caller builds `groups` and `attention` once per render and every header
    /// reuses them: rebuilding walks every panel and history session, and doing that per header froze launch.
    @ViewBuilder
    func projectGroupedSections(groups: [ProjectGroup], attention: [DashboardItem]) -> some View {
        if groups.isEmpty && attention.isEmpty {
            emptyStateSection
        } else {
            let attnKey = SidebarLayoutHelper.attentionGroupKey
            let attnCount: Int = (parsedSearch.isEmpty && store.isGroupCollapsed(attnKey)) ? 0 : attention.count
            let groupCounts: [(key: String, count: Int)] = groups.map { g in
                let collapsed = parsedSearch.isEmpty && store.isGroupCollapsed(g.key, legacyProjectID: g.project?.id)
                return (key: "proj:\(g.normKey)", count: collapsed ? 0 : g.items.count)
            }
            let limits = sectionRowLimits([(key: attnKey, count: attnCount)] + groupCounts)
            if !attention.isEmpty {
                let attnCollapsed = parsedSearch.isEmpty && store.isGroupCollapsed(SidebarLayoutHelper.attentionGroupKey)
                Section {
                    if !attnCollapsed {
                        cappedRows(attention, key: SidebarLayoutHelper.attentionGroupKey, limit: limits[SidebarLayoutHelper.attentionGroupKey]) {
                            sessionRow($0, showFolder: true, emphasizeAttention: true)
                        }
                    }
                } header: {
                    attentionSectionHeader(count: attention.count, collapsed: attnCollapsed)
                }
            }

            ForEach(groups) { group in
                let isCollapsed = parsedSearch.isEmpty && store.isGroupCollapsed(group.key, legacyProjectID: group.project?.id)
                Section {
                    if !isCollapsed {
                        if group.items.isEmpty {
                            HStack(spacing: OMPSpace.sm) {
                                Text("No active sessions in \(group.label)")
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(2)
                                Spacer(minLength: OMPSpace.xs)
                                Button("Start") {
                                    store.presentQuickStart(projectPath: group.key)
                                }
                                .font(OMPFont.meta.weight(.semibold))
                                .buttonStyle(.borderless)
                                .frame(minHeight: 44)
                                .disabled(!store.canPerformMutatingActions)
                            }
                            .listRowBackground(Color.clear)
                            .listRowInsets(density.listRowInsets)
                        } else {
                            cappedRows(group.items, key: "proj:\(group.normKey)", limit: limits["proj:\(group.normKey)"]) {
                                sessionRow($0, showFolder: false)
                            }
                        }
                    }
                } header: {
                    projectSectionHeader(group, collapsed: isCollapsed, groups: groups)
                }
            }

            if draggingGroupNormKey != nil && canReorderBase && groups.count > 1 {
                Section {
                    HStack(spacing: OMPSpace.sm) {
                        Image(systemName: "arrow.down.to.line")
                            .font(OMPFont.micro)
                        Text("Drop here to move to bottom")
                            .font(OMPFont.meta.weight(.semibold))
                    }
                    .foregroundStyle(isDropTargetBottom ? palette.accent : palette.muted)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, OMPSpace.sm)
                    .background(
                        RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                            .strokeBorder(
                                isDropTargetBottom ? palette.accent : palette.border,
                                style: StrokeStyle(lineWidth: isDropTargetBottom ? 2 : 1, dash: [5, 4])
                            )
                    )
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                    .dropDestination(for: String.self) { items, _ in
                        isDropTargetBottom = false
                        let sourceKey = items.first ?? draggingGroupNormKey
                        draggingGroupNormKey = nil
                        dropTargetGroupNormKey = nil
                        guard let sourceKey else { return false }
                        store.notificationManager.triggerHaptic(.lightTap)
                        Task {
                            await store.moveGroup(key: sourceKey, beforeKey: nil, visibleKeys: groups.map(\.key), engine: engineFilter)
                        }
                        return true
                    } isTargeted: { targeted in
                        isDropTargetBottom = targeted
                    }
                    .onTapGesture {
                        draggingGroupNormKey = nil
                        dropTargetGroupNormKey = nil
                        isDropTargetBottom = false
                    }
                }
            }
        }
    }

    var allCollapsibleGroupKeys: [String] {
        switch groupBy {
        case .project:
            var keys = orderedProjectGroups.map(\.key)
            if !attentionItems.isEmpty {
                keys.insert(SidebarLayoutHelper.attentionGroupKey, at: 0)
            }
            return keys
        case .time:
            return timeGroups.map(\.bucket.title)
        case .inbox:
            return []
        }
    }

    var emptyStateSection: some View {
        Section {
            OMPEmptyStateView(
                systemImage: filter == .archived ? "archivebox" : "bubble.left.and.bubble.right",
                title: emptyStateTitle,
                message: emptyStateMessage,
                actionTitle: (filter == .all && parsedSearch.isEmpty)
                    ? String(localized: "Start New Session", bundle: .main)
                    : (!focusedWorkspaceNorm.isEmpty ? String(localized: "Show All Workspaces", bundle: .main) : nil)
            ) {
                if !focusedWorkspaceNorm.isEmpty && filter == .all && parsedSearch.isEmpty {
                    focusedWorkspaceNorm = ""
                } else {
                    store.presentQuickStart(projectPath: focusedWorkspaceOriginalPath)
                }
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
    }

    // MARK: - Filter bar and view menu

    /// One tap away under the title: the inbox's queues, or the four-case status filter in the grouped views. The focused
    /// workspace, and in the inbox a status filter set from the view menu, show beside it with a way to clear them.
    var filterBar: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            if groupBy == .inbox {
                inboxQueueControl
                if filter != .all {
                    scopeChip(Text("Showing: \(filter.label)"), clearLabel: "Show all sessions") {
                        filter = .all
                    }
                }
            } else {
                let counts = filterCounts
                OMPSegmentedControl(
                    DashboardSessionFilter.allCases,
                    selection: Binding(get: { filter }, set: { filter = $0 }),
                    title: { $0.label },
                    count: { f in
                        let n = counts[f] ?? 0
                        return (n > 0 || f == .all) ? n : nil
                    },
                    onSelect: { _ in store.notificationManager.triggerHaptic(.selection) }
                )
                .accessibilityLabel("Status filter")
            }

            if let focused = focusedWorkspaceDisplay {
                scopeChip(Text("Focused on \(focused.name)"), swatch: focused.color, clearLabel: "Show all workspaces") {
                    focusedWorkspaceNorm = ""
                }
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.xs)
    }

    private func scopeChip(_ text: Text, swatch: String? = nil, clearLabel: LocalizedStringKey, clear: @escaping () -> Void) -> some View {
        HStack(spacing: OMPSpace.xs) {
            if let swatch {
                RoundedRectangle(cornerRadius: 2, style: .continuous)
                    .fill(Color.fromCSS(swatch))
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
            }
            text
                .font(OMPFont.meta.weight(.medium))
                .foregroundStyle(palette.foreground)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: OMPSpace.xs)
            Button {
                clear()
                store.notificationManager.triggerHaptic(.selection)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(OMPFont.body)
                    .foregroundStyle(palette.muted)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(clearLabel)
        }
        .padding(.leading, OMPSpace.sm)
        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
    }

    private var engineSummary: String {
        switch engineFilter {
        case "omp": return String(localized: "OMP", bundle: .main)
        case ClaudeCode.engine: return String(localized: "Claude Code", bundle: .main)
        case AntigravityCLI.engine: return String(localized: "Antigravity CLI", bundle: .main)
        case CodexCLI.engine: return String(localized: "Codex CLI", bundle: .main)
        default: return String(localized: "All engines", bundle: .main)
        }
    }

    /// "OMP, by project": the engine, grouping and density in one place, the summary showing what is set.
    private var viewSummary: String {
        switch groupBy {
        case .inbox: return String(localized: "\(engineSummary), inbox", bundle: .main)
        case .project: return String(localized: "\(engineSummary), by project", bundle: .main)
        case .time: return String(localized: "\(engineSummary), by status", bundle: .main)
        }
    }

    var viewMenu: some View {
        Menu {
            Picker(selection: $engineFilter) {
                Text("All engines").tag("all")
                Text("OMP").tag("omp")
                Text("Claude Code").tag(ClaudeCode.engine)
                Text("Antigravity CLI").tag(AntigravityCLI.engine)
                Text("Codex CLI").tag(CodexCLI.engine)
            } label: {
                Label("Engine", systemImage: "cpu")
            }
            .pickerStyle(.menu)

            if groupBy == .inbox {
                Picker(selection: Binding(get: { filter }, set: { filter = $0 })) {
                    ForEach(DashboardSessionFilter.allCases) { f in
                        Text(f.label).tag(f)
                    }
                } label: {
                    Label("Status filter", systemImage: "line.3.horizontal.decrease")
                }
                .pickerStyle(.menu)
            }

            Picker(selection: Binding(
                get: { groupByRaw },
                set: { value in
                    withAnimation(OMPMotion.standard(reduceMotion)) { groupByRaw = value }
                }
            )) {
                ForEach(SidebarGroupBy.allCases) { mode in
                    Text(mode.label).tag(mode.rawValue)
                }
            } label: {
                Label("Group by", systemImage: "square.grid.2x2")
            }
            .pickerStyle(.menu)

            Picker(selection: Binding(
                get: { store.density },
                set: { store.density = $0 }
            )) {
                ForEach(OMPDensity.allCases) { d in
                    Label(d.label, systemImage: d.systemImage).tag(d)
                }
            } label: {
                Label("Density", systemImage: store.density.systemImage)
            }
            .pickerStyle(.menu)

            Divider()

            if groupBy == .project {
                Button {
                    let keys = recentGroupOrderKeys
                    Task { await store.sortGroupsByRecent(keysByRecency: keys, engine: engineFilter) }
                } label: {
                    Label("Order by Last Used", systemImage: "arrow.up.arrow.down")
                }
                .disabled(!store.canPerformMutatingActions)
            }

            if groupBy != .inbox {
                Button {
                    Task { await store.setAllGroupsCollapsed(true, keys: allCollapsibleGroupKeys) }
                } label: {
                    Label("Collapse All", systemImage: "rectangle.compress.vertical")
                }
                .disabled(!store.canPerformMutatingActions)

                Button {
                    Task { await store.setAllGroupsCollapsed(false, keys: allCollapsibleGroupKeys) }
                } label: {
                    Label("Expand All", systemImage: "rectangle.expand.vertical")
                }
                .disabled(!store.canPerformMutatingActions)
            }

            if !focusedWorkspaceNorm.isEmpty {
                Button {
                    focusedWorkspaceNorm = ""
                } label: {
                    Label("Show All Workspaces", systemImage: "line.3.horizontal.decrease.circle")
                }
            }
        } label: {
            HStack(spacing: OMPSpace.xs) {
                Text(viewSummary)
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Image(systemName: "chevron.down")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, OMPSpace.sm)
            .frame(minHeight: 32)
            .background(palette.raised, in: Capsule())
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(Text("View options"))
        .accessibilityValue(Text("\(viewSummary), \(store.density.label)"))
    }
}
