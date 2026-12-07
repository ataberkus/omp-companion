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
    let onTapImage: (LightboxImagePayload) -> Void

    @State private var isExpanded: Bool
    @State private var showFullResult = false

    private let tool: ToolRecord
    private let summary: ToolCallSummary

    /// `initiallyExpanded` overrides the default (open when the call has diffs or failed; an image read stays closed and
    /// shows its image in the header, as on the web dashboard).
    init(
        store: AppStore,
        sessionCwd: String,
        message: TranscriptMessage,
        initiallyExpanded: Bool? = nil,
        onTapImage: @escaping (LightboxImagePayload) -> Void
    ) {
        self.store = store
        self.sessionCwd = sessionCwd
        self.message = message
        self.onTapImage = onTapImage
        let tool = message.tool ?? ToolRecord(name: "tool", status: "done")
        self.tool = tool
        self.summary = ToolCallSummary(tool: tool, fallbackText: message.text)
        let hasVisuals = !(tool.files?.isEmpty ?? true)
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
            .accessibilityLabel(headerAccessibilityLabel)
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
            if !isExpanded, let images = tool.images, !images.isEmpty {
                ToolImageThumbs(store: store, images: images)
                    .padding(.top, 1)
            }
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
            imageGallery(images)
        } else if let issue = tool.imageIssue, !issue.isEmpty {
            imageIssueView(issue)
        }

        if let result = tool.result, !result.isEmpty {
            resultView(result)
        }
    }

    private var headerAccessibilityLabel: String {
        guard let count = tool.images?.count, count > 0 else { return summary.accessibilityLabel }
        return summary.accessibilityLabel + ", " + (count == 1 ? String(localized: "1 image", bundle: .main) : String(localized: "\(count) images", bundle: .main))
    }

    /// The file an image read named (without read's line-range suffix), for Open file.
    private var readFile: String? {
        guard tool.name == "read", summary.kind == .path, let path = summary.primary, !path.isEmpty, !path.contains("://") else { return nil }
        return path.replacingOccurrences(of: #"(?<=[^\\/]):\d+(-\d*)?$"#, with: "", options: .regularExpression)
    }

    private func imageName(_ ref: ToolImageRef, index: Int, count: Int) -> String {
        if let name = ref.name, !name.isEmpty { return name }
        if count == 1, let file = readFile { return URL(fileURLWithPath: file).lastPathComponent }
        return String(localized: "Image \(index + 1)", bundle: .main)
    }

    private var openFileAction: (() -> Void)? {
        guard let file = readFile else { return nil }
        return { Task { await store.openInEditor(path: file, cwd: sessionCwd) } }
    }

    /// One image at its own size within the card (capped in height), or several as a grid of tiles; each opens full size,
    /// with the card's other images a swipe away.
    @ViewBuilder
    private func imageGallery(_ images: [ToolImageRef]) -> some View {
        if images.count == 1, let ref = images.first {
            let name = imageName(ref, index: 0, count: 1)
            ToolImageView(store: store, ref: ref, style: .full, name: name, onOpenFile: openFileAction) { data in
                onTapImage(galleryPayload(images, index: 0, data: data))
            }
        } else {
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: OMPSpace.sm, alignment: .top)], alignment: .leading, spacing: OMPSpace.sm) {
                    ForEach(Array(images.enumerated()), id: \.offset) { index, ref in
                        let name = imageName(ref, index: index, count: images.count)
                        ToolImageView(store: store, ref: ref, style: .tile, name: name) { data in
                            onTapImage(galleryPayload(images, index: index, data: data))
                        }
                    }
                }
                if let open = openFileAction {
                    Button("Open file", action: open)
                        .font(OMPFont.micro.weight(.semibold))
                        .frame(minHeight: 44)
                        .buttonStyle(.borderless)
                        .tint(palette.accent)
                }
            }
        }
    }

    /// The card's images for the viewer, opened at the tapped one (whose bytes are already loaded; the others load there).
    private func galleryPayload(_ images: [ToolImageRef], index: Int, data: Data) -> LightboxImagePayload {
        LightboxImagePayload(items: images.enumerated().map { i, ref in
            LightboxImageItem(
                title: imageName(ref, index: i, count: images.count),
                data: i == index ? data : nil,
                isFull: i == index,
                fullId: ref.id,
                pixelWidth: ref.w,
                pixelHeight: ref.h,
                byteCount: ref.size
            )
        }, index: index)
    }

    /// Why the image a read named is not shown (too large, an unsupported format, the file moved or deleted).
    private func imageIssueView(_ issue: String) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                Image(systemName: "photo")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
                Text(issue)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let open = openFileAction {
                Button("Open file", action: open)
                    .font(OMPFont.micro.weight(.semibold))
                    .frame(minHeight: 44)
                    .buttonStyle(.borderless)
                    .tint(palette.accent)
            }
        }
        .padding(OMPSpace.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
        .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(palette.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
        .accessibilityElement(children: .contain)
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

// MARK: - Tool-result images

/// A tool-result image as a card shows it: a header thumbnail, the card's one image with its caption (name, pixel size,
/// file size, Open file), or a grid tile with its caption. It loads through the store (memory, the device's offline
/// cache, then the companion), so a cached image shows offline, and shows its loading, failed (tap to retry) and
/// no-longer-stored states instead of a broken image.
struct ToolImageView: View {
    /// thumb: a closed card's 32 pt header icon; full: the card's one image with its caption; tile: a grid tile with its
    /// caption; chip: a 96 pt square without caption (a user message's attached image), tappable like full and tile.
    enum Style { case thumb, full, tile, chip }

    @Environment(\.ompPalette) private var palette
    let store: AppStore
    let ref: ToolImageRef
    let style: Style
    let name: String
    let onOpenFile: (() -> Void)?
    let onTap: ((Data) -> Void)?

    init(store: AppStore, ref: ToolImageRef, style: Style, name: String = "", onOpenFile: (() -> Void)? = nil, onTap: ((Data) -> Void)? = nil) {
        self.store = store
        self.ref = ref
        self.style = style
        self.name = name
        self.onOpenFile = onOpenFile
        self.onTap = onTap
    }

    private enum Phase { case loading, loaded(Data), gone, failed }

    @State private var phase: Phase = .loading
    @State private var image: Image?
    @State private var pixels: CGSize?
    @State private var attempt = 0

    var body: some View {
        Group {
            switch style {
            case .thumb:
                picture
                    .frame(width: 32, height: 32)
                    .clipShape(RoundedRectangle(cornerRadius: OMPRadius.xs))
                    .overlay(RoundedRectangle(cornerRadius: OMPRadius.xs).stroke(palette.border, lineWidth: 1))
            case .chip:
                framedPicture
            case .full, .tile:
                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                    framedPicture
                    caption
                }
            }
        }
        .task(id: "\(ref.id)#\(attempt)") { await load() }
    }

    private func load() async {
        if case .loaded = phase { return }
        phase = .loading
        switch await store.loadToolImage(id: ref.id) {
        case .loaded(let data):
            #if canImport(UIKit)
            if let ui = UIImage(data: data) {
                image = Image(uiImage: ui)
                pixels = CGSize(width: ui.size.width * ui.scale, height: ui.size.height * ui.scale)
            }
            #endif
            phase = .loaded(data)
        case .gone:
            phase = .gone
        case .failed:
            phase = .failed
        }
    }

    /// The image, or the state standing in for it, at the size its style gives.
    @ViewBuilder
    private var picture: some View {
        if case .loaded = phase, let image {
            switch style {
            case .full: image.resizable().scaledToFit()
            case .thumb, .tile, .chip: image.resizable().scaledToFill()
            }
        } else {
            ZStack {
                palette.raised
                switch phase {
                case .loading:
                    ProgressView().controlSize(style == .thumb ? .mini : .regular)
                case .gone:
                    stateLabel(String(localized: "No longer stored", bundle: .main), icon: "photo.badge.exclamationmark")
                case .failed:
                    stateLabel(String(localized: "Couldn’t load. Tap to retry", bundle: .main), icon: "arrow.clockwise")
                case .loaded:
                    stateLabel(String(localized: "Can’t show this image", bundle: .main), icon: "photo")
                }
            }
        }
    }

    @ViewBuilder
    private func stateLabel(_ text: String, icon: String) -> some View {
        if style == .thumb {
            Image(systemName: icon).font(OMPFont.micro).foregroundStyle(palette.muted)
        } else {
            VStack(spacing: OMPSpace.xs) {
                Image(systemName: icon).font(OMPFont.meta)
                Text(text).font(OMPFont.micro).multilineTextAlignment(.center)
            }
            .foregroundStyle(palette.muted)
            .padding(OMPSpace.sm)
        }
    }

    /// Full: the image at its own ratio, as wide as the card and at most 320 pt tall; a placeholder of the known ratio
    /// while it loads. Tile: a 4:3 crop. Tapped: full size in the lightbox, or a retry after a failure.
    @ViewBuilder
    private var framedPicture: some View {
        let shape = RoundedRectangle(cornerRadius: OMPRadius.md)
        Button {
            switch phase {
            case .loaded(let data): onTap?(data)
            case .failed: attempt += 1
            default: break
            }
        } label: {
            Group {
                if style == .chip {
                    Color.clear
                        .frame(width: 96, height: 96)
                        .overlay { picture }
                } else if style == .tile {
                    Color.clear
                        .aspectRatio(4.0 / 3.0, contentMode: .fit)
                        .overlay { picture }
                } else if case .loaded = phase, image != nil {
                    picture.frame(maxHeight: 320)
                } else {
                    picture
                        .aspectRatio(placeholderRatio, contentMode: .fit)
                        .frame(maxWidth: 360, maxHeight: 240)
                }
            }
            .clipShape(shape)
            .overlay(shape.stroke(palette.border, lineWidth: 1))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: style == .chip ? nil : .infinity, alignment: .leading)
        .accessibilityLabel(accessibilityLabel)
        .accessibilityHint(accessibilityHint)
    }

    private var placeholderRatio: CGFloat {
        if let w = ref.w, let h = ref.h, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
        return 4.0 / 3.0
    }

    private var accessibilityLabel: String {
        switch phase {
        case .loading: return String(localized: "\(name), loading", bundle: .main)
        case .gone: return String(localized: "\(name), no longer stored", bundle: .main)
        case .failed: return String(localized: "\(name), couldn’t load", bundle: .main)
        case .loaded: return name
        }
    }

    private var accessibilityHint: String {
        switch phase {
        case .loaded: return String(localized: "Shows the image full size", bundle: .main)
        case .failed: return String(localized: "Tries loading the image again", bundle: .main)
        default: return ""
        }
    }

    /// Pixel size and file size: from the companion when it knew them, else from the loaded image.
    private var meta: String {
        var parts: [String] = []
        if let w = ref.w, let h = ref.h, w > 0, h > 0 {
            parts.append("\(w) × \(h)")
        } else if let pixels {
            parts.append("\(Int(pixels.width)) × \(Int(pixels.height))")
        }
        var bytes = ref.size ?? 0
        if bytes == 0, case .loaded(let data) = phase { bytes = data.count }
        if bytes > 0 { parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)) }
        return parts.joined(separator: " · ")
    }

    private var caption: some View {
        HStack(alignment: .center, spacing: OMPSpace.sm) {
            VStack(alignment: .leading, spacing: 0) {
                Text(name)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !meta.isEmpty {
                    Text(meta)
                        .font(OMPFont.count)
                        .foregroundStyle(palette.muted)
                        .lineLimit(1)
                }
            }
            .accessibilityElement(children: .combine)
            if style == .full, let onOpenFile {
                Spacer(minLength: OMPSpace.xs)
                Button("Open file", action: onOpenFile)
                    .font(OMPFont.micro.weight(.semibold))
                    .frame(minHeight: 44)
                    .buttonStyle(.borderless)
                    .tint(palette.accent)
            }
        }
    }
}

/// A closed card's (or group's) images in its header, up to three, so they are seen without opening it.
struct ToolImageThumbs: View {
    @Environment(\.ompPalette) private var palette
    let store: AppStore
    let images: [ToolImageRef]

    var body: some View {
        HStack(spacing: 3) {
            ForEach(Array(images.prefix(3).enumerated()), id: \.offset) { _, ref in
                ToolImageView(store: store, ref: ref, style: .thumb)
            }
            if images.count > 3 {
                Text("+\(images.count - 3)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted)
            }
        }
        .accessibilityHidden(true)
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
