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

/// A button on a Needs you row.
enum InboxAction: Equatable {
    /// One of the question's own options.
    case choose(String)
    case confirm(Bool)
    /// Opens the session with the answer field focused.
    case typeAnswer
    case answer
    case reviewPlan
    case retry
    case review
    case markDone
    case open

    var title: String {
        switch self {
        case .choose(let option): return option
        case .confirm(let yes): return yes ? String(localized: "Yes", bundle: .main) : String(localized: "No", bundle: .main)
        case .typeAnswer: return String(localized: "Other answer", bundle: .main)
        case .answer: return String(localized: "Answer", bundle: .main)
        case .reviewPlan: return String(localized: "Review plan", bundle: .main)
        case .retry: return String(localized: "Try again", bundle: .main)
        case .review: return String(localized: "Review", bundle: .main)
        case .markDone: return String(localized: "Mark as done", bundle: .main)
        case .open: return String(localized: "Open", bundle: .main)
        }
    }

    /// It changes the session, so it needs the PC. The others only open a screen.
    var needsConnection: Bool {
        switch self {
        case .choose, .confirm, .retry, .markDone: return true
        case .typeAnswer, .answer, .reviewPlan, .review, .open: return false
        }
    }

    /// Drawn quietly beside the row's main button.
    var isSecondary: Bool {
        switch self {
        case .typeAnswer, .markDone, .open: return true
        case .choose, .confirm, .answer, .reviewPlan, .retry, .review: return false
        }
    }
}

/// What a Needs you row says and offers. The wording is the same on the web.
struct DashboardRequest {
    enum Kind: Equatable {
        case question(UIRequest)
        case plan
        case error
        case review
        /// Something new since the session was last looked at, and nothing to decide.
        case activity
    }

    let kind: Kind
    let title: String
    let detail: String

    init(_ item: DashboardItem) {
        if let request = item.session?.uiRequests?.first {
            kind = .question(request)
            title = request.questionText
            detail = "\(item.title), \(item.folder)"
        } else if item.needsReview {
            kind = .plan
            title = String(localized: "\(item.title) has a plan to review", bundle: .main)
            detail = item.folder
        } else if item.status == .error {
            kind = .error
            title = String(localized: "\(item.title) stopped with an error", bundle: .main)
            let reason = item.session?.error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            detail = reason.isEmpty ? item.folder : "\(item.folder): \(reason)"
        } else if item.status == .review {
            kind = .review
            title = String(localized: "\(item.title) is ready for review", bundle: .main)
            detail = item.folder
        } else {
            kind = .activity
            title = String(localized: "\(item.title) has new activity", bundle: .main)
            detail = item.folder
        }
    }

    /// The row's buttons, the likeliest first.
    var actions: [InboxAction] {
        switch kind {
        case .question(let request):
            switch request.inlineAnswer {
            case .choices(let options, let other): return options.map(InboxAction.choose) + (other ? [.typeAnswer] : [])
            case .confirm: return [.confirm(true), .confirm(false)]
            case .openSession: return [.answer]
            }
        case .plan: return [.reviewPlan]
        case .error: return [.retry, .open]
        case .review: return [.review, .markDone]
        case .activity: return [.open]
        }
    }

    var isQuestion: Bool {
        if case .question = kind { return true }
        return false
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
}

extension DashboardItem {
    /// What a working session is doing right now, or just its state when it does not say; nil for a session that is not working.
    func currentStep(_ state: DashboardInboxState) -> String? {
        guard isWorking else { return nil }
        let step = taskText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return step.isEmpty ? state.label : step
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
                    if section.queue == .needsYou {
                        let limit = limits[key] ?? Self.rowPageSize
                        let firstID = section.items.first?.id
                        let lastID = section.items.prefix(limit).last?.id
                        cappedRows(section.items, key: key, limit: limit) { item in
                            requestRow(item, isFirst: item.id == firstID, isLast: item.id == lastID)
                        }
                    } else {
                        cappedRows(section.items, key: key, limit: limits[key]) { quietRow($0) }
                    }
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
