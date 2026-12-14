import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct StatusPill: View {
    @Environment(\.ompPalette) private var palette
    public let status: SessionStatus
    public var compact: Bool = false

    public init(status: SessionStatus, compact: Bool = false) {
        self.status = status
        self.compact = compact
    }

    private var glance: SessionGlance {
        SessionGlance.of(status: status, needsInput: false, isWorking: status == .running || status == .queued)
    }

    public var body: some View {
        HStack(spacing: OMPSpace.xs) {
            SessionGlanceIndicator(glance)
            if !compact {
                Text(status.label)
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(glance.color(palette))
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, compact ? 0 : OMPSpace.xs)
        .padding(.trailing, compact ? 0 : OMPSpace.xs)
        .background(compact ? Color.clear : glance.color(palette).opacity(0.12), in: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Status: \(status.label)")
    }
}

public struct DiagnosticErrorBanner: View {
    @Environment(\.ompPalette) private var palette
    public let title: String
    public let message: String
    public let kind: TailscaleErrorKind
    public let isOfflineCache: Bool
    public var onRetry: (() -> Void)?
    public var onEditHost: (() -> Void)?

    public init(
        title: String,
        message: String,
        kind: TailscaleErrorKind,
        isOfflineCache: Bool = false,
        onRetry: (() -> Void)? = nil,
        onEditHost: (() -> Void)? = nil
    ) {
        self.title = title
        self.message = message
        self.kind = kind
        self.isOfflineCache = isOfflineCache
        self.onRetry = onRetry
        self.onEditHost = onEditHost
    }

    private var tint: Color {
        isOfflineCache ? palette.amber : palette.red
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                Image(systemName: isOfflineCache ? "wifi.slash" : "exclamationmark.triangle.fill")
                    .foregroundStyle(tint)
                    .font(OMPFont.meta.weight(.semibold))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                    Text(title)
                        .font(OMPFont.body.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(message)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(kind.remediation)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) { actionButtons }
                VStack(alignment: .leading, spacing: OMPSpace.xs) { actionButtons }
            }
        }
        .padding(OMPSpace.md)
        .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                .stroke(tint.opacity(0.28), lineWidth: 1)
        )
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private var actionButtons: some View {
        if let onRetry {
            Button {
                onRetry()
            } label: {
                Label("Retry", systemImage: "arrow.clockwise")
                    .font(OMPFont.meta.weight(.semibold))
                    .padding(.horizontal, OMPSpace.md)
                    .frame(minHeight: 32)
                    .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .foregroundStyle(tint)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        if let onEditHost, kind.isAuthFailure || kind.isConnectivityFailure {
            Button {
                onEditHost()
            } label: {
                Label("Host Settings", systemImage: "slider.horizontal.3")
                    .font(OMPFont.meta.weight(.semibold))
                    .padding(.horizontal, OMPSpace.md)
                    .frame(minHeight: 32)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .foregroundStyle(palette.foreground)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// Loading rows shaped like the real ones (a status glyph, a title and a meta line), as on the web's skeleton list.
public struct SkeletonListPlaceholder: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public var count: Int = 5
    @State private var shimmer = false

    public init(count: Int = 5) {
        self.count = count
    }

    public var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<count, id: \.self) { index in
                HStack(alignment: .top, spacing: OMPSpace.sm) {
                    Circle()
                        .fill(palette.raised)
                        .frame(width: 10, height: 10)
                        .padding(.top, 3)
                    VStack(alignment: .leading, spacing: OMPSpace.xs + density.rowLineSpacing) {
                        RoundedRectangle(cornerRadius: OMPRadius.xs)
                            .fill(palette.raised)
                            .frame(height: 12)
                            .frame(maxWidth: index.isMultiple(of: 2) ? 220 : 170)
                        RoundedRectangle(cornerRadius: OMPRadius.xs)
                            .fill(palette.raised)
                            .frame(height: 9)
                            .frame(maxWidth: index.isMultiple(of: 3) ? 140 : 190)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, OMPSpace.md)
                .padding(.vertical, OMPSpace.sm + density.rowVerticalPadding)
                .overlay(alignment: .bottom) {
                    Rectangle().fill(palette.border).frame(height: 1).padding(.leading, OMPSpace.md + 18)
                }
            }
        }
        .opacity(shimmer && !reduceMotion ? 0.5 : 0.9)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading")
        .onAppear {
            // Reduce Motion: a static placeholder instead of the pulsing shimmer.
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                shimmer = true
            }
        }
    }
}

public struct OMPEmptyStateView: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .title2) private var iconSize: CGFloat = 26
    public let systemImage: String
    public let title: String
    public let message: String
    public var actionTitle: String?
    public var action: (() -> Void)?

    public init(
        systemImage: String,
        title: String,
        message: String,
        actionTitle: String? = nil,
        action: (() -> Void)? = nil
    ) {
        self.systemImage = systemImage
        self.title = title
        self.message = message
        self.actionTitle = actionTitle
        self.action = action
    }

    public var body: some View {
        VStack(spacing: OMPSpace.sm) {
            Image(systemName: systemImage)
                .font(.system(size: iconSize, weight: .regular))
                .foregroundStyle(palette.muted)
                .frame(width: iconSize * 1.9, height: iconSize * 1.9)
                .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
                .padding(.bottom, OMPSpace.xs)
                .accessibilityHidden(true)
            Text(title)
                .font(OMPFont.title)
                .foregroundStyle(palette.foreground)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Text(message)
                .font(OMPFont.body)
                .foregroundStyle(palette.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 340)
            if let actionTitle, let action {
                Button(action: action) {
                    Text(actionTitle)
                        .font(OMPFont.body.weight(.semibold))
                        .padding(.horizontal, OMPSpace.lg)
                        .frame(minHeight: 44)
                        .foregroundStyle(palette.accentForeground)
                        .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.top, OMPSpace.sm)
            }
        }
        .padding(.vertical, OMPSpace.xl)
        .padding(.horizontal, OMPSpace.lg)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
    }
}

