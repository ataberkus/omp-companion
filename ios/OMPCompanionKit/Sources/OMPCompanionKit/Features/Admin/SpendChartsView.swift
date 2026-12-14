import SwiftUI
import Charts

public struct SpendChartsView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Bindable var store: AppStore

    private enum SpendRange: String, CaseIterable, Identifiable {
        case sevenDays = "7D"
        case thirtyDays = "30D"
        case thisMonth = "Month"
        case allTime = "All"

        var id: String { rawValue }

        var label: String {
            switch self {
            case .sevenDays: return String(localized: "7 days", bundle: .main)
            case .thirtyDays: return String(localized: "30 days", bundle: .main)
            case .thisMonth: return String(localized: "This month", bundle: .main)
            case .allTime: return String(localized: "All time", bundle: .main)
            }
        }
    }

    private struct ParsedRow: Identifiable {
        let id: String
        let date: Date
        let dayStart: Date
        let model: String
        let cost: Double
    }

    private struct DailyModelPoint: Identifiable {
        let id: String
        let day: Date
        let modelGroup: String
        let cost: Double
    }

    private struct ModelTotal: Identifiable {
        var id: String { model }
        let model: String
        var today: Double = 0
        var month: Double = 0
        var rangeTotal: Double = 0
        var allTime: Double = 0
    }

    private struct DayBreakdown: Identifiable {
        var id: Date { day }
        let day: Date
        let total: Double
        let models: [(model: String, cost: Double)]
    }

    /// More models than this and By model gets a filter field.
    private static let modelFilterThreshold = 6
    /// Models listed under each day of the daily log before "+N more".
    private static let modelsPerDay = 3

    @State private var spendData: SpendResponse?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var selectedRange: SpendRange = .thirtyDays
    @State private var pollTask: Task<Void, Never>?
    @State private var modelFilter = ""
    @ScaledMetric(relativeTo: .caption) private var dailyChartHeight: CGFloat = 170

    public init(store: AppStore) {
        self.store = store
    }

    private var otherGroupName: String { String(localized: "Other", bundle: .main) }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: OMPSpace.md) {
                statusBanners

                if isLoading && spendData == nil {
                    SkeletonListPlaceholder(count: 5)
                } else if let spendData, spendData.rows.isEmpty {
                    OMPEmptyStateView(
                        systemImage: "chart.bar.xaxis",
                        title: String(localized: "No usage recorded yet", bundle: .main),
                        message: String(localized: "Run OMP sessions to record token and cost rollups in stats.db, or tap Sync Stats to ingest recent transcripts.", bundle: .main),
                        actionTitle: store.canPerformMutatingActions ? String(localized: "Sync Usage Stats", bundle: .main) : nil
                    ) {
                        Task { await loadSpend(sync: true) }
                    }
                    .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
                } else if spendData != nil {
                    let totals = computeModelTotals()
                    summaryCards
                    rangePicker
                    dailyChartCard(totals: totals)
                    modelChartCard(totals: totals)
                    modelBreakdownCard(totals: totals)
                    dailyBreakdownCard
                } else {
                    OMPEmptyStateView(
                        systemImage: "chart.bar.xaxis",
                        title: String(localized: "Spend not loaded", bundle: .main),
                        message: String(localized: "Connect to a host, then pull to refresh.", bundle: .main)
                    )
                }
            }
            .padding(OMPSpace.md)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .background(palette.background)
        .navigationTitle("Spend and usage")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await loadSpend(sync: true) }
                } label: {
                    if spendData?.syncing == true || isLoading {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Sync", systemImage: "arrow.clockwise")
                    }
                }
                .disabled(!store.canPerformMutatingActions || isLoading)
                .accessibilityLabel("Sync OMP usage stats")
            }
        }
        .refreshable {
            await loadSpend(sync: true)
        }
        .task {
            await loadSpend(sync: true)
        }
        .onDisappear {
            pollTask?.cancel()
            pollTask = nil
        }
    }

    private var isLargeText: Bool { dynamicTypeSize.isAccessibilitySize }

    // MARK: - Banners & Summary

    @ViewBuilder
    private var statusBanners: some View {
        if let err = errorMessage ?? spendData?.syncError, !err.isEmpty {
            AdminErrorRow(message: errorMessage ?? String(localized: "OMP usage stats did not sync: \(err)", bundle: .main)) {
                Task { await loadSpend(sync: true) }
            }
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, OMPSpace.xs)
            .background(palette.redSoft, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        } else if spendData?.syncing == true {
            HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                ProgressView().controlSize(.small)
                Text("Syncing new sessions into OMP's usage stats… Figures update automatically when finished.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.amber)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(OMPSpace.md)
            .background(palette.amberSoft, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
            .accessibilityElement(children: .combine)
        }
    }

    private var summaryCards: some View {
        let totals = computeSummaryTotals()
        let monthTitle = Date().formatted(.dateTime.month(.abbreviated).year())
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: OMPSpace.sm) {
                statCard(title: String(localized: "Today", bundle: .main), value: formatUSD(totals.today), tint: palette.accent)
                statCard(title: monthTitle, value: formatUSD(totals.month), tint: palette.green)
                statCard(title: String(localized: "All time", bundle: .main), value: formatUSD(totals.allTime), tint: palette.violet)
            }
            VStack(spacing: OMPSpace.sm) {
                statCard(title: String(localized: "Today", bundle: .main), value: formatUSD(totals.today), tint: palette.accent)
                statCard(title: monthTitle, value: formatUSD(totals.month), tint: palette.green)
                statCard(title: String(localized: "All time", bundle: .main), value: formatUSD(totals.allTime), tint: palette.violet)
            }
        }
    }

    private func statCard(title: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
            Text(title)
                .font(OMPFont.micro.weight(.semibold))
                .foregroundStyle(palette.muted)
                .lineLimit(1)
            Text(value)
                .font(OMPFont.title.monospacedDigit())
                .foregroundStyle(tint)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
        .accessibilityElement(children: .combine)
    }

    private var rangePicker: some View {
        OMPSegmentedControl(SpendRange.allCases, selection: $selectedRange, title: { $0.label })
            .accessibilityLabel("Timeframe")
    }

    /// A card title with an optional trailing value.
    private func cardHeader(_ title: String, trailing: String? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
            Text(title)
                .font(OMPFont.rowTitle)
                .foregroundStyle(palette.foreground)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: OMPSpace.sm)
            if let trailing {
                Text(trailing)
                    .font(OMPFont.meta.monospacedDigit().weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .lineLimit(1)
            }
        }
    }

    private func emptyLine(_ text: String) -> some View {
        Text(text)
            .font(OMPFont.meta)
            .foregroundStyle(palette.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, OMPSpace.sm)
    }

    // MARK: - Charts

    private func groupColor(_ group: String, topNames: [String]) -> Color {
        let colors = [palette.accent, palette.violet, palette.cyan, palette.green]
        guard let index = topNames.firstIndex(of: group), index < colors.count else { return palette.muted }
        return colors[index]
    }

    private func dailyChartCard(totals: [ModelTotal]) -> some View {
        let topNames = topGroupNames(totals)
        let points = computeDailyPoints(topNames: topNames)
        let legend = topNames + (points.contains { !topNames.contains($0.modelGroup) } ? [otherGroupName] : [])
        return VStack(alignment: .leading, spacing: OMPSpace.sm) {
            cardHeader(
                String(localized: "Daily spend by model", bundle: .main),
                trailing: formatUSD(points.reduce(0) { $0 + $1.cost })
            )

            if points.isEmpty {
                emptyLine(String(localized: "No spend in this timeframe.", bundle: .main))
            } else {
                Chart(points) { pt in
                    BarMark(
                        x: .value("Day", pt.day, unit: .day),
                        y: .value("USD", pt.cost)
                    )
                    .foregroundStyle(groupColor(pt.modelGroup, topNames: topNames))
                }
                .chartYAxis {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: isLargeText ? 3 : 4)) { val in
                        AxisGridLine()
                            .foregroundStyle(palette.border)
                        AxisValueLabel {
                            if let d = val.as(Double.self) {
                                Text(formatCompactUSD(d))
                                    .font(OMPFont.micro.monospacedDigit())
                                    .foregroundStyle(palette.muted)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: isLargeText ? 3 : 5)) { val in
                        AxisGridLine()
                            .foregroundStyle(palette.border)
                        AxisValueLabel {
                            if let d = val.as(Date.self) {
                                Text(d.formatted(.dateTime.month(.abbreviated).day()))
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                            }
                        }
                    }
                }
                .chartLegend(.hidden)
                .frame(height: min(dailyChartHeight, 300))
                .accessibilityLabel("Daily spend chart")

                LazyVGrid(columns: [GridItem(.adaptive(minimum: isLargeText ? 200 : 110), spacing: OMPSpace.sm, alignment: .leading)], alignment: .leading, spacing: OMPSpace.xs) {
                    ForEach(legend, id: \.self) { group in
                        HStack(spacing: OMPSpace.xs) {
                            Circle()
                                .fill(groupColor(group, topNames: topNames))
                                .frame(width: 7, height: 7)
                                .accessibilityHidden(true)
                            Text(group)
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                }
            }
        }
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
    }

    /// The biggest models in the range as labelled bars: name, cost and share on one line, the bar under it. Text
    /// stays readable at any width and text size, which a chart annotation does not.
    private func modelChartCard(totals: [ModelTotal]) -> some View {
        let topModels = Array(totals.filter { $0.rangeTotal > 0 }.prefix(8))
        let totalRange = max(0.000001, topModels.reduce(0) { $0 + $1.rangeTotal })
        let maxModel = max(0.000001, topModels.first?.rangeTotal ?? 0)

        return VStack(alignment: .leading, spacing: OMPSpace.sm) {
            cardHeader(String(localized: "Top models", bundle: .main), trailing: selectedRange.label)

            if topModels.isEmpty {
                emptyLine(String(localized: "No model spend in this timeframe.", bundle: .main))
            } else {
                ForEach(topModels) { item in
                    let pct = Int(round((item.rangeTotal / totalRange) * 100))
                    VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                            Text(shortModelName(item.model))
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: OMPSpace.sm)
                            Text(formatUSD(item.rangeTotal))
                                .font(OMPFont.micro.monospacedDigit().weight(.semibold))
                                .foregroundStyle(palette.foreground)
                                .fixedSize()
                            Text(verbatim: "\(pct)%")
                                .font(OMPFont.micro.monospacedDigit())
                                .foregroundStyle(palette.muted)
                                .fixedSize()
                        }
                        ProgressView(value: min(1, item.rangeTotal / maxModel))
                            .tint(palette.accent)
                            .accessibilityHidden(true)
                    }
                    .accessibilityElement(children: .combine)
                    .ompFullValue(item.model, title: String(localized: "Model", bundle: .main))
                }
            }
        }
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
    }

    // MARK: - Tabular Breakdowns

    private func modelBreakdownCard(totals: [ModelTotal]) -> some View {
        let allModels = totals.filter { $0.allTime > 0 }
        let query = modelFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        let models = query.isEmpty ? allModels : allModels.filter { $0.model.localizedCaseInsensitiveContains(query) }
        return VStack(alignment: .leading, spacing: OMPSpace.sm) {
            cardHeader(String(localized: "By model", bundle: .main), trailing: allModels.isEmpty ? nil : "\(allModels.count)")

            if allModels.count > Self.modelFilterThreshold {
                HStack(spacing: OMPSpace.xs) {
                    Image(systemName: "magnifyingglass")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                    TextField("Filter models", text: $modelFilter)
                        .font(OMPFont.body)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if !modelFilter.isEmpty {
                        OMPIconButton("xmark.circle.fill", label: String(localized: "Clear filter", bundle: .main), tint: palette.muted) {
                            modelFilter = ""
                        }
                    }
                }
                .padding(.horizontal, OMPSpace.sm)
                .frame(minHeight: 44)
                .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
            }

            if allModels.isEmpty {
                emptyLine(String(localized: "No usage recorded yet.", bundle: .main))
            } else if models.isEmpty {
                emptyLine(String(localized: "No models match.", bundle: .main))
            } else {
                ForEach(models) { item in
                    VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                        Text(item.model)
                            .font(OMPFont.mono.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: OMPSpace.md) {
                                modelFigures(item)
                            }
                            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                modelFigures(item)
                            }
                        }
                        .font(OMPFont.micro.monospacedDigit())
                        .foregroundStyle(palette.muted)
                    }
                    .padding(.vertical, density.formRowVerticalPadding)
                    .accessibilityElement(children: .combine)
                    .ompFullValue(item.model, title: String(localized: "Model", bundle: .main))
                    if item.id != models.last?.id {
                        Divider().overlay(palette.border)
                    }
                }
            }
        }
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
    }

    @ViewBuilder
    private func modelFigures(_ item: ModelTotal) -> some View {
        Text("Today: \(formatUSD(item.today))")
        Text("Month: \(formatUSD(item.month))")
        Text("All: \(formatUSD(item.allTime))")
            .fontWeight(.semibold)
            .foregroundStyle(palette.foreground)
    }

    private var dailyBreakdownCard: some View {
        let days = Array(computeDailyBreakdowns().prefix(31))
        return VStack(alignment: .leading, spacing: OMPSpace.sm) {
            cardHeader(String(localized: "Daily log", bundle: .main), trailing: selectedRange.label)

            if days.isEmpty {
                emptyLine(String(localized: "No spend in this timeframe.", bundle: .main))
            } else {
                ForEach(days) { day in
                    VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                            Text(day.day.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day()))
                                .font(OMPFont.meta.weight(.semibold))
                                .foregroundStyle(palette.foreground)
                            Spacer(minLength: OMPSpace.sm)
                            Text(formatUSD(day.total))
                                .font(OMPFont.meta.monospacedDigit().weight(.semibold))
                                .foregroundStyle(palette.green)
                                .fixedSize()
                        }
                        ForEach(Array(day.models.prefix(Self.modelsPerDay).enumerated()), id: \.offset) { _, entry in
                            HStack(spacing: OMPSpace.sm) {
                                Text(shortModelName(entry.model))
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer(minLength: OMPSpace.sm)
                                Text(formatUSD(entry.cost))
                                    .fixedSize()
                            }
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.muted)
                        }
                        if day.models.count > Self.modelsPerDay {
                            Text("+\(day.models.count - Self.modelsPerDay) more")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                        }
                    }
                    .padding(.vertical, density.formRowVerticalPadding)
                    .accessibilityElement(children: .combine)
                    if day.id != days.last?.id {
                        Divider().overlay(palette.border)
                    }
                }
            }
        }
        .ompCard(palette, padding: density.cardPadding, radius: OMPRadius.lg)
    }

    // MARK: - Aggregation & Data Loading

    private var parsedRows: [ParsedRow] {
        guard let rows = spendData?.rows else { return [] }
        let cal = Calendar.current
        return rows.compactMap { row in
            guard let date = Self.parseBucketDate(row.at) else { return nil }
            return ParsedRow(
                id: row.id,
                date: date,
                dayStart: cal.startOfDay(for: date),
                model: row.model,
                cost: row.cost
            )
        }
    }

    private func isInRange(_ date: Date, dayStart: Date) -> Bool {
        let cal = Calendar.current
        let todayStart = cal.startOfDay(for: Date())
        switch selectedRange {
        case .sevenDays:
            guard let start = cal.date(byAdding: .day, value: -6, to: todayStart) else { return true }
            return dayStart >= start
        case .thirtyDays:
            guard let start = cal.date(byAdding: .day, value: -29, to: todayStart) else { return true }
            return dayStart >= start
        case .thisMonth:
            return cal.isDate(dayStart, equalTo: todayStart, toGranularity: .month)
        case .allTime:
            return true
        }
    }

    private func computeSummaryTotals() -> (today: Double, month: Double, allTime: Double) {
        let cal = Calendar.current
        let now = Date()
        var today = 0.0
        var month = 0.0
        var all = 0.0
        for row in parsedRows {
            all += row.cost
            if cal.isDate(row.dayStart, equalTo: now, toGranularity: .month) {
                month += row.cost
            }
            if cal.isDateInToday(row.dayStart) {
                today += row.cost
            }
        }
        return (today, month, all)
    }

    private func computeModelTotals() -> [ModelTotal] {
        let cal = Calendar.current
        let now = Date()
        var map: [String: ModelTotal] = [:]
        for row in parsedRows {
            var entry = map[row.model] ?? ModelTotal(model: row.model)
            entry.allTime += row.cost
            if cal.isDate(row.dayStart, equalTo: now, toGranularity: .month) {
                entry.month += row.cost
            }
            if cal.isDateInToday(row.dayStart) {
                entry.today += row.cost
            }
            if isInRange(row.date, dayStart: row.dayStart) {
                entry.rangeTotal += row.cost
            }
            map[row.model] = entry
        }
        return map.values.sorted {
            if $0.rangeTotal != $1.rangeTotal { return $0.rangeTotal > $1.rangeTotal }
            return $0.allTime > $1.allTime
        }
    }

    /// The four biggest models in the range, by short name, in order; everything else is drawn as Other.
    private func topGroupNames(_ totals: [ModelTotal]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for total in totals where total.rangeTotal > 0 {
            let short = shortModelName(total.model)
            guard !seen.contains(short) else { continue }
            seen.insert(short)
            out.append(short)
            if out.count == 4 { break }
        }
        return out
    }

    private func computeDailyPoints(topNames: [String]) -> [DailyModelPoint] {
        let top = Set(topNames)
        let other = otherGroupName
        var buckets: [Date: [String: Double]] = [:]

        for row in parsedRows where isInRange(row.date, dayStart: row.dayStart) {
            let short = shortModelName(row.model)
            let group = top.contains(short) ? short : other
            buckets[row.dayStart, default: [:]][group, default: 0] += row.cost
        }

        var points: [DailyModelPoint] = []
        for day in buckets.keys.sorted() {
            for (group, cost) in buckets[day] ?? [:] where cost > 0 {
                points.append(DailyModelPoint(
                    id: "\(day.timeIntervalSince1970):\(group)",
                    day: day,
                    modelGroup: group,
                    cost: cost
                ))
            }
        }
        return points
    }

    private func computeDailyBreakdowns() -> [DayBreakdown] {
        var buckets: [Date: [String: Double]] = [:]
        for row in parsedRows where isInRange(row.date, dayStart: row.dayStart) {
            buckets[row.dayStart, default: [:]][row.model, default: 0] += row.cost
        }
        return buckets.keys.sorted(by: >).map { day in
            let modelMap = buckets[day] ?? [:]
            let sortedModels = modelMap
                .filter { $0.value > 0 }
                .sorted { $0.value > $1.value }
                .map { (model: $0.key, cost: $0.value) }
            let total = modelMap.values.reduce(0, +)
            return DayBreakdown(day: day, total: total, models: sortedModels)
        }
    }

    private func loadSpend(sync: Bool) async {
        guard let client = store.activeClient else { return }
        if spendData == nil { isLoading = true }
        defer { isLoading = false }
        do {
            let res = try await client.fetchSpend(sync: sync)
            spendData = res
            errorMessage = nil
            schedulePollIfSyncing(res.syncing)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func schedulePollIfSyncing(_ syncing: Bool) {
        pollTask?.cancel()
        pollTask = nil
        guard syncing else { return }
        pollTask = Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled else { return }
            await loadSpend(sync: false)
        }
    }

    private func shortModelName(_ full: String) -> String {
        full.split(separator: "/").last.map(String.init) ?? full
    }

    private func formatUSD(_ value: Double) -> String {
        // A fraction of a cent still reads as a cost, never as $0.0000.
        if value > 0 && value < 0.0001 { return "<$0.0001" }
        if value > 0 && value < 1 {
            return String(format: "$%.4f", value)
        }
        return String(format: "$%.2f", value)
    }

    private func formatCompactUSD(_ value: Double) -> String {
        if value == 0 { return "$0" }
        if value < 0.01 { return formatUSD(value) }
        if value < 1 { return String(format: "$%.2f", value) }
        return String(format: "$%.0f", value)
    }

    static func parseBucketDate(_ raw: String) -> Date? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }

        let isoFrac = ISO8601DateFormatter()
        isoFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = isoFrac.date(from: trimmed) { return d }

        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime]
        if let d = iso.date(from: trimmed) { return d }

        let df1 = DateFormatter()
        df1.locale = Locale(identifier: "en_US_POSIX")
        df1.timeZone = TimeZone(secondsFromGMT: 0)
        df1.dateFormat = "yyyy-MM-dd HH:mm:ss"
        if let d = df1.date(from: trimmed) { return d }

        let df2 = DateFormatter()
        df2.locale = Locale(identifier: "en_US_POSIX")
        df2.timeZone = TimeZone(secondsFromGMT: 0)
        df2.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        if let d = df2.date(from: trimmed) { return d }

        let df3 = DateFormatter()
        df3.locale = Locale(identifier: "en_US_POSIX")
        df3.timeZone = TimeZone(secondsFromGMT: 0)
        df3.dateFormat = "yyyy-MM-dd"
        if let d = df3.date(from: trimmed) { return d }

        if let num = Double(trimmed) {
            return num > 10_000_000_000 ? Date(timeIntervalSince1970: num / 1000) : Date(timeIntervalSince1970: num)
        }
        return nil
    }
}
