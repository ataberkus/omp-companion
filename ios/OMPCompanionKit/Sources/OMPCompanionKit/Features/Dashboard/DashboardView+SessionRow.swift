import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

extension DashboardView {
    @ViewBuilder
    func sessionRow(_ item: DashboardItem, showFolder: Bool, emphasizeAttention: Bool = false, inbox: Bool = false) -> some View {
        let isSelected = horizontalSizeClass == .regular && item.session != nil && store.selectedSessionID == item.session?.id
        let glance = rowGlance(for: item)
        let inboxState = inbox ? DashboardInboxState(item, glance: glance) : nil
        // At accessibility text sizes the title keeps the full width and wraps; the time moves below it.
        let isLargeText = dynamicTypeSize.isAccessibilitySize

        VStack(alignment: .leading, spacing: density.rowLineSpacing) {
            Button {
                openRow(item)
            } label: {
                HStack(alignment: .top, spacing: OMPSpace.sm) {
                    if let inboxState, inboxState.glance == nil {
                        Image(systemName: "text.bubble.fill")
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(inboxState.color(palette))
                            .frame(width: rowGlyphSize, height: rowGlyphSize)
                            .padding(.top, 1)
                    } else {
                        SessionGlanceIndicator(inboxState?.glance ?? glance)
                            .padding(.top, 1)
                    }

                    VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.xs) {
                            Text(item.title)
                                .font(OMPFont.rowTitle.weight(item.isUnseen ? .semibold : .medium))
                                .foregroundStyle(palette.foreground)
                                .lineLimit(isLargeText ? 3 : density.rowTitleLineLimit)
                                .multilineTextAlignment(.leading)

                            if !isLargeText {
                                Spacer(minLength: OMPSpace.xs)
                                pinAndAge(item)
                            }
                        }

                        if emphasizeAttention, let session = item.session, let reason = attentionReason(for: session) {
                            Text(reason)
                                .font(OMPFont.micro.weight(.medium))
                                .foregroundStyle(glance.color(palette))
                                .lineLimit(1)
                        }

                        if let inboxState {
                            inboxStatusLine(item, state: inboxState)
                            if let detail = inboxDetail(item) {
                                Text(detail)
                                    .font(OMPFont.meta)
                                    .foregroundStyle(palette.muted)
                                    .lineLimit(item.needsYou ? 2 : 1)
                                    .multilineTextAlignment(.leading)
                            }
                        } else {
                            metaLine(item, showFolder: showFolder)
                        }

                        if isLargeText {
                            HStack(spacing: OMPSpace.xs) { pinAndAge(item) }
                        }

                        if density.showsRowPreview, let preview = item.preview?.trimmingCharacters(in: .whitespacesAndNewlines), !preview.isEmpty {
                            Text(preview)
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)

            if let session = item.session, session.resolvedSubagentCount > 0 || (!inbox && (session.totalCost ?? 0) > 0) {
                subagentInlineBar(for: session)
                    .padding(.leading, OMPSpace.sm + 16)
            }
        }
        .padding(.vertical, density.rowVerticalPadding)
        .id(item.id)
        .onAppear { scrollMemory.visibleRowIDs.insert(item.id) }
        .onDisappear { scrollMemory.visibleRowIDs.remove(item.id) }
        .ompListRow(palette, density: density, selected: isSelected, tint: emphasizeAttention ? palette.amberSoft.opacity(0.18) : nil)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityLabel(for: item, state: inboxState?.label ?? glance.label, detail: inbox ? inboxDetail(item) : rowStatusLabel(for: item)))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityActions { rowAccessibilityActions(item) }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                togglePin(item)
            } label: {
                Label(item.isPinned ? "Unpin" : "Pin", systemImage: item.isPinned ? "pin.slash" : "pin")
            }
            .tint(palette.violet)
            .disabled(!store.canPerformMutatingActions)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: !(item.session?.isWorking ?? false)) {
            if let session = item.session {
                if session.isWorking {
                    Button(role: .destructive) {
                        stop(session)
                    } label: {
                        Label("Stop", systemImage: "stop.fill")
                    }
                    .disabled(!store.canPerformMutatingActions)
                } else {
                    Button {
                        archive(item)
                    } label: {
                        Label(item.isArchived ? "Restore" : "Archive", systemImage: item.isArchived ? "tray.and.arrow.up" : "archivebox")
                    }
                    .tint(palette.amber)
                    .disabled(!store.canPerformMutatingActions)

                    Button {
                        store.hideSessionWithUndo(session)
                    } label: {
                        Label("Hide", systemImage: "eye.slash")
                    }
                    .tint(palette.muted)
                    .disabled(!store.canPerformMutatingActions)
                }

                Button {
                    renameDraft = session.title
                    renamingSession = session
                } label: {
                    Label("Rename", systemImage: "pencil")
                }
                .tint(palette.cyan)
                .disabled(!store.canPerformMutatingActions)

                // Asks first (requestDelete): never the full swipe, and not a destructive role, so the row stays
                // until the delete is confirmed and done.
                Button {
                    requestDelete(session)
                } label: {
                    Label("Delete", systemImage: "trash")
                }
                .tint(palette.red)
                .disabled(!store.canPerformMutatingActions)
            } else if item.nativeSummary != nil {
                Button {
                    archive(item)
                } label: {
                    Label(item.isArchived ? "Restore" : "Archive", systemImage: item.isArchived ? "tray.and.arrow.up" : "archivebox")
                }
                .tint(palette.amber)
                .disabled(!store.canPerformMutatingActions)
            }
        }
        .contextMenu {
            rowMenu(item)
        } preview: {
            rowPreview(item, glance: glance)
        }
    }

    // MARK: - Row pieces

    func rowGlance(for item: DashboardItem) -> SessionGlance {
        if let session = item.session { return SessionGlance.of(session) }
        return SessionGlance.of(status: item.status, needsInput: false, isWorking: item.isWorking)
    }

    private func ago(_ item: DashboardItem) -> String {
        let compact = SidebarLayoutHelper.formatCompactAgo(item.updatedAt)
        return compact.isEmpty ? CompanionFormatters.relativeDate(item.updatedAt) : compact
    }

    @ViewBuilder
    private func pinAndAge(_ item: DashboardItem) -> some View {
        if item.isPinned {
            Image(systemName: "pin.fill")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(palette.muted)
                .accessibilityHidden(true)
        }
        Text(ago(item))
            .font(OMPFont.count)
            .foregroundStyle(item.isUnseen ? palette.accent : palette.muted)
            .lineLimit(1)
            .fixedSize()
    }

    /// State, then workspace, then tags and model as far as the width and text size allow; the state never truncates
    /// to make room for the rest.
    private func inboxStatusLine(_ item: DashboardItem, state: DashboardInboxState) -> some View {
        let stateText = Text(state.label)
            .font(OMPFont.meta.weight(.semibold))
            .foregroundStyle(state.color(palette))
            .lineLimit(2)
            .multilineTextAlignment(.leading)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: OMPSpace.sm) {
                stateText
                folderLabel(item, font: OMPFont.meta)
                rowTags(item, engineTint: nil)
                modelText(item)
            }
            HStack(spacing: OMPSpace.sm) {
                stateText
                folderLabel(item, font: OMPFont.meta)
                rowTags(item, engineTint: nil)
            }
            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                stateText
                HStack(spacing: OMPSpace.sm) {
                    folderLabel(item, font: OMPFont.meta)
                    rowTags(item, engineTint: nil)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The question asked, the failure, or what the agent is doing right now.
    private func inboxDetail(_ item: DashboardItem) -> String? {
        let text: String?
        if let request = item.session?.uiRequests?.first {
            text = request.title ?? request.message
        } else if item.needsReview {
            text = nil
        } else if item.status == .error {
            text = item.session?.error
        } else {
            text = item.isWorking ? item.taskText : nil
        }
        guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        return trimmed
    }

    private func folderLabel(_ item: DashboardItem, font: Font) -> some View {
        HStack(spacing: OMPSpace.xs) {
            RoundedRectangle(cornerRadius: 2, style: .continuous)
                .fill(Color.fromCSS(item.color))
                .frame(width: 6, height: 6)
            Text(item.folder)
                .font(font.weight(.medium))
                .foregroundStyle(palette.foreground.opacity(0.8))
                .lineLimit(1)
        }
    }

    @ViewBuilder
    private func modelText(_ item: DashboardItem) -> some View {
        if let model = item.modelLabel {
            Text(model)
                .font(OMPFont.monoMicro)
                .foregroundStyle(palette.muted)
                .lineLimit(1)
                .truncationMode(.middle)
        }
    }

    /// Terminal activity, engine, isolation, fork and overlap.
    @ViewBuilder
    private func rowTags(_ item: DashboardItem, engineTint: Color?) -> some View {
        if let live = item.session?._cliLive ?? item.nativeSummary?.live {
            ClaudeLiveBadge(live: live)
        }

        if item.isClaude {
            OMPTag("Claude Code", tint: engineTint)
        } else if item.isAgy {
            OMPTag("Antigravity CLI", tint: engineTint)
        } else if item.isCodex {
            OMPTag("Codex CLI", tint: engineTint)
        }

        if item.isolated {
            if item.session?.isolation == "copy" {
                OMPTag(item.session?.copying == true ? String(localized: "copying…", bundle: .main) : String(localized: "copy", bundle: .main), systemImage: "doc.on.doc", tint: palette.amber, monospaced: true)
                    .accessibilityLabel(item.session?.copying == true ? Text("Copying the folder") : Text("Folder copy"))
            } else {
                OMPTag(String(localized: "worktree", bundle: .main), systemImage: "arrow.triangle.branch", tint: palette.green, monospaced: true)
            }
        }

        if item.forkTip != nil {
            OMPTag(String(localized: "fork", bundle: .main))
        }

        if !item.overlaps.isEmpty {
            OMPTag(String(localized: "overlap", bundle: .main), systemImage: "exclamationmark.triangle.fill", tint: palette.amber)
        }
    }

    /// Folder, what it is doing, engine and isolation tags, model and work time, spaced apart rather than dot-joined.
    @ViewBuilder
    private func metaLine(_ item: DashboardItem, showFolder: Bool) -> some View {
        HStack(spacing: OMPSpace.sm) {
            if showFolder {
                folderLabel(item, font: OMPFont.micro)
                    .layoutPriority(1)
            }

            if let statusLabel = rowStatusLabel(for: item) {
                Text(statusLabel)
                    .font(OMPFont.micro)
                    .foregroundStyle(rowStatusColor(for: item))
                    .lineLimit(1)
                    .layoutPriority(1)
            }

            rowTags(item, engineTint: palette.accent)

            modelText(item)

            Spacer(minLength: 0)

            if let workDuration = item.workDuration {
                Text(workDuration)
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
    }

    private func accessibilityLabel(for item: DashboardItem, state: String, detail: String?) -> Text {
        var parts: [String] = [item.title, state]
        if item.isPinned { parts.append(String(localized: "Pinned", bundle: .main)) }
        if item.isUnseen { parts.append(String(localized: "Updated since you last looked", bundle: .main)) }
        parts.append(item.folder)
        if let detail, detail != state { parts.append(detail) }
        if let model = item.modelLabel { parts.append(model) }
        parts.append(ago(item))
        return Text(parts.joined(separator: ", "))
    }

    @ViewBuilder
    private func rowAccessibilityActions(_ item: DashboardItem) -> some View {
        Button(item.isPinned ? String(localized: "Unpin", bundle: .main) : String(localized: "Pin", bundle: .main)) { togglePin(item) }
        if let session = item.session {
            if session.isWorking {
                Button(String(localized: "Stop", bundle: .main)) { stop(session) }
            } else {
                Button(item.isArchived ? String(localized: "Restore", bundle: .main) : String(localized: "Archive", bundle: .main)) { archive(item) }
                Button(String(localized: "Hide", bundle: .main)) { store.hideSessionWithUndo(session) }
            }
            Button(String(localized: "Rename", bundle: .main)) {
                renameDraft = session.title
                renamingSession = session
            }
            Button(String(localized: "Delete Conversation", bundle: .main)) { requestDelete(session) }
        } else if item.nativeSummary != nil {
            Button(item.isArchived ? String(localized: "Restore", bundle: .main) : String(localized: "Archive", bundle: .main)) { archive(item) }
        }
    }

    @ViewBuilder
    private func rowMenu(_ item: DashboardItem) -> some View {
        if let session = item.session {
            Button {
                Task { await store.selectSession(session.id, tab: .chat) }
            } label: {
                Label("Open Chat", systemImage: "bubble.left.and.bubble.right")
            }
            Button {
                Task { await store.selectSession(session.id, tab: .changes) }
            } label: {
                Label("Inspect Diffs", systemImage: "doc.text.magnifyingglass")
            }
            Button {
                Task { await store.selectSession(session.id, tab: .todos) }
            } label: {
                Label("Todos & Plan", systemImage: "checklist")
            }
            Button {
                Task { await store.selectSession(session.id, tab: .subagents) }
            } label: {
                Label("Subagents", systemImage: "cpu")
            }
            Button {
                treeViewingSession = session
            } label: {
                Label("Conversation Tree", systemImage: "point.3.connected.trianglepath.dotted")
            }
            Divider()
            if session.isWorking {
                Button(role: .destructive) {
                    stop(session)
                } label: {
                    Label("Stop", systemImage: "stop.fill")
                }
                .disabled(!store.canPerformMutatingActions)
            }
            Button {
                togglePin(item)
            } label: {
                Label(item.isPinned ? "Unpin" : "Pin", systemImage: item.isPinned ? "pin.slash" : "pin")
            }
            .disabled(!store.canPerformMutatingActions)
            Button {
                renameDraft = session.title
                renamingSession = session
            } label: {
                Label("Rename", systemImage: "pencil")
            }
            .disabled(!store.canPerformMutatingActions)
            if !session.isWorking {
                Button {
                    archive(item)
                } label: {
                    Label(item.isArchived ? "Restore" : "Archive", systemImage: item.isArchived ? "tray.and.arrow.up" : "archivebox")
                }
                .disabled(!store.canPerformMutatingActions)
                Button(role: .destructive) {
                    store.hideSessionWithUndo(session)
                } label: {
                    Label("Hide from Sidebar", systemImage: "eye.slash")
                }
                .disabled(!store.canPerformMutatingActions)
            }
            Button(role: .destructive) {
                requestDelete(session)
            } label: {
                Label("Delete Conversation…", systemImage: "trash")
            }
            .disabled(!store.canPerformMutatingActions)
        } else if let native = item.nativeSummary {
            Button {
                store.selectedNativeSessionFile = native.file
                store.open(.history)
            } label: {
                Label("Preview & Resume", systemImage: "doc.text.magnifyingglass")
            }
            Button {
                togglePin(item)
            } label: {
                Label(item.isPinned ? "Unpin" : "Pin", systemImage: item.isPinned ? "pin.slash" : "pin")
            }
            .disabled(!store.canPerformMutatingActions)
            Button {
                archive(item)
            } label: {
                Label(item.isArchived ? "Restore" : "Archive", systemImage: item.isArchived ? "tray.and.arrow.up" : "archivebox")
            }
            .disabled(!store.canPerformMutatingActions)
        }
        Divider()
        Button {
            #if canImport(UIKit)
            UIPasteboard.general.string = item.cwd
            #endif
        } label: {
            Label("Copy Path", systemImage: "doc.on.doc")
        }
    }

    /// The long-press preview: everything a truncated row leaves out.
    private func rowPreview(_ item: DashboardItem, glance: SessionGlance) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(spacing: OMPSpace.sm) {
                SessionGlanceIndicator(glance)
                Text(glance.label)
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(glance.color(palette))
                Spacer(minLength: 0)
                Text(ago(item))
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
            }
            Text(item.title)
                .font(OMPFont.title)
                .foregroundStyle(palette.foreground)
                .fixedSize(horizontal: false, vertical: true)
            Text(item.cwd)
                .font(OMPFont.mono)
                .foregroundStyle(palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if item.modelLabel != nil || item.branch != nil {
                HStack(spacing: OMPSpace.sm) {
                    if let model = item.modelLabel {
                        OMPTag(model, systemImage: "cpu", monospaced: true)
                    }
                    if let branch = item.branch, !branch.isEmpty {
                        OMPTag(branch, systemImage: "arrow.triangle.branch", monospaced: true)
                    }
                }
            }
            if let preview = item.preview?.trimmingCharacters(in: .whitespacesAndNewlines), !preview.isEmpty {
                Text(preview)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.foreground.opacity(0.85))
                    .lineLimit(6)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(OMPSpace.lg)
        .frame(width: 320, alignment: .leading)
        .background(palette.card)
        .environment(\.ompPalette, palette)
    }

    // MARK: - Row actions

    private func openRow(_ item: DashboardItem) {
        if let session = item.session {
            Task { await store.selectSession(session.id, tab: .chat, openDetail: true) }
        } else if let native = item.nativeSummary {
            store.selectedNativeSessionFile = native.file
            store.open(.history)
        }
    }

    private func togglePin(_ item: DashboardItem) {
        store.notificationManager.triggerHaptic(.lightTap)
        Task {
            if let session = item.session {
                await store.togglePin(for: session)
            } else if let native = item.nativeSummary {
                await store.setPinned(key: native.panelKey, pinned: !item.isPinned)
            }
        }
    }

    private func archive(_ item: DashboardItem) {
        let key = item.session?.panelKey ?? item.nativeSummary?.panelKey ?? item.key
        let title = item.title
        let archived = !item.isArchived
        Task { await store.setArchivedWithUndo(key: key, archived: archived, title: title) }
    }

    private func stop(_ session: SessionSummary) {
        store.notificationManager.triggerHaptic(.warning)
        Task {
            guard let client = store.activeClient else { return }
            if let updated = try? await client.abortSession(sessionId: session.id, abortRetry: session._retry != nil) {
                store.integrateSession(updated, from: client)
            }
        }
    }

    /// Delete Conversation, from the row's swipe, context menu or accessibility actions: the companion says what it would
    /// remove and keep, and DashboardView's alert shows that for confirmation. Nothing is deleted before it is confirmed.
    func requestDelete(_ session: SessionSummary) {
        store.notificationManager.triggerHaptic(.warning)
        Task {
            if let plan = await store.deleteConversationPlan(session) {
                deleteRequest = DeleteConversationRequest(session: session, plan: plan)
            }
        }
    }

    private func rowStatusLabel(for item: DashboardItem) -> String? {
        guard let status = item.status else { return nil }
        if !(item.session?.uiRequests?.isEmpty ?? true) {
            return String(localized: "Waiting for answer", bundle: .main)
        }
        if item.session?.hasPlanReviewPending == true {
            return String(localized: "Plan ready for review", bundle: .main)
        }
        if let taskText = item.taskText, !taskText.isEmpty {
            return taskText
        }
        switch status {
        case .queued: return String(localized: "Starting", bundle: .main)
        case .running: return String(localized: "Working", bundle: .main)
        case .review: return String(localized: "Ready for review", bundle: .main)
        case .paused: return String(localized: "Idle", bundle: .main)
        case .error: return String(localized: "Error", bundle: .main)
        case .done: return String(localized: "Done", bundle: .main)
        }
    }

    private func rowStatusColor(for item: DashboardItem) -> Color {
        rowGlance(for: item).color(palette)
    }

    @ViewBuilder
    private func subagentInlineBar(for session: SessionSummary) -> some View {
        let hasChildren = !(session.subagentList ?? []).isEmpty
        let isExpanded = expandedSubagentSessions.contains(session.id)
        HStack(spacing: 8) {
            if hasChildren {
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.16)) {
                        if isExpanded {
                            expandedSubagentSessions.remove(session.id)
                        } else {
                            expandedSubagentSessions.insert(session.id)
                        }
                    }
                } label: {
                    Label("\(session.resolvedSubagentCount)", systemImage: isExpanded ? "chevron.down.circle.fill" : "cpu")
                        .font(.caption2.monospaced())
                        .foregroundStyle(palette.cyan)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(palette.raised, in: Capsule())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(isExpanded ? "Collapse subagents" : "Expand subagents")
            } else if session.resolvedSubagentCount > 0 {
                Label("\(session.resolvedSubagentCount)", systemImage: "cpu")
                    .font(.caption2.monospaced())
                    .foregroundStyle(palette.cyan)
            }
            Spacer(minLength: 0)
            if let cost = session.totalCost, cost > 0 {
                Text(CompanionFormatters.formatCost(cost))
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(palette.muted)
            }
        }

        if isExpanded, let subs = session.subagentList, !subs.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(subs.sorted(by: SubagentInfo.latestActivityFirst).prefix(8)) { sub in
                    Button {
                        Task { await store.selectSession(session.id, tab: .subagents, openDetail: true) }
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(sub.isActive ? palette.amber : palette.green)
                                .frame(width: 6, height: 6)
                            Text(sub.agent ?? "subagent")
                                .font(.caption2.monospaced().weight(.semibold))
                                .foregroundStyle(palette.cyan)
                            Text(sub.description ?? sub.status)
                                .font(.caption2)
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                            Spacer()
                        }
                    }
                    .buttonStyle(.borderless)
                }
            }
            .padding(.leading, 10)
            .padding(.top, 2)
        }
    }
}

/// A Delete Conversation waiting for its confirmation (DashboardView's alert).
struct DeleteConversationRequest: Identifiable {
    let session: SessionSummary
    let plan: DeleteConversationPlan
    var id: String { session.id }

    /// Everything the delete removes, its warnings, what it leaves, and that it can't be undone, in the companion's
    /// words (the same lines the dashboard's confirmation lists).
    var confirmationText: String {
        var parts = [String(localized: "This removes:", bundle: .main) + "\n" + plan.removes.map { "• \($0)" }.joined(separator: "\n")]
        if !plan.warnings.isEmpty { parts.append(plan.warnings.joined(separator: "\n")) }
        if !plan.keeps.isEmpty { parts.append(plan.keeps.joined(separator: "\n")) }
        parts.append(String(localized: "This can’t be undone.", bundle: .main))
        return parts.joined(separator: "\n\n")
    }
}
