import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// MARK: - Payload

/// One image the viewer shows: `data` at once when it is known (a message's preview, or a tool image already loaded),
/// then the companion's stored full-size copy (`fullId`, `GET /api/tool-image?id=`) once that loads, unless `data`
/// already is that copy (`isFull`). Pixel and byte size are what the companion knew, until the image itself is loaded.
public struct LightboxImageItem: Identifiable, Hashable, Sendable {
    public let id = UUID()
    public var title: String
    public var data: Data?
    public var isFull: Bool
    public var fullId: String?
    public var pixelWidth: Int?
    public var pixelHeight: Int?
    public var byteCount: Int?

    public init(
        title: String,
        data: Data?,
        isFull: Bool = false,
        fullId: String? = nil,
        pixelWidth: Int? = nil,
        pixelHeight: Int? = nil,
        byteCount: Int? = nil
    ) {
        self.title = title
        self.data = data
        self.isFull = isFull
        self.fullId = fullId
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.byteCount = byteCount
    }
}

/// The images opened together (a message's attachments, a tool card's images), shown from `index`.
public struct LightboxImagePayload: Identifiable, Sendable {
    public let id = UUID()
    public let items: [LightboxImageItem]
    public let index: Int

    public init(items: [LightboxImageItem], index: Int = 0) {
        self.items = items
        self.index = min(max(0, index), max(0, items.count - 1))
    }
}

/// Opens `payload` without the full-screen cover's own slide up: the viewer fades and scales in by itself.
func presentLightbox(_ payload: LightboxImagePayload, in binding: Binding<LightboxImagePayload?>) {
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) { binding.wrappedValue = payload }
}

extension View {
    /// The full-screen image viewer for `item` (ImageLightboxSheet); `store` loads the stored full-size images.
    @MainActor @ViewBuilder
    func imageLightbox(item: Binding<LightboxImagePayload?>, store: AppStore?) -> some View {
        #if canImport(UIKit)
        fullScreenCover(item: item) { payload in
            ImageLightboxSheet(payload: payload, store: store)
                .presentationBackground(.clear)
        }
        #else
        self
        #endif
    }
}

// MARK: - A user message's images

/// A user message's attached images as 96 pt tiles: its previews (shown at once) or, for a transcript's prompt, the stored
/// images themselves. Tapped, all of them open in the viewer at the tapped one, each then loading its stored full size.
struct MessageImageStrip: View {
    @Environment(\.ompPalette) private var palette
    let store: AppStore
    let previews: [String]
    let refs: [ToolImageRef]
    let onOpen: (LightboxImagePayload) -> Void

    private var count: Int { previews.isEmpty ? refs.count : previews.count }

    private func title(_ index: Int) -> String {
        if let name = index < refs.count ? refs[index].name : nil, !name.isEmpty { return name }
        return String(localized: "Attachment \(index + 1)", bundle: .main)
    }

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: OMPSpace.sm) {
                if previews.isEmpty {
                    ForEach(Array(refs.enumerated()), id: \.offset) { index, ref in
                        ToolImageView(store: store, ref: ref, style: .chip, name: title(index)) { data in
                            open(at: index, data: data)
                        }
                    }
                } else {
                    ForEach(Array(previews.enumerated()), id: \.offset) { index, src in
                        Button {
                            open(at: index, data: ImageAttachmentProcessor.decodeDataURL(src))
                        } label: {
                            DataURLImageView(dataURL: src)
                                .frame(width: 96, height: 96)
                                .clipShape(RoundedRectangle(cornerRadius: OMPRadius.md))
                                .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(palette.border, lineWidth: 1))
                                .contentShape(RoundedRectangle(cornerRadius: OMPRadius.md))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(count > 1
                            ? String(localized: "View attachment \(index + 1) of \(count)", bundle: .main)
                            : String(localized: "View attachment", bundle: .main))
                        .accessibilityHint(String(localized: "Shows the image full size", bundle: .main))
                    }
                }
            }
        }
    }

    /// Opens every image of the message at `index`; `data` is the tapped one's bytes (the stored image itself when the
    /// message has no previews, else its preview).
    private func open(at index: Int, data: Data?) {
        let items = (0..<count).map { i -> LightboxImageItem in
            let ref = i < refs.count ? refs[i] : nil
            let shown: Data? = previews.isEmpty ? (i == index ? data : nil) : (i == index ? data : ImageAttachmentProcessor.decodeDataURL(previews[i]))
            return LightboxImageItem(
                title: title(i),
                data: shown,
                isFull: previews.isEmpty && i == index,
                fullId: ref?.id,
                pixelWidth: ref?.w,
                pixelHeight: ref?.h,
                byteCount: ref?.size
            )
        }
        onOpen(LightboxImagePayload(items: items, index: index))
    }
}

