import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// One scale for every screen, the same one the web Control Room uses (app.css --sp-*, --r-*, --fs-*, --row-py):
// spacing, radius, type, motion and the two densities. Fonts stay Dynamic Type text styles so every size scales.

public enum OMPSpace {
    public static let xxs: CGFloat = 2
    public static let xs: CGFloat = 4
    public static let sm: CGFloat = 8
    public static let md: CGFloat = 12
    public static let lg: CGFloat = 16
    public static let xl: CGFloat = 24
    public static let xxl: CGFloat = 32
}

public enum OMPRadius {
    public static let xs: CGFloat = 4
    public static let sm: CGFloat = 6
    public static let md: CGFloat = 8
    public static let lg: CGFloat = 10
    public static let xl: CGFloat = 14
}

public enum OMPFont {
    /// Screen and sheet titles inside content (navigation titles use the system style).
    public static let title: Font = .headline
    /// A list row's primary line.
    public static let rowTitle: Font = .subheadline.weight(.medium)
    public static let body: Font = .subheadline
    /// Secondary lines: folder, status, model.
    public static let meta: Font = .caption
    public static let micro: Font = .caption2
    /// Section headers: sentence case, never all caps.
    public static let sectionLabel: Font = .footnote.weight(.semibold)
    public static let mono: Font = .caption.monospaced()
    public static let monoMicro: Font = .caption2.monospaced()
    public static let count: Font = .caption2.monospacedDigit().weight(.medium)
}

public enum OMPMotion {
    /// The web's --dur/--ease: short and calm. Nil under Reduce Motion.
    public static func standard(_ reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .easeOut(duration: 0.16)
    }

    public static func spring(_ reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.88)
    }
}

/// Compact (the default, like the web) or comfortable. Applies to lists, the transcript and tool cards.
public enum OMPDensity: String, CaseIterable, Identifiable, Sendable {
    case compact
    case comfortable

    public static let defaultsKey = "omp-density"

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .compact: return String(localized: "Compact", bundle: .main)
        case .comfortable: return String(localized: "Comfortable", bundle: .main)
        }
    }

    public var systemImage: String {
        switch self {
        case .compact: return "rectangle.compress.vertical"
        case .comfortable: return "rectangle.expand.vertical"
        }
    }

    public var toggled: OMPDensity { self == .compact ? .comfortable : .compact }

    /// Vertical padding inside a list row (web --row-py 6 / 9 px, less the List's own inset).
    public var rowVerticalPadding: CGFloat { self == .compact ? 3 : 7 }
    /// Space between a row's lines.
    public var rowLineSpacing: CGFloat { self == .compact ? 2 : 4 }
    public var listRowInsets: EdgeInsets {
        EdgeInsets(top: rowVerticalPadding, leading: OMPSpace.md, bottom: rowVerticalPadding, trailing: OMPSpace.md)
    }
    /// Gap between transcript entries (web --thread-gap 16 / 20 px, scaled to a phone).
    public var transcriptSpacing: CGFloat { self == .compact ? 10 : 16 }
    /// Inner padding of message bubbles, tool cards and other cards.
    public var cardPadding: CGFloat { self == .compact ? 8 : 12 }
    /// Settings-style rows (web --set-row-py 10 / 14 px).
    public var formRowVerticalPadding: CGFloat { self == .compact ? 2 : 6 }
    /// Comfortable rows show a last-message preview line; compact rows leave it to the context-menu preview.
    public var showsRowPreview: Bool { self == .comfortable }
    /// Title lines in a session row.
    public var rowTitleLineLimit: Int { self == .compact ? 1 : 2 }
}

/// Whether a screen is presented as a sheet (it shows its own Done button) or embedded in the app's navigation
/// (a phone tab or the iPad sidebar's content column, where Done would have nothing to close).
public enum OMPPresentation: Sendable {
    case sheet
    case embedded
}

private struct OMPDensityKey: EnvironmentKey {
    static let defaultValue: OMPDensity = .compact
}

private struct OMPPresentationKey: EnvironmentKey {
    static let defaultValue: OMPPresentation = .sheet
}

public extension EnvironmentValues {
    var ompDensity: OMPDensity {
        get { self[OMPDensityKey.self] }
        set { self[OMPDensityKey.self] = newValue }
    }

    var ompPresentation: OMPPresentation {
        get { self[OMPPresentationKey.self] }
        set { self[OMPPresentationKey.self] = newValue }
    }
}

