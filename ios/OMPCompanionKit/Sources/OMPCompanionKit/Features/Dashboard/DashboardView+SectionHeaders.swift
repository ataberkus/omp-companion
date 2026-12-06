import SwiftUI

extension DashboardView {
    @ViewBuilder
    func attentionSectionHeader(count: Int, collapsed: Bool) -> some View {
        Button {
            Task { await store.toggleGroupCollapsed(SidebarLayoutHelper.attentionGroupKey) }
        } label: {
            HStack(spacing: OMPSpace.sm) {
                Image(systemName: collapsed ? "chevron.right" : "chevron.down")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 10)
                Text("Needs you")
                    .font(OMPFont.sectionLabel)
                    .foregroundStyle(palette.foreground)
                Text("\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
                Spacer(minLength: OMPSpace.xs)
                SessionGlanceSummary(glances: attentionItems.map { rowGlance(for: $0) })
            }
            .contentShape(Rectangle())
            .minTouchTarget(36)
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("Needs you, \(count) sessions")
        .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
        .accessibilityHint(collapsed ? "Double tap to expand" : "Double tap to collapse")
    }

    @ViewBuilder
    func timeSectionHeader(_ bucket: SidebarTimeBucket, count: Int, collapsed: Bool) -> some View {
        Button {
            Task { await store.toggleGroupCollapsed(bucket.title) }
        } label: {
            HStack(spacing: OMPSpace.sm) {
                Image(systemName: collapsed ? "chevron.right" : "chevron.down")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(palette.muted)
                    .frame(width: 10)
                if bucket == .pinned {
                    Image(systemName: "pin.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
                Text(bucket.displayTitle)
                    .font(OMPFont.sectionLabel)
                    .foregroundStyle(palette.foreground)
                Text("\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
            .minTouchTarget(36)
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel("\(bucket.displayTitle), \(count) sessions")
        .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
    }

    @ViewBuilder
    func projectSectionHeader(_ group: ProjectGroup, collapsed: Bool, groups: [ProjectGroup]) -> some View {
        let workingCount = group.items.filter { $0.isWorking && !$0.needsReview }.count
        let reviewCount = group.items.filter(\.isReviewish).count
        let unseenCount = group.items.filter(\.isUnseen).count
        let branchText = (group.project?.branch?.isEmpty == false && group.project?.branch != "workspace") ? group.project?.branch : nil
        let isFocused = focusedWorkspaceNorm == group.normKey
        let isDropTarget = dropTargetGroupNormKey == group.normKey && draggingGroupNormKey != group.normKey
        let idx = groups.firstIndex(where: { $0.normKey == group.normKey })
        let canReorder = canReorderBase && groups.count > 1

        let headerRow = HStack(spacing: OMPSpace.xs) {
            Button {
                Task { await store.toggleGroupCollapsed(group.key, legacyProjectID: group.project?.id) }
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: collapsed ? "chevron.right" : "chevron.down")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(palette.muted)
                        .frame(width: 10)
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(Color.fromCSS(group.color))
                        .frame(width: 8, height: 8)
                    Text(group.label)
                        .font(OMPFont.sectionLabel)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if let branch = branchText {
                        Text(branch)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Text("\(group.items.count)")
                        .font(OMPFont.count)
                        .foregroundStyle(palette.muted)
                        .layoutPriority(1)
                    if unseenCount > 0 {
                        OMPCountBadge(unseenCount, tint: palette.accent)
                            .layoutPriority(1)
                            .accessibilityHidden(true)
                    }
                    SessionGlanceSummary(glances: group.items.map { rowGlance(for: $0) })
                        .layoutPriority(1)
                }
                .frame(minHeight: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!store.canPerformMutatingActions)
            .accessibilityLabel(projectHeaderAccessibilityLabel(group: group, working: workingCount, review: reviewCount, unseen: unseenCount))
            .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
            .accessibilityHint(collapsed ? "Double tap to expand" : "Double tap to collapse")

            Spacer(minLength: 4)

            if isFocused {
                Button {
                    focusedWorkspaceNorm = ""
                    store.notificationManager.triggerHaptic(.selection)
                } label: {
                    Image(systemName: "scope")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.accent)
                        .frame(minWidth: 36, minHeight: 36)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .layoutPriority(1)
                .accessibilityLabel("Show all workspaces")
            }

            Button {
                store.presentQuickStart(projectPath: group.key)
            } label: {
                Image(systemName: "plus")
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .frame(minWidth: 36, minHeight: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .layoutPriority(1)
            .disabled(!store.canPerformMutatingActions)
            .accessibilityLabel("New session in \(group.label)")
        }
        .padding(.vertical, 2)
        .overlay(alignment: .top) {
            if isDropTarget {
                Capsule()
                    .fill(palette.accent)
                    .frame(height: 3)
                    .padding(.top, -2)
            }
        }
        .background(isDropTarget ? palette.accentSoft : Color.clear, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
        .contextMenu {
            Button {
                store.presentQuickStart(projectPath: group.key)
            } label: {
                Label("New session here", systemImage: "plus.bubble")
            }
            .disabled(!store.canPerformMutatingActions)

            Button {
                focusedWorkspaceNorm = isFocused ? "" : group.normKey
                store.notificationManager.triggerHaptic(.selection)
            } label: {
                Label(isFocused ? "Show all workspaces" : "Focus this workspace", systemImage: "scope")
            }

            Button {
                Task { await store.toggleGroupCollapsed(group.key, legacyProjectID: group.project?.id) }
            } label: {
                Label(collapsed ? "Expand" : "Collapse", systemImage: collapsed ? "chevron.down" : "chevron.right")
            }
            .disabled(!store.canPerformMutatingActions)

            if canReorder {
                Divider()
                if let idx, idx > 0 {
                    Button {
                        Task {
                            await store.moveGroup(
                                key: group.key,
                                beforeKey: groups.first?.key,
                                visibleKeys: groups.map(\.key),
                                engine: engineFilter
                            )
                        }
                    } label: {
                        Label("Move to top", systemImage: "arrow.up.to.line")
                    }
                    Button {
                        let prev = groups[idx - 1]
                        Task {
                            await store.moveGroup(key: group.key, beforeKey: prev.key, visibleKeys: groups.map(\.key), engine: engineFilter)
                        }
                    } label: {
                        Label("Move up", systemImage: "arrow.up")
                    }
                }
                if let idx, idx < groups.count - 1 {
                    Button {
                        let nextAfter: String? = (idx + 2 < groups.count) ? groups[idx + 2].key : nil
                        Task {
                            await store.moveGroup(key: group.key, beforeKey: nextAfter, visibleKeys: groups.map(\.key), engine: engineFilter)
                        }
                    } label: {
                        Label("Move down", systemImage: "arrow.down")
                    }
                    Button {
                        Task {
                            await store.moveGroup(key: group.key, beforeKey: nil, visibleKeys: groups.map(\.key), engine: engineFilter)
                        }
                    } label: {
                        Label("Move to bottom", systemImage: "arrow.down.to.line")
                    }
                }
            }

            Divider()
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
        } preview: {
            VStack(alignment: .leading, spacing: OMPSpace.sm) {
                HStack(spacing: OMPSpace.sm) {
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(Color.fromCSS(group.color))
                        .frame(width: 10, height: 10)
                    Text(group.label)
                        .font(OMPFont.title)
                        .foregroundStyle(palette.foreground)
                }
                Text(group.project?.path ?? group.key)
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: OMPSpace.md) {
                    Text("\(group.items.count) sessions")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                    if let branch = branchText {
                        OMPTag(branch, systemImage: "arrow.triangle.branch", monospaced: true)
                    }
                    SessionGlanceSummary(glances: group.items.map { rowGlance(for: $0) })
                }
            }
            .padding(OMPSpace.lg)
            .frame(width: 320, alignment: .leading)
            .background(palette.card)
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: "Move to top") {
            guard canReorder else { return }
            Task { await store.moveGroup(key: group.key, beforeKey: groups.first?.key, visibleKeys: groups.map(\.key), engine: engineFilter) }
        }
        .accessibilityAction(named: "Move up") {
            guard canReorder, let idx, idx > 0 else { return }
            Task { await store.moveGroup(key: group.key, beforeKey: groups[idx - 1].key, visibleKeys: groups.map(\.key), engine: engineFilter) }
        }
        .accessibilityAction(named: "Move down") {
            guard canReorder, let idx, idx < groups.count - 1 else { return }
            let nextAfter: String? = (idx + 2 < groups.count) ? groups[idx + 2].key : nil
            Task { await store.moveGroup(key: group.key, beforeKey: nextAfter, visibleKeys: groups.map(\.key), engine: engineFilter) }
        }
        .accessibilityAction(named: "Move to bottom") {
            guard canReorder else { return }
            Task { await store.moveGroup(key: group.key, beforeKey: nil, visibleKeys: groups.map(\.key), engine: engineFilter) }
        }

        if canReorder && !group.normKey.isEmpty {
            headerRow
                .draggable(group.key) {
                    HStack(spacing: 6) {
                        Circle()
                            .fill(Color.fromCSS(group.color))
                            .frame(width: 9, height: 9)
                        Text(group.label)
                            .font(.caption.weight(.bold))
                            .foregroundStyle(palette.foreground)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(palette.raised, in: Capsule())
                    .overlay(Capsule().stroke(palette.accent, lineWidth: 1))
                    .onAppear {
                        draggingGroupNormKey = group.normKey
                        store.notificationManager.triggerHaptic(.lightTap)
                    }
                }
                .dropDestination(for: String.self) { items, _ in
                    let draggedKey = items.first ?? draggingGroupNormKey
                    draggingGroupNormKey = nil
                    dropTargetGroupNormKey = nil
                    isDropTargetBottom = false
                    guard let draggedKey,
                          SidebarLayoutHelper.normalizePathKey(draggedKey) != group.normKey else {
                        return false
                    }
                    store.notificationManager.triggerHaptic(.lightTap)
                    Task {
                        await store.moveGroup(key: draggedKey, beforeKey: group.key, visibleKeys: groups.map(\.key), engine: engineFilter)
                    }
                    return true
                } isTargeted: { targeted in
                    if targeted {
                        dropTargetGroupNormKey = group.normKey
                    } else if dropTargetGroupNormKey == group.normKey {
                        dropTargetGroupNormKey = nil
                    }
                }
        } else {
            headerRow
        }
    }

    private func projectHeaderAccessibilityLabel(group: ProjectGroup, working: Int, review: Int, unseen: Int) -> String {
        var parts = [group.label, String(localized: "\(group.items.count) sessions", bundle: .main)]
        if working > 0 { parts.append(String(localized: "\(working) working", bundle: .main)) }
        if review > 0 { parts.append(String(localized: "\(review) waiting for you", bundle: .main)) }
        if unseen > 0 { parts.append(String(localized: "\(unseen) new", bundle: .main)) }
        return parts.joined(separator: ", ")
    }
}
