import SwiftUI

// MARK: - Activity Group

/// A turn's run of tool calls and thoughts as one line, as on the web dashboard: "Read 3 files, ran 12 commands
/// +80 −4 ›". Opened, it lists the steps one line each; a step shows its details (command, diff, output) only when
/// tapped. The running group opens by itself and closes once the turn moves on, unless the reader toggled it.
struct ActivityGroupView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let sessionCwd: String
    let messages: [TranscriptMessage]
    let live: Bool
    /// Keep the group open when its turn moves on: the reader is scrolled up, and folding it would move what they read.
    let holdOpenWhenSettled: Bool
    /// Called then, so the owner can keep it open unless the reader chose otherwise.
    let onSettledWhileHeld: () -> Void
    @Binding var isOpen: Bool
    let onTapImage: (LightboxImagePayload) -> Void

    var body: some View {
        let lines = messages.map(ActivityStepLine.init(message:))
        let summary = ActivityGroupSummary(messages: messages, lines: lines, live: live)
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(OMPMotion.standard(reduceMotion)) { isOpen.toggle() }
            } label: {
                header(summary)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityLabel(summary))
            .accessibilityValue(isOpen ? Text("Expanded") : Text("Collapsed"))
            .accessibilityAddTraits(.isButton)

            if isOpen {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(messages.enumerated()), id: \.element.id) { index, msg in
                        ActivityStepRow(
                            store: store,
                            sessionCwd: sessionCwd,
                            message: msg,
                            line: lines[index],
                            running: live && index == messages.count - 1,
                            onTapImage: onTapImage
                        )
                    }
                }
                .padding(.leading, OMPSpace.md)
                .overlay(alignment: .leading) {
                    Rectangle().fill(palette.border).frame(width: 1).padding(.leading, OMPSpace.xs)
                }
                .padding(.top, OMPSpace.xxs)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: live) { wasLive, isLive in
            if wasLive, !isLive, holdOpenWhenSettled { onSettledWhileHeld() }
        }
    }

    private func header(_ summary: ActivityGroupSummary) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing) {
            HStack(spacing: OMPSpace.sm) {
                if live {
                    ProgressView().controlSize(.mini).tint(palette.accent)
                }
                Text(summary.phrase)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if summary.hasChanges {
                    DiffStatLabel(adds: summary.adds, dels: summary.dels)
                }
                if summary.failed > 0 {
                    Text("\(summary.failed) failed")
                        .font(OMPFont.micro.weight(.semibold))
                        .foregroundStyle(palette.red)
                        .fixedSize()
                }
                // A closed group shows its steps' images, as the web dashboard's header does.
                if !isOpen {
                    let images = messages.flatMap { $0.tool?.images ?? [] }
                    if !images.isEmpty {
                        ToolImageThumbs(store: store, images: images)
                    }
                }
                Spacer(minLength: OMPSpace.xs)
                Image(systemName: "chevron.right")
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.muted)
                    .rotationEffect(.degrees(isOpen ? 90 : 0))
            }
            if let current = summary.current {
                Text(current)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted.opacity(0.8))
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.vertical, density.rowVerticalPadding)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func accessibilityLabel(_ summary: ActivityGroupSummary) -> String {
        var parts = [summary.phrase]
        if summary.hasChanges { parts.append("+\(summary.adds) −\(summary.dels)") }
        if summary.failed > 0 { parts.append(String(localized: "\(summary.failed) failed", bundle: .main)) }
        if let current = summary.current { parts.append(current) }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Activity Step

/// One step of an activity group on one line ("Ran `npm test`", "Edited **App.swift** +3 −1"); tapping it opens the
/// step's full card underneath.
private struct ActivityStepRow: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    let sessionCwd: String
    let message: TranscriptMessage
    let line: ActivityStepLine
    let running: Bool
    let onTapImage: (LightboxImagePayload) -> Void

    @State private var isOpen = false

    private var failed: Bool { message.tool?.status == "error" }

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            Button {
                withAnimation(OMPMotion.standard(reduceMotion)) { isOpen.toggle() }
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    Text(lineText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if line.bucket == .edit {
                        DiffStatLabel(adds: line.adds, dels: line.dels)
                    }
                    Spacer(minLength: OMPSpace.xs)
                    if !isOpen, let images = message.tool?.images, !images.isEmpty {
                        ToolImageThumbs(store: store, images: images)
                    }
                    if running && message.tool?.status != "done" && message.tool?.status != "error" {
                        ProgressView().controlSize(.mini).tint(palette.accent)
                    } else if failed {
                        Image(systemName: "xmark.circle.fill")
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.red)
                    }
                    Image(systemName: "chevron.right")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                }
                .padding(.vertical, density.rowVerticalPadding)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityText)
            .accessibilityValue(isOpen ? Text("Expanded") : Text("Collapsed"))
            .accessibilityAddTraits(.isButton)

            if isOpen {
                if message.role == .thinking {
                    Text(message.text)
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.muted)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(density.cardPadding)
                        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous).stroke(palette.border, lineWidth: 1))
                } else {
                    ToolExecutionCard(
                        store: store,
                        sessionCwd: sessionCwd,
                        message: message,
                        initiallyExpanded: true,
                        onTapImage: onTapImage
                    )
                }
            }
        }
    }

    private var lineText: AttributedString {
        var text = AttributedString(line.verb)
        text.font = OMPFont.meta
        text.foregroundColor = failed ? palette.red : palette.muted
        if let bold = line.bold {
            var part = AttributedString(" " + bold)
            part.font = OMPFont.meta.weight(.semibold)
            part.foregroundColor = palette.foreground
            text += part
        }
        if let detail = line.detail {
            var part = AttributedString(" " + detail)
            part.font = OMPFont.meta
            part.foregroundColor = palette.muted
            text += part
        }
        if let code = line.code {
            var part = AttributedString(" " + String(code.prefix(160)))
            part.font = OMPFont.mono
            part.foregroundColor = palette.cyan
            text += part
        }
        return text
    }

    private var accessibilityText: String {
        [line.verb, line.bold, line.detail, line.code].compactMap { $0 }.joined(separator: " ")
    }
}

/// "+80 −4" in the diff colors.
private struct DiffStatLabel: View {
    @Environment(\.ompPalette) private var palette
    let adds: Int
    let dels: Int

    var body: some View {
        HStack(spacing: 3) {
            Text(verbatim: "+\(adds)").foregroundStyle(palette.green)
            Text(verbatim: "−\(dels)").foregroundStyle(palette.red)
        }
        .font(OMPFont.count)
        .fixedSize()
    }
}