/// The app's top-level places: tabs on a phone, the sidebar on iPad.
public enum AppSection: String, CaseIterable, Identifiable, Hashable, Sendable {
    case sessions
    case activity
    case history
    case workspaces
    case settings

    public static let defaultsKey = "omp.section"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .sessions: return String(localized: "Sessions", bundle: .main)
        case .activity: return String(localized: "Activity", bundle: .main)
        case .history: return String(localized: "History", bundle: .main)
        case .workspaces: return String(localized: "Workspaces", bundle: .main)
        case .settings: return String(localized: "Settings", bundle: .main)
        }
    }

    public var systemImage: String {
        switch self {
        case .sessions: return "bubble.left.and.bubble.right"
        case .activity: return "bell"
        case .history: return "clock.arrow.circlepath"
        case .workspaces: return "folder"
        case .settings: return "gearshape"
        }
    }

    /// ⌘0 and the existing ⌘6–⌘9.
    public var shortcutKey: Character {
        switch self {
        case .sessions: return "0"
        case .activity: return "6"
        case .history: return "7"
        case .workspaces: return "8"
        case .settings: return "9"
        }
    }
}

// MARK: - Status glance

/// What a session is doing, read at a glance from a row's leading edge and summed in section headers (web: the row
/// status dot and the group header counts).
public enum SessionGlance: String, CaseIterable, Identifiable, Sendable {
    case waiting
    case error
    case running
    case starting
    case review
    case done
    case idle
    case history

    public var id: String { rawValue }

    public static func of(status: SessionStatus?, needsInput: Bool, isWorking: Bool) -> SessionGlance {
        guard let status else { return .history }
        if needsInput { return .waiting }
        switch status {
        case .error: return .error
        case .running: return .running
        case .queued: return .starting
        case .review: return .review
        case .done: return .done
        case .paused: return isWorking ? .running : .idle
        }
    }

    public static func of(_ session: SessionSummary) -> SessionGlance {
        of(
            status: session.status,
            needsInput: !(session.uiRequests?.isEmpty ?? true) || session.hasPlanReviewPending,
            isWorking: session.isWorking
        )
    }

    public var label: String {
        switch self {
        case .waiting: return String(localized: "Waiting for you", bundle: .main)
        case .error: return String(localized: "Error", bundle: .main)
        case .running: return String(localized: "Working", bundle: .main)
        case .starting: return String(localized: "Starting", bundle: .main)
        case .review: return String(localized: "Ready for review", bundle: .main)
        case .done: return String(localized: "Done", bundle: .main)
        case .idle: return String(localized: "Idle", bundle: .main)
        case .history: return String(localized: "History", bundle: .main)
        }
    }

    public var systemImage: String {
        switch self {
        case .waiting: return "questionmark.circle.fill"
        case .error: return "exclamationmark.circle.fill"
        case .running: return "arrow.triangle.2.circlepath"
        case .starting: return "circle.dashed"
        case .review: return "checkmark.circle"
        case .done: return "checkmark.circle.fill"
        case .idle: return "circle"
        case .history: return "clock"
        }
    }

    public func color(_ palette: OMPPalette) -> Color {
        switch self {
        case .waiting: return palette.amber
        case .error: return palette.red
        case .running, .starting: return palette.green
        case .review: return palette.accent
        case .done, .idle, .history: return palette.muted
        }
    }

    /// Counted in section headers; quiet states are left out so a header reads only what needs a look.
    public var isSummarized: Bool {
        switch self {
        case .waiting, .error, .running, .review: return true
        default: return false
        }
    }
}

/// The leading-edge status glyph of a row. Only a working session moves, and not under Reduce Motion.
public struct SessionGlanceIndicator: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 16
    public let glance: SessionGlance

    public init(_ glance: SessionGlance) {
        self.glance = glance
    }

    public var body: some View {
        Image(systemName: glance.systemImage)
            .font(.system(size: size * 0.8, weight: .semibold))
            .foregroundStyle(glance.color(palette))
            .symbolEffect(.pulse, options: .repeating, isActive: glance == .running && !reduceMotion)
            .frame(width: size, height: size)
            .accessibilityLabel(glance.label)
    }
}

/// Section-header counts of the states that need a look: `● 2  ? 1  ! 1`.
public struct SessionGlanceSummary: View {
    @Environment(\.ompPalette) private var palette
    public let counts: [SessionGlance: Int]

    public init(counts: [SessionGlance: Int]) {
        self.counts = counts
    }

    public init<S: Sequence>(glances: S) where S.Element == SessionGlance {
        var out: [SessionGlance: Int] = [:]
        for g in glances where g.isSummarized { out[g, default: 0] += 1 }
        self.counts = out
    }