#if canImport(UIKit)

// MARK: - Viewer

/// The full-screen image viewer, as in Photos: the image fits the screen (never enlarged past its own pixels), then pinch
/// zooms toward the fingers and carries on from where the last pinch left it, a double tap zooms toward the tap (filling
/// the screen's other side, so a tall screenshot fills the width) or back, one finger pans with the edges held on screen,
/// a swipe pages between the images opened together, a downward drag (unzoomed) closes, and a tap hides the bars.
/// The bars: Close, name and pixel/byte size, "2 / 5", Share, Copy; ‹ − 100% + › (100% switches fit and 1:1).
/// A message's preview shows at once and its stored full-size copy replaces it in place once loaded.
@MainActor
public struct ImageLightboxSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    public let payload: LightboxImagePayload
    let store: AppStore?

    @State private var index: Int
    @State private var zoom = LightboxZoomController()
    @State private var loaded: [UUID: LightboxLoaded] = [:]
    @State private var fullState: [UUID: LightboxFullState] = [:]
    @State private var chromeHidden = false
    @State private var shown = false
    @State private var closing = false
    @State private var dragOffset: CGFloat = 0
    @State private var copiedAt: Date?

    public init(payload: LightboxImagePayload, store: AppStore? = nil) {
        self.payload = payload
        self.store = store
        _index = State(initialValue: payload.index)
    }

    private var items: [LightboxImageItem] { payload.items }
    private var current: LightboxImageItem? { items.indices.contains(index) ? items[index] : nil }
    private var currentImage: UIImage? { current.flatMap { loaded[$0.id]?.image } }

    public var body: some View {
        ZStack {
            Color.black
                .opacity(shown ? max(0.2, 1 - Double(dragOffset) / 400) : 0)
                .ignoresSafeArea()
            pages
                .offset(y: dragOffset)
                .scaleEffect(shown ? 1 - min(dragOffset / 2000, 0.12) : 0.94)
                .opacity(shown ? 1 : 0)
                .ignoresSafeArea()
            chrome
                .opacity(chromeHidden || dragOffset > 0 || !shown ? 0 : 1)
                .allowsHitTesting(!chromeHidden && shown && !closing)
        }
        .statusBarHidden(chromeHidden)
        .persistentSystemOverlays(chromeHidden ? .hidden : .automatic)
        .onAppear {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { shown = true }
        }
        .accessibilityAction(.escape) { close() }
    }

    // MARK: Pages

    private var pages: some View {
        TabView(selection: $index) {
            ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                page(item, at: i).tag(i)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
    }

    @ViewBuilder
    private func page(_ item: LightboxImageItem, at i: Int) -> some View {
        Group {
            if let image = loaded[item.id]?.image {
                ZoomableImage(
                    image: image,
                    isCurrent: i == index,
                    controller: zoom,
                    reduceMotion: reduceMotion,
                    onSingleTap: toggleChrome,
                    onDismissDrag: dismissDrag
                )
                .accessibilityElement()
                .accessibilityLabel(item.title)
                .accessibilityAddTraits(.isImage)
                .accessibilityZoomAction { action in
                    if action.direction == .zoomIn { zoom.zoomIn() } else { zoom.zoomOut() }
                }
            } else if let state = fullState[item.id], state != .loading {
                unavailable(item, gone: state == .gone)
            } else {
                ProgressView()
                    .tint(.white)
                    .controlSize(.large)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityLabel(String(localized: "Loading image", bundle: .main))
            }
        }
        .task(id: item.id) { await load(item) }
    }

    private func unavailable(_ item: LightboxImageItem, gone: Bool) -> some View {
        VStack(spacing: OMPSpace.md) {
            Image(systemName: gone ? "photo.badge.exclamationmark" : "exclamationmark.triangle")
                .font(.largeTitle)
                .accessibilityHidden(true)
            Text(gone
                ? String(localized: "This image is no longer stored on the companion.", bundle: .main)
                : String(localized: "Couldn’t load this image.", bundle: .main))
                .multilineTextAlignment(.center)
            if !gone {
                Button(String(localized: "Try again", bundle: .main)) {
                    fullState[item.id] = nil
                    Task { await load(item) }
                }
                .font(.body.weight(.semibold))
                .frame(minWidth: 44, minHeight: 44)
                .padding(.horizontal, OMPSpace.md)
                .background(.white.opacity(0.15), in: Capsule())
            }
        }
        .foregroundStyle(.white)
        .padding(OMPSpace.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Shows what the item carries at once, then its stored full-size copy when it has one.
    private func load(_ item: LightboxImageItem) async {
        if loaded[item.id] == nil, let data = item.data, let image = await LightboxDecode.image(data) {
            loaded[item.id] = LightboxLoaded(image: image, data: data, isFull: item.isFull || item.fullId == nil)
        }
        guard loaded[item.id]?.isFull != true, let id = item.fullId else { return }
        guard let store else {
            if loaded[item.id] == nil { fullState[item.id] = .failed }
            return
        }
        fullState[item.id] = .loading
        switch await store.loadToolImage(id: id) {
        case .loaded(let data):
            if let image = await LightboxDecode.image(data) {
                loaded[item.id] = LightboxLoaded(image: image, data: data, isFull: true)
                fullState[item.id] = nil
            } else {
                fullState[item.id] = .failed
            }
        case .gone:
            fullState[item.id] = .gone
        case .failed:
            fullState[item.id] = .failed
        }
    }

    // MARK: Bars

    private var chrome: some View {
        VStack(spacing: 0) {
            topBar
            Spacer(minLength: 0)
            if copiedAt != nil {
                Text(String(localized: "Image copied", bundle: .main))
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.sm)
                    .background(.black.opacity(0.7), in: Capsule())
                    .padding(.bottom, OMPSpace.sm)
                    .transition(.opacity)
                    .accessibilityHidden(true)
            }
            bottomBar
        }
        .foregroundStyle(.white)
        .buttonStyle(.plain)
    }

    private var topBar: some View {
        HStack(spacing: OMPSpace.sm) {
            chromeButton("xmark", label: String(localized: "Close", bundle: .main)) { close() }
                .keyboardShortcut(.cancelAction)
            VStack(alignment: .leading, spacing: 1) {
                Text(current?.title ?? "")
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !meta.isEmpty {
                    Text(meta)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if items.count > 1 {
                Text("\(index + 1) / \(items.count)")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(.white.opacity(0.15), in: Capsule())
                    .accessibilityLabel(String(localized: "Image \(index + 1) of \(items.count)", bundle: .main))
            }
            if let image = currentImage {
                ShareLink(
                    item: Image(uiImage: image),
                    preview: SharePreview(current?.title ?? "Image", image: Image(uiImage: image))
                ) {
                    chromeIcon("square.and.arrow.up")
                }
                .accessibilityLabel(String(localized: "Share image", bundle: .main))
                chromeButton("doc.on.doc", label: String(localized: "Copy image", bundle: .main)) { copy(image) }
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.top, OMPSpace.xs)
        .padding(.bottom, OMPSpace.xl)
        .background(
            LinearGradient(colors: [.black.opacity(0.75), .clear], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea(edges: .top)
        )
    }

    private var bottomBar: some View {
        HStack(spacing: OMPSpace.sm) {
            if items.count > 1 {
                chromeButton("chevron.left", label: String(localized: "Previous image", bundle: .main)) { go(-1) }
                    .keyboardShortcut(.leftArrow, modifiers: [])
            }
            chromeButton("minus.magnifyingglass", label: String(localized: "Zoom out", bundle: .main)) { zoom.zoomOut() }
                .keyboardShortcut("-", modifiers: [])
            Button { zoom.toggleActualSize() } label: {
                Text("\(zoom.percent)%")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                    .frame(minWidth: 66, minHeight: 44)
                    .background(.white.opacity(0.15), in: Capsule())
                    .contentShape(Capsule())
            }
            .keyboardShortcut("0", modifiers: [])
            .accessibilityLabel(String(localized: "Zoom \(zoom.percent) percent", bundle: .main))
            .accessibilityHint(zoom.isActualSize
                ? String(localized: "Fits the image to the screen", bundle: .main)
                : String(localized: "Shows the image at actual size, one image pixel per point", bundle: .main))
            chromeButton("plus.magnifyingglass", label: String(localized: "Zoom in", bundle: .main)) { zoom.zoomIn() }
                .keyboardShortcut("=", modifiers: [])
            if items.count > 1 {
                chromeButton("chevron.right", label: String(localized: "Next image", bundle: .main)) { go(1) }
                    .keyboardShortcut(.rightArrow, modifiers: [])
            }
        }
        .padding(.horizontal, OMPSpace.md)
        .padding(.top, OMPSpace.xl)
        .padding(.bottom, OMPSpace.sm)
        .frame(maxWidth: .infinity)
        .background(
            LinearGradient(colors: [.clear, .black.opacity(0.75)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea(edges: .bottom)
        )
    }

    private func chromeButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { chromeIcon(symbol) }
            .accessibilityLabel(label)
    }

    private func chromeIcon(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 17, weight: .semibold))
            .frame(width: 44, height: 44)
            .background(.white.opacity(0.15), in: Circle())
            .contentShape(Circle())
    }

    /// Pixel size and byte size of the image shown (the stored image's own once loaded), and whether that is still loading
    /// or only its preview can be shown.
    private var meta: String {
        guard let item = current else { return "" }
        let shown = loaded[item.id]
        var parts: [String] = []
        let shownPixels = shown.map { (Int($0.image.size.width * $0.image.scale), Int($0.image.size.height * $0.image.scale)) }
        var pixels = shownPixels
        if shown?.isFull != true, let w = item.pixelWidth, let h = item.pixelHeight { pixels = (w, h) }
        if let pixels, pixels.0 > 0, pixels.1 > 0 { parts.append("\(pixels.0) × \(pixels.1)") }
        if let bytes = shown?.isFull == true ? shown?.data.count : item.byteCount, bytes > 0 {
            parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
        }
        switch fullState[item.id] {
        case .loading?:
            parts.append(String(localized: "Loading full size…", bundle: .main))
        case .gone? where shown != nil:
            parts.append(String(localized: "Preview only: no longer stored", bundle: .main))
        case .failed? where shown != nil:
            parts.append(String(localized: "Preview only: full size couldn’t load", bundle: .main))
        default:
            break
        }
        return parts.joined(separator: " · ")
    }

    // MARK: Actions

    private func go(_ step: Int) {
        guard items.count > 1 else { return }
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25)) {
            index = (index + step + items.count) % items.count
        }
    }

    private func toggleChrome() {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { chromeHidden.toggle() }
    }

    private func copy(_ image: UIImage) {
        UIPasteboard.general.image = image
        UIAccessibility.post(notification: .announcement, argument: String(localized: "Image copied", bundle: .main))
        let stamp = Date()
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { copiedAt = stamp }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            if copiedAt == stamp {
                withAnimation(reduceMotion ? nil : .easeIn(duration: 0.2)) { copiedAt = nil }
            }
        }
    }

    private func dismissDrag(_ drag: LightboxDismissDrag) {
        switch drag {
        case .changed(let y):
            dragOffset = max(0, y)
        case .ended(let y, let velocity):
            if y > 110 || (velocity > 900 && y > 30) {
                close()
            } else {
                withAnimation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85)) { dragOffset = 0 }
            }
        }
    }

    /// Fades and shrinks away, then leaves without the cover's slide down (none at all with Reduce Motion).
    private func close() {
        guard !closing else { return }
        closing = true
        var transaction = Transaction()
        transaction.disablesAnimations = true
        if reduceMotion {
            withTransaction(transaction) { dismiss() }
            return
        }
        withAnimation(.easeIn(duration: 0.18)) { shown = false }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(180))
            withTransaction(transaction) { dismiss() }
        }
    }
}

