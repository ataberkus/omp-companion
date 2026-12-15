import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - Model

/// A GFM table ready to draw. Every row has exactly one cell per header, as the web client draws it (missing cells are
/// empty, extra ones are dropped), and each column knows whether its body holds only numbers.
struct MarkdownTableModel: Equatable {
    let headers: [String]
    let rows: [[String]]
    let alignments: [MarkdownTableAlignment]
    /// Columns whose non-empty body cells are all numbers, amounts or durations: one line, aligned trailing.
    let numeric: [Bool]

    var columnCount: Int { headers.count }

    init(headers: [String], rows: [[String]], alignments: [MarkdownTableAlignment]) {
        let heads = headers.isEmpty ? [""] : headers
        let count = heads.count
        let fitted = rows.map { MarkdownTableModel.fit($0, to: count) }
        self.headers = heads
        self.rows = fitted
        self.alignments = (0..<count).map { $0 < alignments.count ? alignments[$0] : .unspecified }
        self.numeric = (0..<count).map { column in
            let values = fitted
                .map { $0[column].trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            return !values.isEmpty && values.allSatisfy(MarkdownTableModel.isNumeric)
        }
    }

    static func fit(_ row: [String], to count: Int) -> [String] {
        if row.count >= count { return Array(row.prefix(count)) }
        return row + Array(repeating: "", count: count - row.count)
    }

    private static let numericPattern = #"^[-+]?[$€₺]?\d[\d.,]*\s?(%|ms|s|k|M|B)?$"#

    static func isNumeric(_ text: String) -> Bool {
        text.range(of: numericPattern, options: .regularExpression) != nil
    }

    /// The separator row's alignment, else trailing for a number column and leading for text.
    func alignment(_ column: Int) -> MarkdownTableAlignment {
        let explicit = column < alignments.count ? alignments[column] : .unspecified
        if explicit != .unspecified { return explicit }
        return column < numeric.count && numeric[column] ? .trailing : .leading
    }
}

// MARK: - Export

/// The table as text for the clipboard and VoiceOver.
enum MarkdownTableExport {
    /// GFM source: header, separator with the alignments, rows; pipes in cells escaped outside code and math.
    static func markdown(_ table: MarkdownTableModel) -> String {
        var lines = [row(table.headers.map(escapePipes))]
        lines.append(row(table.alignments.map(marker)))
        lines += table.rows.map { row($0.map(escapePipes)) }
        return lines.joined(separator: "\n")
    }

    /// Tab-separated plain text that Numbers, Excel and Sheets paste as cells.
    static func tsv(_ table: MarkdownTableModel) -> String {
        ([table.headers] + table.rows)
            .map { cells in cells.map { tsvField(plainText($0)) }.joined(separator: "\t") }
            .joined(separator: "\n")
    }

    /// A cell without its Markdown marks; a formula keeps its TeX.
    static func plainText(_ cell: String) -> String {
        if MarkdownParser.containsMath(cell) { return cell }
        return String(MarkdownParser.renderInline(cell, palette: .dark).characters)
    }

    /// "Data: Average trade size, Meaning: …, Cost: None".
    static func accessibilityRow(_ cells: [String], headers: [String]) -> String {
        zip(headers, cells).map { pair -> String in
            let head = plainText(pair.0)
            let value = plainText(pair.1)
            return head.isEmpty ? value : "\(head): \(value)"
        }
        .joined(separator: ", ")
    }

    private static func row(_ cells: [String]) -> String {
        "| " + cells.joined(separator: " | ") + " |"
    }

    private static func marker(_ alignment: MarkdownTableAlignment) -> String {
        switch alignment {
        case .unspecified: return "---"
        case .leading: return ":---"
        case .center: return ":---:"
        case .trailing: return "---:"
        }
    }

    private static func tsvField(_ text: String) -> String {
        text.replacingOccurrences(of: "\t", with: " ")
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
    }

    /// The parser reads \| as a pipe and keeps the pipes of code spans and formulas, so only the others are escaped.
    static func escapePipes(_ cell: String) -> String {
        guard cell.contains("|") else { return cell }
        let hasMath = MarkdownParser.containsMath(cell)
        let chars = Array(cell)
        var out = ""
        var backtickRun = 0
        var inMath = false
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if c == "`" && !inMath {
                var run = 0
                while i + run < chars.count && chars[i + run] == "`" { run += 1 }
                if backtickRun == 0 {
                    backtickRun = run
                } else if backtickRun == run {
                    backtickRun = 0
                }
                out.append(contentsOf: chars[i..<(i + run)])
                i += run
                continue
            }
            if hasMath && c == "$" && backtickRun == 0 {
                inMath.toggle()
            }
            if c == "|" && backtickRun == 0 && !inMath {
                out.append("\\|")
            } else {
                out.append(c)
            }
            i += 1
        }
        return out
    }
}