    public var body: some View {
        HStack(spacing: OMPSpace.sm) {
            ForEach(SessionGlance.allCases.filter { $0.isSummarized && (counts[$0] ?? 0) > 0 }) { glance in
                HStack(spacing: 3) {
                    Image(systemName: glance.systemImage)
                        .font(OMPFont.micro.weight(.semibold))
                    Text("\(counts[glance] ?? 0)")
                        .font(OMPFont.count)
                }
                .foregroundStyle(glance.color(palette))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        SessionGlance.allCases
            .filter { $0.isSummarized && (counts[$0] ?? 0) > 0 }
            .map { "\(counts[$0] ?? 0) \($0.label)" }
            .joined(separator: ", ")
    }
}

// MARK: - Building blocks

/// A sentence-case section label with an optional count, the one header style every list uses.
public struct OMPSectionHeader: View {
    @Environment(\.ompPalette) private var palette
    public let title: String
    public var count: Int?

    public init(_ title: String, count: Int? = nil) {
        self.title = title
        self.count = count
    }

    public var body: some View {
        HStack(spacing: OMPSpace.sm) {
            Text(title)
                .font(OMPFont.sectionLabel)
                .foregroundStyle(palette.muted)
                .textCase(nil)
            if let count {
                Text("\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A small quiet tag: engine, worktree, fork, model.
public struct OMPTag: View {
    @Environment(\.ompPalette) private var palette
    public let text: String
    public var systemImage: String?
    public var tint: Color?
    public var monospaced: Bool

    public init(_ text: String, systemImage: String? = nil, tint: Color? = nil, monospaced: Bool = false) {
        self.text = text
        self.systemImage = systemImage
        self.tint = tint
        self.monospaced = monospaced
    }

    public var body: some View {
        HStack(spacing: 3) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(OMPFont.micro.weight(.semibold))
                    .imageScale(.small)
                    .accessibilityHidden(true)
            }
            Text(text)
                .font(monospaced ? OMPFont.monoMicro : OMPFont.micro.weight(.medium))
                .lineLimit(1)
        }
        .padding(.horizontal, 5)
        .padding(.vertical, 1)
        .foregroundStyle(tint ?? palette.muted)
        .background((tint ?? palette.muted).opacity(0.08), in: RoundedRectangle(cornerRadius: OMPRadius.xs, style: .continuous))
    }
}

/// A count capsule for filters, tabs and sidebar rows.
public struct OMPCountBadge: View {
    @Environment(\.ompPalette) private var palette
    public let count: Int
    public var tint: Color?
    public var selected: Bool

    public init(_ count: Int, tint: Color? = nil, selected: Bool = false) {
        self.count = count
        self.tint = tint
        self.selected = selected
    }

    public var body: some View {
        Text("\(count)")
            .font(OMPFont.count)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .foregroundStyle(selected ? palette.accentForeground : (tint ?? palette.muted))
            .background(selected ? palette.accentForeground.opacity(0.18) : (tint ?? palette.muted).opacity(0.08), in: Capsule())
    }
}

/// A segmented control with counts that keeps 44 pt touch targets, scrolls sideways instead of clipping at large text
/// sizes, and reads as one control to VoiceOver (each option is a selectable button).
public struct OMPSegmentedControl<Value: Hashable & Identifiable>: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public let options: [Value]
    @Binding public var selection: Value
    public let title: (Value) -> String
    public var count: ((Value) -> Int?)?
    public var onSelect: ((Value) -> Void)?

    public init(
        _ options: [Value],
        selection: Binding<Value>,
        title: @escaping (Value) -> String,
        count: ((Value) -> Int?)? = nil,
        onSelect: ((Value) -> Void)? = nil
    ) {
        self.options = options
        self._selection = selection
        self.title = title
        self.count = count
        self.onSelect = onSelect
    }

    public var body: some View {
        ViewThatFits(in: .horizontal) {
            row
            ScrollView(.horizontal, showsIndicators: false) { row }
        }
    }

    private var row: some View {
        HStack(spacing: 2) {
            ForEach(options) { option in
                let isSelected = option == selection
                Button {
                    withAnimation(OMPMotion.standard(reduceMotion)) { selection = option }
                    onSelect?(option)
                } label: {
                    HStack(spacing: 4) {
                        Text(title(option))
                            .font(OMPFont.meta.weight(.semibold))
                            .lineLimit(1)
                            .fixedSize()
                        if let n = count?(option), n > 0 {
                            Text("\(n)")
                                .font(OMPFont.count)
                                .foregroundStyle(isSelected ? palette.accent : palette.muted)
                                .fixedSize()
                        }
                    }
                    .padding(.horizontal, 10)
                    .frame(minHeight: 30)
                    .foregroundStyle(isSelected ? palette.accent : palette.muted)
                    .background(isSelected ? palette.accentSoft : Color.clear, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityLabel(count?(option).map { "\(title(option)), \($0)" } ?? title(option))
            }
        }
        .frame(minHeight: 44)
    }
}

/// An icon-only button with a 44 pt target and a VoiceOver label.
public struct OMPIconButton: View {
    @Environment(\.ompPalette) private var palette
    public let systemImage: String
    public let label: String
    public var tint: Color?
    public let action: () -> Void

    public init(_ systemImage: String, label: String, tint: Color? = nil, action: @escaping () -> Void) {
        self.systemImage = systemImage
        self.label = label
        self.tint = tint
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.medium))
                .foregroundStyle(tint ?? palette.foreground)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// A text button inside a row: outlined, or quiet for a second choice. 44 pt tall; a long title wraps.
struct OMPActionButton: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.isEnabled) private var isEnabled
    let title: String
    var isQuiet = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(OMPFont.body.weight(.semibold))
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .foregroundStyle(isQuiet ? palette.muted : palette.foreground)
                .padding(.horizontal, isQuiet ? OMPSpace.sm : OMPSpace.md)
                .padding(.vertical, OMPSpace.sm)
                .frame(minWidth: 44, minHeight: 44)
                .background(isQuiet ? Color.clear : palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                        .strokeBorder(isQuiet ? Color.clear : palette.borderStrong, lineWidth: 1)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(isEnabled ? 1 : 0.5)
    }
}

/// Lays views out in lines, wrapping where the next one does not fit. One wider than a whole line gets the full width.
struct OMPFlowLayout: Layout {
    var spacing: CGFloat = OMPSpace.sm

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // The width it was measured for: the bounds hold only the longest line and could wrap it again.
        let frames = arrange(subviews, width: max(proposal.width ?? bounds.width, bounds.width)).frames
        for (subview, frame) in zip(subviews, frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size)
            )
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (size: CGSize, frames: [CGRect]) {
        var frames: [CGRect] = []
        frames.reserveCapacity(subviews.count)
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        var longest: CGFloat = 0
        for subview in subviews {
            var size = subview.sizeThatFits(.unspecified)
            if size.width > width {
                size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            }
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            longest = max(longest, x + size.width)
            x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return (CGSize(width: longest, height: y + lineHeight), frames)
    }
}

extension OMPPalette {
    /// Behind a pending question: the accent tint, lighter than on a selected row.
    var questionTint: Color { accentSoft.opacity(0.6) }
}

/// One list row's slice of a bordered, rounded group. The rows stay separate list rows, so each keeps its swipe actions.
private struct OMPGroupedRowBackground: View {
    let palette: OMPPalette
    let isFirst: Bool
    let isLast: Bool
    let tint: Color?

    var body: some View {
        let top = isFirst ? OMPRadius.xl : 0
        let bottom = isLast ? OMPRadius.xl : 0
        let shape = UnevenRoundedRectangle(
            topLeadingRadius: top,
            bottomLeadingRadius: bottom,
            bottomTrailingRadius: bottom,
            topTrailingRadius: top,
            style: .continuous
        )
        shape
            .fill(palette.card)
            .overlay(shape.fill(tint ?? Color.clear))
            // The edges shared with a neighbour are pushed out and clipped, which leaves the group's outline.
            .overlay(
                shape
                    .strokeBorder(palette.borderStrong, lineWidth: 1)
                    .padding(.top, isFirst ? 0 : -1)
                    .padding(.bottom, isLast ? 0 : -1)
            )
            .overlay(alignment: .top) {
                if !isFirst {
                    Rectangle().fill(palette.border).frame(height: 1)
                }
            }
            .clipped()
            .padding(.top, isFirst ? OMPSpace.sm : 0)
            .padding(.bottom, isLast ? OMPSpace.sm : 0)
            .padding(.horizontal, OMPSpace.md)
    }
}

/// The connection state, how fresh the data is, and messages waiting on this phone, in one quiet line. Shown only while
/// something is off: connecting, offline (reading the offline cache), an error, or a non-empty outbox.
public struct SyncStatusStrip: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore

    public init(store: AppStore) {
        self.store = store
    }

    private enum Tone { case info, warn, error }

    /// A connected host whose last reply is older than this reads as stale (polls normally answer every few seconds).
    private static let staleAfter: TimeInterval = 90

    private func state(now: Date) -> (icon: String, text: String, tone: Tone, canRetry: Bool)? {
        let waiting = store.outboxCount
        let waitingText = waiting > 0 ? String(localized: "\(waiting) waiting to send", bundle: .main) : nil
        switch store.connectionStatus {
        case .connected:
            if let last = store.lastSyncAt, now.timeIntervalSince(last) > Self.staleAfter {
                let stale = String(localized: "Last updated \(CompanionFormatters.relativeDate(last.ISO8601Format()))", bundle: .main)
                return ("clock.badge.exclamationmark", [stale, waitingText].compactMap { $0 }.joined(separator: ", "), .warn, true)
            }
            guard let waitingText else { return nil }
            return ("tray.and.arrow.up", waitingText, .info, false)
        case .connecting:
            let base = String(localized: "Connecting…", bundle: .main)
            return ("arrow.triangle.2.circlepath", [base, waitingText].compactMap { $0 }.joined(separator: ", "), .info, false)
        case .offline(let cachedAt, _, _):
            let cached = cachedAt.map { String(localized: "Offline, showing data from \(CompanionFormatters.relativeDate($0.ISO8601Format()))", bundle: .main) }
                ?? String(localized: "Offline, showing cached data", bundle: .main)
            return ("wifi.slash", [cached, waitingText].compactMap { $0 }.joined(separator: ", "), .warn, true)
        case .error(let message, _):
            return ("exclamationmark.triangle.fill", [message, waitingText].compactMap { $0 }.joined(separator: ", "), .error, true)
        case .disconnected:
            return ("bolt.horizontal.circle", [String(localized: "Not connected", bundle: .main), waitingText].compactMap { $0 }.joined(separator: ", "), .warn, true)
        }
    }

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in
            if let state = state(now: context.date) {
                let tint: Color = {
                    switch state.tone {
                    case .info: return palette.muted
                    case .warn: return palette.amber
                    case .error: return palette.red
                    }
                }()
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: state.icon)
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(tint)
                        .accessibilityHidden(true)
                    Text(state.text)
                        .font(OMPFont.meta)
                        .foregroundStyle(state.tone == .info ? palette.muted : palette.foreground)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if state.canRetry {
                        Button {
                            Task { await store.forceSync() }
                        } label: {
                            Text("Retry")
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.accent)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Tries to reach the PC again")
                    }
                }
                .padding(.horizontal, OMPSpace.md)
                .frame(minHeight: 36)
                .background(tint.opacity(state.tone == .info ? 0.06 : 0.10))
                .accessibilityElement(children: .combine)
            }
        }
    }
}