/// An image decoded for display, and whether it is the stored full-size copy.
struct LightboxLoaded {
    let image: UIImage
    let data: Data
    let isFull: Bool
}

enum LightboxFullState: Equatable {
    case loading, gone, failed
}

enum LightboxDecode {
    /// Decoded off the main thread, so a 5 MB screenshot doesn't stall the first frame it shows in.
    static func image(_ data: Data) async -> UIImage? {
        guard let image = UIImage(data: data) else { return nil }
        return await image.byPreparingForDisplay() ?? image
    }
}

/// The page on screen's zoom, for the bars: its percentage (100% is one image pixel per point) and the zoom commands.
@MainActor
@Observable
final class LightboxZoomController {
    var percent = 100
    var isZoomed = false
    var isActualSize = false
    @ObservationIgnored weak var view: ZoomImageScrollView?

    func zoomIn() { view?.zoom(by: 1.5) }
    func zoomOut() { view?.zoom(by: 1 / 1.5) }
    func toggleActualSize() { view?.toggleActualSize() }
}

enum LightboxDismissDrag {
    case changed(CGFloat)
    case ended(CGFloat, CGFloat)
}

// MARK: - Zoomable image

/// One page's image in a UIScrollView: native pinch with momentum and bounce, kept zoom between pinches, edges held on
/// screen. The image view is laid out at the image's pixel size and zoomed by the scroll view, so Core Animation draws
/// from the full bitmap at every zoom; from 4 screen pixels per image pixel it samples nearest, keeping text pixels crisp.
struct ZoomableImage: UIViewRepresentable {
    let image: UIImage
    let isCurrent: Bool
    let controller: LightboxZoomController
    let reduceMotion: Bool
    let onSingleTap: () -> Void
    let onDismissDrag: (LightboxDismissDrag) -> Void

