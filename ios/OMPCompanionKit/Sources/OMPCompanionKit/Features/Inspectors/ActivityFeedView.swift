import SwiftUI

public struct ActivityFeedView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.ompPresentation) private var presentation
    @Bindable var store: AppStore

    private enum SeverityFilter: String, CaseIterable, Identifiable {
        case all
        case errors
        case reviews
        case done

        var id: String { rawValue }

        var title: String {
            switch self {
            case .all: return String(localized: "All", bundle: .main)
            case .errors: return String(localized: "Errors", bundle: .main)
            case .reviews: return String(localized: "Ready", bundle: .main)
            case .done: return String(localized: "Done", bundle: .main)
            }
        }

        /// The activity type this filter keeps; nil keeps every event.
        var type: String? {
            switch self {
            case .all: return nil
            case .errors: return "error"
            case .reviews: return "review"
            case .done: return "done"
            }
        }
    }

    @State private var severity: SeverityFilter = .all
    @State private var selectedProjectId: String = ""
    @State private var searchText: String = ""
    @State private var hasLoaded = false
    @State private var isRefreshing = false

    public init(store: AppStore) {
        self.store = store
    }

    /// Events left by the workspace and search filters, before the severity filter (the segment counts read these).
    private var scopedItems: [ActivityItem] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return store.activityItems.filter { item in
            if !selectedProjectId.isEmpty && item.projectId != selectedProjectId {
                return false
            }
            if !q.isEmpty {
                let projName = store.snapshot.projects.first(where: { $0.id == item.projectId })?.name.lowercased() ?? ""
                return item.text.lowercased().contains(q) || projName.contains(q)
            }
            return true
        }
    }

    private var filteredItems: [ActivityItem] {
        guard let type = severity.type else { return scopedItems }
        return scopedItems.filter { $0.type == type }
    }

    private var isFiltered: Bool {
        severity != .all || !selectedProjectId.isEmpty || !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var body: some View {
        NavigationStack {
            List {
                if !hasLoaded && store.activityItems.isEmpty {
                    SkeletonListPlaceholder(count: 5)
                        .listRowInsets(EdgeInsets(top: OMPSpace.md, leading: OMPSpace.md, bottom: OMPSpace.md, trailing: OMPSpace.md))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                } else if filteredItems.isEmpty {
                    emptyState
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                } else {
                    let items = filteredItems
                    Section {
                        ForEach(items) { item in
                            eventRow(item)
                                .ompListRow(palette, density: density)
                        }
                    } header: {
                        OMPSectionHeader(String(localized: "Events", bundle: .main), count: items.count)
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .safeAreaInset(edge: .top, spacing: 0) {
                filterBar
            }
            .searchable(text: $searchText, prompt: "Search activity events…")
            .refreshable {
                await refresh()
            }
            .navigationTitle("Activity")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if presentation == .sheet {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { dismiss() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if isRefreshing {
                        ProgressView()
                            .controlSize(.small)
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Refreshing activity")
                    } else {
                        Button {
                            Task { await refresh() }
                        } label: {
                            Image(systemName: "arrow.clockwise")
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Refresh activity")
                    }
                }
            }
            .task {
                await refresh()
            }
        }
    }

    // MARK: - Filters

    private var filterBar: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            OMPSegmentedControl(
                SeverityFilter.allCases,
                selection: $severity,
                title: { $0.title },
                count: { filter in
                    guard let type = filter.type else { return nil }
                    return scopedItems.filter { $0.type == type }.count
                }
            )

            if !store.visibleProjects.isEmpty {
                Menu {
                    Picker("Workspace", selection: $selectedProjectId) {
                        Text("All Workspaces").tag("")
                        ForEach(store.visibleProjects) { p in
                            Text(p.name).tag(p.id)
                        }
                    }
                } label: {
                    HStack(spacing: OMPSpace.xs) {
                        Image(systemName: "folder")
                            .font(OMPFont.meta)
                            .accessibilityHidden(true)
                        Text(selectedProjectName)
                            .font(OMPFont.meta.weight(.medium))
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(OMPFont.micro)
                            .accessibilityHidden(true)
                    }
                    .foregroundStyle(selectedProjectId.isEmpty ? palette.muted : palette.foreground)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("Workspace")
                .accessibilityValue(selectedProjectName)
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.top, OMPSpace.xs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.background)
        .overlay(alignment: .bottom) {
            Rectangle()
                .fill(palette.border)
                .frame(height: 1)
        }
    }

    private var selectedProjectName: String {
        if selectedProjectId.isEmpty { return String(localized: "All Workspaces", bundle: .main) }
        return store.visibleProjects.first(where: { $0.id == selectedProjectId })?.name
            ?? String(localized: "All Workspaces", bundle: .main)
    }

    @ViewBuilder
    private var emptyState: some View {
        if isFiltered && !store.activityItems.isEmpty {
            OMPEmptyStateView(
                systemImage: "line.3.horizontal.decrease.circle",
                title: String(localized: "No matching events", bundle: .main),
                message: String(localized: "No events match these filters.", bundle: .main),
                actionTitle: String(localized: "Clear filters", bundle: .main)
            ) {
                severity = .all
                selectedProjectId = ""
                searchText = ""
            }
        } else {
            OMPEmptyStateView(
                systemImage: "bell.slash",
                title: String(localized: "No activity yet", bundle: .main),
                message: String(localized: "Completions, errors, and workspace alerts appear here.", bundle: .main)
            )
        }
    }

    // MARK: - Rows

    private func canOpen(_ item: ActivityItem) -> Bool {
        guard let sid = item.sessionId else { return false }
        return store.snapshot.sessions.contains(where: { $0.id == sid })
    }

    private func eventRow(_ item: ActivityItem) -> some View {
        let openable = canOpen(item)
        return Button {
            open(item)
        } label: {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                ActivityGlyph(type: item.type)

                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(item.text)
                        .font(OMPFont.body)
                        .foregroundStyle(palette.foreground)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)

                    HStack(spacing: OMPSpace.sm) {
                        if let pid = item.projectId,
                           let proj = store.snapshot.projects.first(where: { $0.id == pid }) {
                            Text(proj.name)
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(Color.fromCSS(proj.color))
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        Text(CompanionFormatters.relativeDate(item.at))
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .fixedSize()
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if openable {
                    Image(systemName: "chevron.right")
                        .font(OMPFont.micro.weight(.semibold))
                        .foregroundStyle(palette.muted)
                        .padding(.top, OMPSpace.xxs)
                        .accessibilityHidden(true)
                }
            }
            .padding(.vertical, density.rowVerticalPadding)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(openable ? Text("Opens the session") : Text(verbatim: ""))
    }

    private func open(_ item: ActivityItem) {
        guard let sid = item.sessionId, canOpen(item) else { return }
        // Embedded (a phone tab or the iPad content column): selecting the session switches to it; nothing to dismiss.
        if presentation == .sheet {
            dismiss()
        }
        Task { await store.selectSession(sid, tab: .chat, openDetail: true) }
    }

    private func refresh() async {
        isRefreshing = true
        await store.refreshActivityOnly()
        isRefreshing = false
        hasLoaded = true
    }
}

/// The status glyph of an activity event, drawn like the dashboard's row glance (same symbol and colour for errors,
/// reviews, completions and pauses) but still: an event is a moment, not a working session.
private struct ActivityGlyph: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 16
    let type: String

    private var glance: SessionGlance? {
        switch type {
        case "error": return .error
        case "review": return .review
        case "done": return .done
        case "paused": return .idle
        default: return nil
        }
    }

    var body: some View {
        Group {
            if let glance {
                Image(systemName: glance.systemImage)
                    .font(.system(size: size * 0.72, weight: .semibold))
                    .foregroundStyle(glance.color(palette))
                    .accessibilityLabel(glance.label)
            } else {
                Image(systemName: "bolt.fill")
                    .font(.system(size: size * 0.62, weight: .semibold))
                    .foregroundStyle(palette.accent)
                    .accessibilityLabel("Update")
            }
        }
        .frame(width: size, height: size)
        .padding(.top, OMPSpace.xxs)
    }
}