enum MarkdownTableClipboard {
    static func copy(_ text: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = text
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        #endif
    }
}

// MARK: - Layout

/// Lays a table out in columns sized from the width it has, as the web's phone rules do (local-dist/app.css): when every
/// column fits at its natural width the table fills the width; otherwise text columns shrink toward a readable minimum
/// and wrap between words, number columns keep their one-line width, and past that the table is wider than the space and
/// its scroll view scrolls. A ScrollView proposes no width, so the width comes from `availableWidth`, measured outside.
///
/// Subviews come in drawing order: body cells off the first column, the first column's body cells, the header cells off
/// the first column, then the corner. Later ones draw on top, so a pinned header and first column cover the cells that
/// scroll under them.
struct MarkdownTableLayout: Layout {
    var columns: Int
    var bodyRows: Int
    var availableWidth: CGFloat
    var minColumnWidth: CGFloat
    var maxColumnWidth: CGFloat
    var numeric: [Bool]

    struct Cache {
        var ideal: [CGFloat] = []
        var minimum: [CGFloat] = []
        var widthKey: CGFloat = -1
        var widths: [CGFloat] = []
        var heights: [CGFloat] = []
    }

    static func subviewIndex(row: Int, column: Int, columns: Int, bodyRows: Int) -> Int {
        if row > 0 {
            if column > 0 { return (row - 1) * (columns - 1) + (column - 1) }
            return bodyRows * (columns - 1) + (row - 1)
        }
        if column > 0 { return bodyRows * columns + (column - 1) }
        return bodyRows * columns + columns - 1
    }

    /// Natural widths when they fit (stretched to fill), else minimums plus a share of what is left, else minimums.
    static func columnWidths(ideal: [CGFloat], minimum: [CGFloat], available: CGFloat) -> [CGFloat] {
        let totalIdeal = ideal.reduce(0, +)
        let totalMinimum = minimum.reduce(0, +)
        // SwiftUI can probe a layout with .infinity before the scroll viewport is measured.
        // Stretching to that proposal would give every cell an infinite frame.
        guard available.isFinite, available > 0, totalIdeal > 0 else { return ideal }
        var widths: [CGFloat]
        if totalIdeal <= available {
            let scale = available / totalIdeal
            widths = ideal.map { $0 * scale }
        } else if totalMinimum < available {
            let slack = zip(ideal, minimum).map { max(0, $0.0 - $0.1) }
            let totalSlack = slack.reduce(0, +)
            guard totalSlack > 0 else { return minimum }
            let share = (available - totalMinimum) / totalSlack
            widths = zip(minimum, slack).map { $0.0 + $0.1 * share }
        } else {
            return minimum
        }
        // Whole points, the rounding left over going to the last column, so the table ends exactly at the edge.
        widths = widths.map { $0.rounded(.down) }
        if let last = widths.indices.last {
            widths[last] += max(0, available - widths.reduce(0, +))
        }
        return widths
    }

    private var expectedCount: Int { (bodyRows + 1) * columns }

    private func index(_ row: Int, _ column: Int) -> Int {
        Self.subviewIndex(row: row, column: column, columns: columns, bodyRows: bodyRows)
    }

    func makeCache(subviews: Subviews) -> Cache {
        var cache = Cache()
        guard columns > 0, subviews.count == expectedCount else { return cache }
        for column in 0..<columns {
            let isNumeric = column < numeric.count && numeric[column]
            var ideal: CGFloat = 0
            var minimum: CGFloat = isNumeric ? 0 : minColumnWidth
            for row in 0...bodyRows {
                let subview = subviews[index(row, column)]
                ideal = max(ideal, subview.sizeThatFits(.unspecified).width)
                if !isNumeric {
                    // Wider than the minimum only for content that cannot wrap, such as a rendered formula.
                    minimum = max(minimum, subview.sizeThatFits(ProposedViewSize(width: minColumnWidth, height: nil)).width)
                }
            }
            if isNumeric {
                minimum = ideal
            } else {
                ideal = min(max(ideal, minimum), max(maxColumnWidth, minimum))
            }
            cache.ideal.append(ideal.rounded(.up))
            cache.minimum.append(minimum.rounded(.up))
        }
        return cache
    }