    func makeUIView(context: Context) -> ZoomImageScrollView {
        ZoomImageScrollView()
    }

    func updateUIView(_ view: ZoomImageScrollView, context: Context) {
        view.reduceMotion = reduceMotion
        view.onSingleTap = onSingleTap
        view.onDismissDrag = onDismissDrag
        // The full-size copy replacing the preview keeps the same place and displayed size.
        if view.image !== image { view.setImage(image) }
        if isCurrent {
            controller.view = view
            view.onZoomChange = { [weak controller] percent, zoomed, actual in
                guard let controller else { return }
                if controller.percent != percent { controller.percent = percent }
                if controller.isZoomed != zoomed { controller.isZoomed = zoomed }
                if controller.isActualSize != actual { controller.isActualSize = actual }
            }
            DispatchQueue.main.async { view.reportZoom() }
        } else {
            view.onZoomChange = nil
            // A page swiped away is back at fit when it returns, as in Photos.
            if view.isZoomed { view.fitImage(animated: false) }
        }
    }
}

final class ZoomImageScrollView: UIScrollView, UIScrollViewDelegate {
    private let imageView = UIImageView()
    private(set) var image: UIImage?
    var reduceMotion = false
    var onSingleTap: (() -> Void)?
    var onDismissDrag: ((LightboxDismissDrag) -> Void)?
    var onZoomChange: ((Int, Bool, Bool) -> Void)?
    private var pixelSize = CGSize(width: 1, height: 1)
    private var laidOutSize = CGSize.zero
    private var dismissPan: UIPanGestureRecognizer?

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        decelerationRate = .fast
        bouncesZoom = true
        backgroundColor = .clear
        imageView.layer.minificationFilter = .trilinear
        imageView.accessibilityIgnoresInvertColors = true
        addSubview(imageView)

        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(doubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        addGestureRecognizer(doubleTap)
        let singleTap = UITapGestureRecognizer(target: self, action: #selector(singleTapped))
        singleTap.require(toFail: doubleTap)
        addGestureRecognizer(singleTap)
        let pan = UIPanGestureRecognizer(target: self, action: #selector(dismissPanned(_:)))
        addGestureRecognizer(pan)
        dismissPan = pan
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    var isZoomed: Bool { zoomScale > minimumZoomScale * 1.01 }

    /// Double-tap target: the screen's other side filled (a tall screenshot fills the width), at least twice the fit.
    private var fillScale: CGFloat {
        let fill = max(bounds.width / pixelSize.width, bounds.height / pixelSize.height)
        return min(maximumZoomScale, max(minimumZoomScale * 2, fill))
    }

    func setImage(_ new: UIImage) {
        let keep = image != nil && laidOutSize != .zero && isZoomed
        let shownWidth = imageView.frame.width
        let centre = CGPoint(
            x: (contentOffset.x + bounds.width / 2) / max(1, contentSize.width),
            y: (contentOffset.y + bounds.height / 2) / max(1, contentSize.height)
        )
        image = new
        imageView.image = new
        pixelSize = CGSize(width: max(1, new.size.width * new.scale), height: max(1, new.size.height * new.scale))
        zoomScale = 1
        imageView.frame = CGRect(origin: .zero, size: pixelSize)
        contentSize = pixelSize
        guard bounds.width > 0, bounds.height > 0 else { return } // layoutSubviews fits it once laid out
        laidOutSize = bounds.size
        updateLimits()
        if keep {
            zoomScale = min(maximumZoomScale, max(minimumZoomScale, shownWidth / pixelSize.width))
            centreContent()
            contentOffset = clamped(CGPoint(
                x: centre.x * contentSize.width - bounds.width / 2,
                y: centre.y * contentSize.height - bounds.height / 2
            ))
        } else {
            showFit()
        }
        updateFilter()
        reportZoom()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard image != nil, bounds.width > 0, bounds.height > 0, bounds.size != laidOutSize else { return }
        let wasFit = laidOutSize == .zero || !isZoomed
        laidOutSize = bounds.size
        updateLimits()
        if wasFit || zoomScale < minimumZoomScale {
            showFit()
        } else {
            centreContent()
            contentOffset = clamped(contentOffset)
        }
        updateFilter()
        reportZoom()
    }

    private func updateLimits() {
        let fit = min(bounds.width / pixelSize.width, bounds.height / pixelSize.height, 1)
        minimumZoomScale = fit
        maximumZoomScale = max(4, fit * 4)
    }

    private func showFit() {
        zoomScale = minimumZoomScale
        centreContent()
        contentOffset = CGPoint(x: -contentInset.left, y: -contentInset.top)
    }

    /// An image smaller than the screen on an axis sits in its middle.
    private func centreContent() {
        let x = max(0, (bounds.width - contentSize.width) / 2)
        let y = max(0, (bounds.height - contentSize.height) / 2)
        let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
        if contentInset != inset { contentInset = inset }
    }

    private func clamped(_ point: CGPoint) -> CGPoint {
        let minX = -contentInset.left, maxX = max(minX, contentSize.width - bounds.width + contentInset.right)
        let minY = -contentInset.top, maxY = max(minY, contentSize.height - bounds.height + contentInset.bottom)
        return CGPoint(x: min(maxX, max(minX, point.x)), y: min(maxY, max(minY, point.y)))
    }

    private func updateFilter() {
        let screenScale = window?.screen.scale ?? traitCollection.displayScale
        let filter: CALayerContentsFilter = isZoomed && zoomScale * screenScale >= 4 ? .nearest : .linear
        if imageView.layer.magnificationFilter != filter { imageView.layer.magnificationFilter = filter }
    }

    func reportZoom() {
        // At fit the page's swipe and the downward drag take one finger; zoomed, it pans the image.
        isScrollEnabled = isZoomed
        onZoomChange?(Int((zoomScale * 100).rounded()), isZoomed, abs(zoomScale - 1) < 0.01)
    }

    // MARK: Zoom commands

    func zoom(by factor: CGFloat) {
        zoom(toScale: zoomScale * factor, around: CGPoint(x: bounds.midX, y: bounds.midY))
    }

    /// 1:1 (one image pixel per point), or from there back to fit; when 1:1 is the fit, 200%.
    func toggleActualSize() {
        let middle = CGPoint(x: bounds.midX, y: bounds.midY)
        if abs(zoomScale - 1) < 0.01 {
            if minimumZoomScale >= 0.99 { zoom(toScale: 2, around: middle) } else { fitImage(animated: true) }
        } else {
            zoom(toScale: 1, around: middle)
        }
    }

    func fitImage(animated: Bool) {
        if animated && !reduceMotion {
            setZoomScale(minimumZoomScale, animated: true)
        } else {
            showFit()
            updateFilter()
            reportZoom()
        }
    }

    /// Zooms to `scale` keeping `point` (in the scroll view's own coordinates) where it is on screen, as far as the edges allow.
    private func zoom(toScale scale: CGFloat, around point: CGPoint) {
        let target = min(maximumZoomScale, max(minimumZoomScale, scale))
        if target <= minimumZoomScale * 1.001 {
            fitImage(animated: true)
            return
        }
        let p = convert(point, to: imageView)
        let size = CGSize(width: bounds.width / target, height: bounds.height / target)
        zoom(to: CGRect(x: p.x - size.width / 2, y: p.y - size.height / 2, width: size.width, height: size.height), animated: !reduceMotion)
    }

    // MARK: Gestures

    @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
        if isZoomed {
            fitImage(animated: true)
        } else {
            zoom(toScale: fillScale, around: gesture.location(in: self))
        }
    }

    @objc private func singleTapped() {
        onSingleTap?()
    }

    @objc private func dismissPanned(_ gesture: UIPanGestureRecognizer) {
        let translation = gesture.translation(in: window).y
        let velocity = gesture.velocity(in: window).y
        switch gesture.state {
        case .began, .changed:
            onDismissDrag?(.changed(translation))
        case .ended:
            onDismissDrag?(.ended(translation, velocity))
        default:
            onDismissDrag?(.ended(0, 0))
        }
    }

    /// The downward drag that closes the viewer starts only unzoomed and only for a mostly downward movement; sideways
    /// ones go on to the page swipe.
    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if let pan = dismissPan, gestureRecognizer === pan {
            guard !isZoomed, onDismissDrag != nil else { return false }
            let velocity = pan.velocity(in: self)
            return velocity.y > 0 && velocity.y > abs(velocity.x) * 1.2
        }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }

    // MARK: UIScrollViewDelegate

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        imageView
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        centreContent()
        updateFilter()
        reportZoom()
    }
}

#endif
