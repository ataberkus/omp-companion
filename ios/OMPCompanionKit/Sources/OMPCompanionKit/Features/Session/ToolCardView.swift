import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - Tool Execution Card

/// One tool call, shared by the live transcript and the history preview: tool name, run state and duration up top,
/// then what the call acted on (a shell command in monospace, a shortened file path, a search pattern) instead of
/// its raw JSON arguments. Long values stay folded to three lines until tapped.
struct ToolExecutionCard: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let sessionCwd: String
    let message: TranscriptMessage
    let onTapImage: (Data, String) -> Void

    @State private var isExpanded: Bool
    @State private var showFullResult = false
    @State private var loadedImages: [String: Data] = [:]

    private let tool: ToolRecord
    private let summary: ToolCallSummary

    /// `initiallyExpanded` overrides the default (open when the call has images, diffs or failed).
    init(
        store: AppStore,
        sessionCwd: String,
        message: TranscriptMessage,
        initiallyExpanded: Bool? = nil,
        onTapImage: @escaping (Data, String) -> Void
    ) {
        self.store = store
        self.sessionCwd = sessionCwd
        self.message = message
        self.onTapImage = onTapImage
        let tool = message.tool ?? ToolRecord(name: "tool", status: "done")
        self.tool = tool
        self.summary = ToolCallSummary(tool: tool, fallbackText: message.text)
        let hasVisuals = !(tool.images?.isEmpty ?? true) || !(tool.files?.isEmpty ?? true)
        self._isExpanded = State(initialValue: initiallyExpanded ?? (hasVisuals || tool.status == "error"))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            Button {
                withAnimation(OMPMotion.standard(reduceMotion)) {
                    isExpanded.toggle()
                }
            } label: {
                header
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(summary.accessibilityLabel)
            .accessibilityHint(isExpanded ? "Collapses the tool details" : "Expands the tool details")
            .accessibilityAddTraits(.isButton)

            if isExpanded {
                expandedBody
            }
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                .stroke(summary.status == .error ? palette.red.opacity(0.5) : palette.border, lineWidth: 1)
        )
    }

    /// Collapsed compact cards keep their summary to one line; comfortable and opened cards show more.
    private var collapsedLines: Int { density == .compact ? 1 : 3 }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .top, spacing: OMPSpace.sm) {
            statusIcon
                .frame(minWidth: 16)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                titleRow
                primaryView
                if let intent = summary.intent {
                    Text(intent)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(isExpanded ? nil : (density == .compact ? 1 : 2))
                        .multilineTextAlignment(.leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(OMPFont.micro.weight(.semibold))
                .foregroundStyle(palette.muted)
                .rotationEffect(.degrees(isExpanded ? 90 : 0))
                .padding(.top, 2)
                .accessibilityHidden(true)
        }
        .contentShape(Rectangle())
    }

    private var titleRow: some View {
        // Wraps instead of overflowing at large Dynamic Type sizes.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: OMPSpace.sm) { titleParts }
            VStack(alignment: .leading, spacing: OMPSpace.xxs) { titleParts }
        }
    }

    @ViewBuilder
    private var titleParts: some View {
        Text(summary.name)
            .font(OMPFont.mono.weight(.semibold))
            .foregroundStyle(palette.foreground)
            .lineLimit(1)
        Text(summary.status.label)
            .font(OMPFont.micro.weight(.medium))
            .foregroundStyle(statusColor)
        if let duration = summary.durationLabel {
            Text(duration)
                .font(OMPFont.count)
                .foregroundStyle(palette.muted)
        }
        if let code = summary.exitCode {
            Text("exit \(code)")
                .font(OMPFont.count)
                .foregroundStyle(code == 0 ? palette.green : palette.red)
        }
    }

    @ViewBuilder
    private var primaryView: some View {
        if let primary = summary.primary {
            switch summary.kind {
            case .command:
                Text(primary)
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.cyan)
                    .lineLimit(isExpanded ? nil : collapsedLines)
                    .truncationMode(.tail)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, OMPSpace.sm)
                    .padding(.vertical, density == .compact ? OMPSpace.xs : OMPSpace.sm)
                    .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.sm))
            case .path:
                Text(isExpanded ? primary : (summary.primaryShort ?? primary))
                    .font(OMPFont.mono)
                    .foregroundStyle(palette.accent)
                    .lineLimit(isExpanded ? nil : 1)
                    .truncationMode(.middle)
                    .multilineTextAlignment(.leading)
            case .search, .other:
                Text(primary)
                    .font(summary.kind == .search ? OMPFont.mono : OMPFont.meta)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(isExpanded ? nil : collapsedLines)
                    .multilineTextAlignment(.leading)
            }
        }
    }

    // MARK: Expanded body

    @ViewBuilder
    private var expandedBody: some View {
        if !summary.arguments.isEmpty {
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                ForEach(summary.arguments) { argument in
                    ToolArgumentRow(argument: argument)
                }
            }
        }

        if let tasks = tool.tasks, !tasks.isEmpty {
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                ForEach(Array(tasks.enumerated()), id: \.offset) { _, t in
                    HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                        Image(systemName: "cpu")
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.accent)
                            .accessibilityHidden(true)
                        Text(t.name ?? t.id ?? "Subagent task")
                            .font(OMPFont.micro.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                        if let desc = t.description, !desc.isEmpty {
                            Text(desc)
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                                .lineLimit(2)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }

        if let files = tool.files, !files.isEmpty {
            VStack(alignment: .leading, spacing: OMPSpace.sm) {
                ForEach(files) { f in
                    ToolInlineDiffBox(store: store, sessionCwd: sessionCwd, fileDiff: f)
                }
            }
        }

        if let images = tool.images, !images.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: OMPSpace.sm) {
                    ForEach(images) { ref in
                        imageThumb(ref)
                    }
                }
            }
        }

        if let result = tool.result, !result.isEmpty {
            resultView(result)
        }
    }

    @ViewBuilder
    private func imageThumb(_ ref: ToolImageRef) -> some View {
        if let data = loadedImages[ref.id] {
            Button {
                onTapImage(data, "\(tool.name) Output")
            } label: {
                PlatformRawImageView(data: data)
                    .frame(maxWidth: 220, maxHeight: 160)
                    .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(palette.border, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(tool.name) output image")
        } else {
            ProgressView()
                .frame(width: 96, height: 72)
                .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
                .task(id: ref.id) {
                    if let data = await store.loadToolImageData(id: ref.id) {
                        loadedImages[ref.id] = data
                    }
                }
        }
    }

    private func resultView(_ result: String) -> some View {
        let clean = SGRParser.stripANSI(result)
        let display = (!showFullResult && clean.count > 2500) ? String(clean.prefix(2500)) + "\n… [truncated]" : clean
        return VStack(alignment: .leading, spacing: OMPSpace.xs) {
            ScrollView(.horizontal, showsIndicators: true) {
                Text(display)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.foreground)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(OMPSpace.sm)
            .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.md))

            HStack(spacing: OMPSpace.lg) {
                if clean.count > 2500 {
                    Button(showFullResult ? "Show less" : "Show full output (\(clean.count) characters)") {
                        showFullResult.toggle()
                    }
                    .font(OMPFont.micro.weight(.semibold))
                    .frame(minHeight: 44)
                }
                #if canImport(UIKit)
                Button("Copy output") {
                    UIPasteboard.general.string = clean
                    store.showToast(String(localized: "Copied tool output", bundle: .main))
                }
                .font(OMPFont.micro.weight(.semibold))
                .frame(minHeight: 44)
                #endif
            }
            .buttonStyle(.borderless)
            .tint(palette.accent)
        }
    }

    // MARK: Status

    private var statusColor: Color {
        switch summary.status {
        case .running: return palette.amber
        case .error: return palette.red
        case .done: return palette.green
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch summary.status {
        case .running:
            ProgressView().controlSize(.mini)
        case .error:
            Image(systemName: "xmark.circle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.red)
                .accessibilityHidden(true)
        case .done:
            Image(systemName: "checkmark.circle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.green)
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Tool Argument Row

/// One remaining argument of a tool call: folded to three lines, the whole value on tap.
private struct ToolArgumentRow: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let argument: ToolCallSummary.Argument
    @State private var isExpanded = false

    private var isLong: Bool {
        argument.value.count > 160 || argument.value.split(separator: "\n", omittingEmptySubsequences: false).count > 3
    }

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
            Text(argument.key)
                .font(OMPFont.micro.weight(.semibold))
                .foregroundStyle(palette.muted)
            Text(argument.value)
                .font(OMPFont.monoMicro)
                .foregroundStyle(palette.foreground)
                .lineLimit(isExpanded ? nil : 3)
                .multilineTextAlignment(.leading)
                .textSelection(.enabled)
            if isLong {
                Button(isExpanded ? "Show less" : "Show more") {
                    withAnimation(OMPMotion.standard(reduceMotion)) { isExpanded.toggle() }
                }
                .font(OMPFont.micro.weight(.semibold))
                .foregroundStyle(palette.accent)
                .buttonStyle(.borderless)
                .frame(minHeight: 44)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(OMPSpace.sm)
        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Inline Diff

struct ToolInlineDiffBox: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .caption2) private var lineNumberWidth: CGFloat = 28
    @Bindable var store: AppStore
    let sessionCwd: String
    let fileDiff: ToolFileDiff

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            HStack(spacing: OMPSpace.sm) {
                Text(opLabel)
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(fileDiff.op == "delete" ? palette.red : (fileDiff.op == "create" ? palette.green : palette.accent))
                Text(fileDiff.path)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                OMPIconButton("macwindow", label: String(localized: "Open \(fileDiff.path) in the host editor", bundle: .main), tint: palette.accent) {
                    Task { await store.openInEditor(path: fileDiff.path, cwd: sessionCwd) }
                }
            }
            .padding(.trailing, -OMPSpace.sm)

            if let diff = fileDiff.diff, !diff.isEmpty {
                let rows = Array(DiffParser.parse(diff).prefix(60))
                ScrollView(.horizontal, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(rows) { row in
                            HStack(spacing: OMPSpace.sm) {
                                Text(row.lineNumber)
                                    .font(OMPFont.count)
                                    .foregroundStyle(palette.muted)
                                    .frame(width: lineNumberWidth, alignment: .trailing)
                                Text(row.text.isEmpty ? " " : row.text)
                                    .font(OMPFont.monoMicro)
                                    .foregroundStyle(rowColor(row.kind))
                                    .fixedSize(horizontal: true, vertical: false)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(rowBackground(row.kind))
                        }
                    }
                }
                .padding(OMPSpace.sm)
                .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.sm))
            }
        }
        .padding(.horizontal, OMPSpace.sm)
        .padding(.bottom, fileDiff.diff?.isEmpty == false ? OMPSpace.sm : 0)
        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
    }

    /// The file operation in sentence case ("Modify", "Create", "Delete").
    private var opLabel: String {
        switch fileDiff.op ?? "modify" {
        case "create": return String(localized: "Create", bundle: .main)
        case "delete": return String(localized: "Delete", bundle: .main)
        case "modify": return String(localized: "Modify", bundle: .main)
        case let other: return other.prefix(1).uppercased() + other.dropFirst()
        }
    }

    private func rowColor(_ kind: DiffRowKind) -> Color {
        switch kind {
        case .add: return palette.diffAddText
        case .delete: return palette.diffDeleteText
        case .hunkHeader: return palette.cyan
        default: return palette.foreground
        }
    }

    private func rowBackground(_ kind: DiffRowKind) -> Color {
        switch kind {
        case .add: return palette.diffAddBackground
        case .delete: return palette.diffDeleteBackground
        default: return .clear
        }
    }
}