    func updateCache(_ cache: inout Cache, subviews: Subviews) {
        cache = makeCache(subviews: subviews)
    }

    /// Column widths and row heights for the current width, worked out again only when the width or the cells change.
    private func prepare(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> Bool {
        guard columns > 0, subviews.count == expectedCount, cache.ideal.count == columns else { return false }
        let proposed = availableWidth > 0 ? availableWidth : (proposal.width ?? 0)
        let available = proposed.isFinite ? max(0, proposed) : 0
        if cache.widthKey != available || cache.widths.count != columns || cache.heights.count != bodyRows + 1 {
            let widths = Self.columnWidths(ideal: cache.ideal, minimum: cache.minimum, available: available)
            var heights: [CGFloat] = []
            for row in 0...bodyRows {
                var height: CGFloat = 0
                for column in 0..<columns {
                    let size = subviews[index(row, column)].sizeThatFits(ProposedViewSize(width: widths[column], height: nil))
                    height = max(height, size.height)
                }
                heights.append(height.rounded(.up))
            }
            cache.widths = widths
            cache.heights = heights
            cache.widthKey = available
        }
        return true
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        guard prepare(proposal: proposal, subviews: subviews, cache: &cache) else { return .zero }
        return CGSize(width: cache.widths.reduce(0, +), height: cache.heights.reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        guard prepare(proposal: proposal, subviews: subviews, cache: &cache) else {
            for subview in subviews { subview.place(at: bounds.origin, proposal: .zero) }
            return
        }
        var y = bounds.minY
        for row in 0...bodyRows {
            var x = bounds.minX
            for column in 0..<columns {
                subviews[index(row, column)].place(
                    at: CGPoint(x: x, y: y),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: cache.widths[column], height: cache.heights[row])
                )
                x += cache.widths[column]
            }
            y += cache.heights[row]
        }
    }
}

// MARK: - Cells and grid

private struct MarkdownTableCell: View {
    @Environment(\.ompPalette) private var palette
    let content: String
    let isHeader: Bool
    let alignment: MarkdownTableAlignment
    let numeric: Bool
    let showsBottomRule: Bool
    let background: Color
    var trailingInset: CGFloat = 0

    var body: some View {
        cellContent
            .padding(.vertical, 7)
            .padding(.leading, 12)
            .padding(.trailing, 12 + trailingInset)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: Alignment(horizontal: horizontal, vertical: .top))
            .background(background)
            .overlay(alignment: .bottom) {
                if showsBottomRule {
                    Rectangle().fill(palette.border).frame(height: 1)
                }
            }
    }

    @ViewBuilder
    private var cellContent: some View {
        if MarkdownParser.containsMath(content) {
            KaTeXInlineView(
                rawMarkdown: content,
                htmlBody: MarkdownParser.renderInlineHTML(content),
                typography: .tableCell(isHeader: isHeader, palette: palette),
                intrinsicWidth: true
            )
        } else {
            Text(MarkdownParser.renderInline(content, palette: palette))
                .font(isHeader ? Font.subheadline.weight(.semibold) : Font.subheadline)
                .foregroundStyle(palette.foreground)
                .multilineTextAlignment(textAlignment)
                .lineLimit(numeric ? 1 : nil)
                .fixedSize(horizontal: numeric, vertical: true)
                .textSelection(.enabled)
        }
    }