public struct DataURLImageView: View {
    public let dataURL: String
    @State private var decodedData: Data?

    public init(dataURL: String) {
        self.dataURL = dataURL
    }

    public var body: some View {
        Group {
            if let data = decodedData ?? ImageAttachmentProcessor.decodeDataURL(dataURL) {
                PlatformRawImageView(data: data)
            } else {
                Color.secondary.opacity(0.2)
            }
        }
        .onAppear {
            decodedData = ImageAttachmentProcessor.decodeDataURL(dataURL)
        }
    }
}

public struct PlatformRawImageView: View {
    public let data: Data

    public init(data: Data) {
        self.data = data
    }

    public var body: some View {
        #if canImport(UIKit)
        if let uiImage = UIImage(data: data) {
            Image(uiImage: uiImage)
                .resizable()
                .scaledToFit()
        } else {
            Image(systemName: "photo")
                .foregroundStyle(.secondary)
        }
        #else
        Image(systemName: "photo")
        #endif
    }
}

#if canImport(UIKit)
public struct CameraImagePicker: UIViewControllerRepresentable {
    @Environment(\.dismiss) private var dismiss
    public let onCapture: (UIImage) -> Void

    public init(onCapture: @escaping (UIImage) -> Void) {
        self.onCapture = onCapture
    }

    public func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        picker.delegate = context.coordinator
        return picker
    }

    public func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    public func makeCoordinator() -> Coordinator {
        Coordinator(dismiss: dismiss, onCapture: onCapture)
    }

    public final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let dismiss: DismissAction
        let onCapture: (UIImage) -> Void

        init(dismiss: DismissAction, onCapture: @escaping (UIImage) -> Void) {
            self.dismiss = dismiss
            self.onCapture = onCapture
        }

        public func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage {
                onCapture(image)
            }
            dismiss()
        }

        public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            dismiss()
        }
    }
}
#endif

public enum CompanionFormatters {
    // Formatters are expensive to create and this runs per row; the shared instances are thread-safe.
    nonisolated(unsafe) private static let relativeFormatter: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()

    public static func relativeDate(_ isoString: String?) -> String {
        guard let date = SidebarLayoutHelper.parseISODate(isoString) else { return "" }
        return relativeFormatter.localizedString(for: date, relativeTo: Date())
    }

    public static func formatTokens(_ n: Int?) -> String {
        guard let n else { return "0" }
        if n >= 1_000_000 { return String(format: "%.1fM", Double(n) / 1_000_000) }
        if n >= 1_000 { return String(format: "%.1fk", Double(n) / 1_000) }
        return "\(n)"
    }

    public static func formatCost(_ cost: Double?) -> String {
        guard let cost, cost > 0 else { return "$0.00" }
        // A fraction of a cent still reads as a cost, never as $0.0000.
        if cost < 0.0001 { return "<$0.0001" }
        if cost < 0.01 { return String(format: "$%.4f", cost) }
        return String(format: "$%.2f", cost)
    }

    public static func formatBytes(_ bytes: Int64?) -> String {
        guard let bytes else { return "0 B" }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}
