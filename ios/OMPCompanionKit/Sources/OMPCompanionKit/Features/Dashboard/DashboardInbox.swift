import SwiftUI

/// The inbox's queues: every session sits in exactly one of the last three.
enum DashboardInboxQueue: String, CaseIterable, Identifiable {
    case all
    case needsYou
    case working
    case recent

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return String(localized: "All", bundle: .main)
        case .needsYou: return String(localized: "Needs you", bundle: .main)
        case .working: return String(localized: "Working", bundle: .main)
        case .recent: return String(localized: "Recent", bundle: .main)
        }
    }

    var emptyTitle: String {
        switch self {
        case .needsYou: return String(localized: "Nothing Needs You", bundle: .main)
        case .working: return String(localized: "Nothing Running Right Now", bundle: .main)
        case .all, .recent: return String(localized: "No Recent Sessions", bundle: .main)
        }
    }

    var emptyMessage: String {
        switch self {
        case .needsYou: return String(localized: "Questions, failures, reviews and new updates appear here.", bundle: .main)
        case .working: return String(localized: "Sessions appear here while they work.", bundle: .main)
        case .all, .recent: return String(localized: "Sessions that are idle or finished appear here.", bundle: .main)
        }
    }

    var emptySystemImage: String {
        switch self {
        case .needsYou: return "checkmark.circle"
        case .working: return "moon.zzz"
        case .all, .recent: return "clock"
        }
    }
}

struct DashboardInboxSection: Identifiable {
    let queue: DashboardInboxQueue
    let items: [DashboardItem]

    var id: String { queue.id }

    /// Splits recency-sorted `items` into Needs you, Working and Recent, always in that order and with empty queues kept.
    /// Needs you runs questions, failures, reviews, then new updates. Pins lead within each group; recency is otherwise kept.
    static func sections(of items: [DashboardItem]) -> [DashboardInboxSection] {
        var attention = [[DashboardItem]](repeating: [], count: 4)
        var working: [DashboardItem] = []
        var recent: [DashboardItem] = []
        for pinned in [true, false] {
            for item in items where item.isPinned == pinned {
                if item.needsYou {
                    attention[item.attentionRank].append(item)
                } else if item.isWorking {
                    working.append(item)
                } else {
                    recent.append(item)
                }
            }
        }
        return [
            DashboardInboxSection(queue: .needsYou, items: attention.flatMap { $0 }),
            DashboardInboxSection(queue: .working, items: working),
            DashboardInboxSection(queue: .recent, items: recent)
        ]
    }
}

private extension DashboardItem {
    var attentionRank: Int {
        if needsReview { return 0 }
        if status == .error { return 1 }
        if status == .review { return 2 }
        return 3
    }
}

/// What an inbox row says about its session. `glance` is nil for an update not looked at yet, which has no status of its own.
struct DashboardInboxState {
    let glance: SessionGlance?
    let label: String

    init(_ item: DashboardItem, glance: SessionGlance) {
        if item.needsReview {
            self.glance = .waiting
            label = (item.session?.uiRequests?.isEmpty ?? true)
                ? String(localized: "Plan ready for review", bundle: .main)
                : String(localized: "Waiting for answer", bundle: .main)
        } else if item.isUnseen && !item.isReviewish {
            self.glance = nil
            label = String(localized: "New update", bundle: .main)
        } else {
            // A live voice call works while the session itself is idle.
            let shown: SessionGlance = item.isWorking && !item.isReviewish && glance != .starting ? .running : glance
            self.glance = shown
            label = shown.label
        }
    }

    func color(_ palette: OMPPalette) -> Color {
        glance?.color(palette) ?? palette.accent
    }
}

extension DashboardView {
    var inboxSections: [DashboardInboxSection] {
        let key = viewCacheKey()
        if derivedCache.inboxKey != key {
            derivedCache.inbox = DashboardInboxSection.sections(of: filteredItems)
            derivedCache.inboxKey = key
        }
        return derivedCache.inbox
    }

    @ViewBuilder
    func inboxList(_ sections: [DashboardInboxSection]) -> some View {
        let shown = sections.filter { !$0.items.isEmpty && (inboxQueue == .all || $0.queue == inboxQueue) }
        if sections.allSatisfy({ $0.items.isEmpty }) {
            emptyStateSection
        } else if shown.isEmpty {
            Section {
                OMPEmptyStateView(
                    systemImage: inboxQueue.emptySystemImage,
                    title: parsedSearch.isEmpty ? inboxQueue.emptyTitle : emptyStateTitle,
                    message: inboxQueue.emptyMessage,
                    actionTitle: String(localized: "Show All Sessions", bundle: .main)
                ) {
                    inboxQueue = .all
                }
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
        } else {
            // The whole row budget goes down the list, so requests are never folded away to make room for history.
            let limits = sectionRowLimits(shown.map { (key: "inbox:\($0.id)", count: $0.items.count) }, pageSize: Self.totalRowBudget)
            ForEach(shown) { section in
                let key = "inbox:\(section.id)"
                Section {
                    cappedRows(section.items, key: key, limit: limits[key], showFolder: true, inbox: true)
                } header: {
                    inboxSectionHeader(section)
                }
            }
        }
    }

    private func inboxSectionHeader(_ section: DashboardInboxSection) -> some View {
        HStack(spacing: OMPSpace.sm) {
            Text(section.queue.label)
                .font(OMPFont.sectionLabel)
                .foregroundStyle(palette.foreground)
            Text("\(section.items.count)")
                .font(OMPFont.count)
                .foregroundStyle(palette.muted)
            Spacer(minLength: 0)
        }
        .textCase(nil)
        .padding(.horizontal, OMPSpace.md)
        .padding(.vertical, OMPSpace.xs)
        .frame(minHeight: 32)
        .background(palette.surface)
        .listRowInsets(EdgeInsets())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(section.queue.label), \(section.items.count) sessions")
        .accessibilityAddTraits(.isHeader)
    }

    var inboxQueueControl: some View {
        let sections = inboxSections
        return OMPSegmentedControl(
            DashboardInboxQueue.allCases,
            selection: $inboxQueue,
            title: { $0.label },
            count: { queue in
                sections.reduce(0) { queue == .all || $1.queue == queue ? $0 + $1.items.count : $0 }
            },
            onSelect: { _ in store.notificationManager.triggerHaptic(.selection) }
        )
        .accessibilityLabel("Session queue")
    }
}