    private var horizontal: HorizontalAlignment {
        switch alignment {
        case .leading, .unspecified: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }

    private var textAlignment: TextAlignment {
        switch alignment {
        case .leading, .unspecified: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }
}

/// The table's cells in `MarkdownTableLayout`, read by VoiceOver one row at a time ("Header: value, …"). `pinned` (the
/// full screen view's scroll offset) moves the header row down and the first column right, so they stay in view.
struct MarkdownTableGrid: View {
    @Environment(\.ompPalette) private var palette
    let table: MarkdownTableModel
    let bodyRows: Int
    let availableWidth: CGFloat
    let minColumnWidth: CGFloat
    let maxColumnWidth: CGFloat
    var pinned: CGPoint = .zero
    var headerTrailingInset: CGFloat = 0

    var body: some View {
        let columns = table.columnCount
        MarkdownTableLayout(
            columns: columns,
            bodyRows: bodyRows,
            availableWidth: availableWidth,
            minColumnWidth: minColumnWidth,
            maxColumnWidth: maxColumnWidth,
            numeric: table.numeric
        ) {
            ForEach(0..<bodyRows, id: \.self) { row in
                ForEach(1..<columns, id: \.self) { column in
                    bodyCell(row: row, column: column)
                }
            }
            ForEach(0..<bodyRows, id: \.self) { row in
                bodyCell(row: row, column: 0)
                    .offset(x: pinned.x)
            }
            ForEach(1..<columns, id: \.self) { column in
                headerCell(column)
                    .offset(y: pinned.y)
            }
            headerCell(0)
                .offset(x: pinned.x, y: pinned.y)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(String(localized: "Table, \(table.rows.count) rows, \(columns) columns", bundle: .main)))
        .accessibilityChildren {
            VStack(alignment: .leading) {
                Text(String(localized: "Columns: \(table.headers.map(MarkdownTableExport.plainText).joined(separator: ", "))", bundle: .main))
                ForEach(0..<bodyRows, id: \.self) { row in
                    Text(MarkdownTableExport.accessibilityRow(table.rows[row], headers: table.headers))
                }
            }
        }
    }

    private func bodyCell(row: Int, column: Int) -> some View {
        MarkdownTableCell(
            content: table.rows[row][column],
            isHeader: false,
            alignment: table.alignment(column),
            numeric: table.numeric[column],
            showsBottomRule: row < bodyRows - 1,
            background: palette.card
        )
    }

    private func headerCell(_ column: Int) -> some View {
        MarkdownTableCell(
            content: table.headers[column],
            isHeader: true,
            alignment: table.alignment(column),
            numeric: table.numeric[column],
            showsBottomRule: bodyRows > 0,
            background: palette.raised,
            trailingInset: column == table.columnCount - 1 ? headerTrailingInset : 0
        )
    }
}

private struct MarkdownTableCopyActions: View {
    let table: MarkdownTableModel

    var body: some View {
        Button {
            MarkdownTableClipboard.copy(MarkdownTableExport.markdown(table))
        } label: {
            Label("Copy Table as Markdown", systemImage: "doc.on.doc")
        }
        Button {
            MarkdownTableClipboard.copy(MarkdownTableExport.tsv(table))
        } label: {
            Label("Copy Table as TSV", systemImage: "tablecells")
        }
    }
}

// MARK: - Inline table

/// A Markdown table in a message: a bordered card like the web's `.table-wrap` with a header band and row rules. Text
/// columns wrap; when the columns do not fit the card it scrolls sideways, with a fade on the side that has more.
/// Long-press copies it as Markdown or TSV. Expand, shown for a wide or long table, opens it full screen, and a table of
/// more than `rowLimit` rows shows its first rows here and all of them there.
struct MarkdownTableView: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .subheadline) private var minColumnWidth: CGFloat = 112
    @ScaledMetric(relativeTo: .subheadline) private var maxColumnWidth: CGFloat = 280

    let table: MarkdownTableModel

    static let rowLimit = 40
    static let expandRowThreshold = 12
    private static let scrollSpace = "markdown-table-scroll"
    /// Room the Expand button takes at the end of the header row.
    private static let expandInset: CGFloat = 32

    @State private var width: CGFloat = 0
    /// Set once the table has been wider than its card and kept, so the Expand button does not come and go.
    @State private var hasOverflowed = false
    @State private var edges = MarkdownTableOverflow()
    @State private var showsFullScreen = false

    private var canExpand: Bool {
        hasOverflowed || table.rows.count > Self.expandRowThreshold
    }