public extension View {
    /// Long-press shows the full value (a path, model or name that truncates) with a Copy action.
    func ompFullValue(_ value: String, title: String? = nil) -> some View {
        contextMenu {
            Button {
                #if canImport(UIKit)
                UIPasteboard.general.string = value
                #endif
            } label: {
                Label("Copy", systemImage: "doc.on.doc")
            }
        } preview: {
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                if let title {
                    Text(title)
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Text(value)
                    .font(OMPFont.body)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(OMPSpace.lg)
            .frame(width: 320, alignment: .leading)
        }
    }

    /// The flat list-row look: density insets and the row background (selected rows use the soft accent; no side bars).
    func ompListRow(_ palette: OMPPalette, density: OMPDensity, selected: Bool = false, tint: Color? = nil) -> some View {
        self
            .listRowInsets(density.listRowInsets)
            .listRowBackground(selected ? palette.accentSoft : (tint ?? Color.clear))
            .listRowSeparatorTint(palette.border)
    }

    /// A list row drawn as part of one bordered, rounded group with the rows around it.
    internal func ompGroupedListRow(_ palette: OMPPalette, isFirst: Bool, isLast: Bool, tint: Color? = nil) -> some View {
        listRowInsets(EdgeInsets(
            top: OMPSpace.md + (isFirst ? OMPSpace.sm : 0),
            leading: OMPSpace.md * 2,
            bottom: OMPSpace.md + (isLast ? OMPSpace.sm : 0),
            trailing: OMPSpace.md * 2
        ))
        .listRowBackground(OMPGroupedRowBackground(palette: palette, isFirst: isFirst, isLast: isLast, tint: tint))
        .listRowSeparator(.hidden)
    }
}