    var body: some View {
        let shownRows = min(table.rows.count, Self.rowLimit)
        let viewport = width
        let space = Self.scrollSpace
        VStack(spacing: 0) {
            ScrollView(.horizontal, showsIndicators: true) {
                MarkdownTableGrid(
                    table: table,
                    bodyRows: shownRows,
                    availableWidth: width,
                    minColumnWidth: minColumnWidth,
                    maxColumnWidth: maxColumnWidth,
                    headerTrailingInset: canExpand ? Self.expandInset : 0
                )
                // Three Bools, so scrolling reaches the view's state only when one of them flips.
                .onGeometryChange(for: MarkdownTableOverflow.self) { proxy in
                    let frame = proxy.frame(in: .named(space))
                    let measured = viewport > 0
                    return MarkdownTableOverflow(
                        overflows: measured && proxy.size.width > viewport + 0.5,
                        moreToTheLeft: measured && frame.minX < -0.5,
                        moreToTheRight: measured && frame.maxX > viewport + 0.5
                    )
                } action: { state in
                    if state.overflows && !hasOverflowed { hasOverflowed = true }
                    if state != edges { edges = state }
                }
            }
            .coordinateSpace(.named(space))
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .overlay(alignment: .leading) {
                if edges.moreToTheLeft { fade(towardTrailing: false) }
            }
            .overlay(alignment: .trailing) {
                if edges.moreToTheRight { fade(towardTrailing: true) }
            }

            if shownRows < table.rows.count {
                Rectangle().fill(palette.border).frame(height: 1)
                Button {
                    showsFullScreen = true
                } label: {
                    Text("Show all \(table.rows.count) rows")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(palette.accent)
            }
        }
        .background(palette.card)
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(palette.border, lineWidth: 1))
        .overlay(alignment: .topTrailing) {
            if canExpand { expandButton }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            proxy.size.width.rounded()
        } action: { newWidth in
            if newWidth != width { width = newWidth }
        }
        .contextMenu {
            MarkdownTableCopyActions(table: table)
            if canExpand {
                Button {
                    showsFullScreen = true
                } label: {
                    Label("Open Table Full Screen", systemImage: "arrow.up.left.and.arrow.down.right")
                }
            }
        }
        .sheet(isPresented: $showsFullScreen) {
            MarkdownTableFullScreenView(table: table)
                .environment(\.ompPalette, palette)
        }
    }

    private func fade(towardTrailing: Bool) -> some View {
        LinearGradient(
            colors: [palette.card.opacity(0), palette.card],
            startPoint: towardTrailing ? .leading : .trailing,
            endPoint: towardTrailing ? .trailing : .leading
        )
        .frame(width: 16)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var expandButton: some View {
        Button {
            showsFullScreen = true
        } label: {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(palette.muted)
                .frame(width: 26, height: 26)
                .background(palette.card, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(palette.border, lineWidth: 1))
                .padding(.top, 4)
                .padding(.trailing, 4)
                .frame(width: 44, height: 44, alignment: .topTrailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Open Table Full Screen"))
    }
}

private struct MarkdownTableOverflow: Equatable {
    var overflows = false
    var moreToTheLeft = false
    var moreToTheRight = false
}

// MARK: - Full screen

/// The whole table in a sheet, scrolling both ways with its header row pinned at the top and its first column at the
/// left. Turned sideways, the phone gives the columns more room.
struct MarkdownTableFullScreenView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .subheadline) private var minColumnWidth: CGFloat = 112
    @ScaledMetric(relativeTo: .subheadline) private var maxColumnWidth: CGFloat = 280

    let table: MarkdownTableModel

    private static let scrollSpace = "markdown-table-full"

    @State private var width: CGFloat = 0
    @State private var offset: CGPoint = .zero

    var body: some View {
        let space = Self.scrollSpace
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Table")
                        .font(.headline)
                        .foregroundStyle(palette.foreground)
                    Text("\(table.rows.count) rows · \(table.columnCount) columns")
                        .font(.caption)
                        .foregroundStyle(palette.muted)
                }
                .accessibilityElement(children: .combine)
                Spacer()
                Menu {
                    MarkdownTableCopyActions(table: table)
                } label: {
                    Image(systemName: "doc.on.doc")
                        .font(.body.weight(.semibold))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(Text("Copy Table"))
                Button {
                    dismiss()
                } label: {
                    Text("Close")
                        .font(.body.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
            }
            .foregroundStyle(palette.accent)
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.vertical, 4)
            .background(palette.raised)

            Rectangle().fill(palette.border).frame(height: 1)

            ScrollView([.horizontal, .vertical]) {
                MarkdownTableGrid(
                    table: table,
                    bodyRows: table.rows.count,
                    availableWidth: width,
                    minColumnWidth: minColumnWidth,
                    maxColumnWidth: maxColumnWidth,
                    pinned: offset
                )
                .onGeometryChange(for: CGPoint.self) { proxy in
                    let frame = proxy.frame(in: .named(space))
                    return CGPoint(x: max(0, -frame.minX).rounded(), y: max(0, -frame.minY).rounded())
                } action: { newOffset in
                    offset = newOffset
                }
            }
            .coordinateSpace(.named(space))
            .defaultScrollAnchor(.topLeading)
            .scrollBounceBehavior(.basedOnSize)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.width.rounded()
            } action: { newWidth in
                if newWidth != width { width = newWidth }
            }
        }
        .background(palette.card)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }
}
