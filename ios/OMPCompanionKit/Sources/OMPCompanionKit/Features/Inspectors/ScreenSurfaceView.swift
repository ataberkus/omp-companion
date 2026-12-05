import SwiftUI
import UIKit

/// The PC's picture and every way of touching it: the same gestures as the web page's Screen view (Direct and Trackpad),
/// pinch zoom with follow-the-cursor/caret, the magnifier, find-cursor, plus iPad hardware keyboards (keys go straight to
/// the PC) and trackpads/mice (pointer, left/right/middle click, scrolling). UIKit so it can be first responder for the
/// keyboard and see pointer buttons and scroll events, which SwiftUI gestures don't expose.
struct ScreenSurface: UIViewRepresentable {
    let socket: ScreenSocketClient
    var image: CGImage?
    var trackpad: Bool
    var scrollMode: Bool
    var loupe: Bool
    var follow: Bool
    var canControl: Bool
    var keyboardShown: Bool
    /// False while a sheet is up: the surface must not take the keyboard from the sheet's text fields.
    var active: Bool
    var reduceMotion: Bool
    var accent: UIColor
    var cursorRevision: Int
    var findTick: Int
    var findRequest: Int
    var fitTick: Int
    var onToggleKeyboard: () -> Void
    var onHaptic: (HapticKind) -> Void

    func makeUIView(context: Context) -> ScreenSurfaceUIView {
        let view = ScreenSurfaceUIView(frame: .zero)
        view.socket = socket
        return view
    }

    func updateUIView(_ view: ScreenSurfaceUIView, context: Context) {
        view.apply(self)
    }

    static func dismantleUIView(_ view: ScreenSurfaceUIView, coordinator: ()) {
        view.letGoLocal()
    }
}

final class ScreenSurfaceUIView: UIView, UIGestureRecognizerDelegate, UIKeyInput {
    weak var socket: ScreenSocketClient?
    private var onToggleKeyboard: (() -> Void)?
    private var onHaptic: ((HapticKind) -> Void)?

    private let imageLayer = CALayer()
    private let cursorLayer = CAShapeLayer()
    private let holdLayer = CAShapeLayer()
    private let loupeLayer = CALayer()
    private let loupeImage = CALayer()
    private let loupeCross = CAShapeLayer()
    private let emptyInput = UIView(frame: .zero)

    private var image: CGImage?
    private var frameSize: CGSize = .zero
    private var scale: CGFloat = 1
    private var offset: CGPoint = .zero
    private var trackpad = false
    private var scrollMode = false
    private var loupeOn = true
    private var follow = true
    private var canControl = false
    private var keyboardShown = false
    private var active = true
    private var reduceMotion = false
    private var accent = UIColor.systemBlue
    /// Trackpad mode's pointer, 0…1 across the picture.
    private var cursor = CGPoint(x: 0.5, y: 0.5)
    private var lastTrackpadMove: CFAbsoluteTime = 0
    private var cursorRevision = 0
    private var findTick = 0
    private var findRequest = 0
    private var fitTick = 0
    private var lastCaret: CGPoint?
    /// The left button is down for a one-finger drag (Direct) or tap-then-drag (Trackpad).
    private var dragging = false
    private var dragPoint = CGPoint.zero
    private var lastTapEnd: CFAbsoluteTime = 0
    private var wheelRemainder = CGPoint.zero
    private var lastPan = CGPoint.zero
    private var lastPan2 = CGPoint.zero
    private var lastScroll = CGPoint.zero
    private var pinchStart: CGFloat = 1
    private var touchStart: CGPoint?
    private var touching = 0
    private var loupeWork: DispatchWorkItem?
    /// Hardware keys down on the PC because they're down here; let go when this view stops being the keyboard's target.
    private var heldHardware: [String] = []
    private var pointerButton: Int?
    private var lastSentWidth = 0
    private var resignObserver: NSObjectProtocol?

    // UITextInputTraits: what's typed goes to the PC as is.
    var autocorrectionType: UITextAutocorrectionType = .no
    var autocapitalizationType: UITextAutocapitalizationType = .none
    var spellCheckingType: UITextSpellCheckingType = .no
    var smartQuotesType: UITextSmartQuotesType = .no
    var smartDashesType: UITextSmartDashesType = .no
    var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
    var keyboardType: UIKeyboardType = .default
    var returnKeyType: UIReturnKeyType = .default

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        clipsToBounds = true
        isMultipleTouchEnabled = true
        imageLayer.contentsGravity = .resize
        imageLayer.magnificationFilter = .linear
        layer.addSublayer(imageLayer)

        cursorLayer.path = UIBezierPath(ovalIn: CGRect(x: -11, y: -11, width: 22, height: 22)).cgPath
        cursorLayer.fillColor = UIColor.white.withAlphaComponent(0.25).cgColor
        cursorLayer.strokeColor = UIColor.white.cgColor
        cursorLayer.lineWidth = 2
        cursorLayer.shadowColor = UIColor.black.cgColor
        cursorLayer.shadowOpacity = 0.8
        cursorLayer.shadowRadius = 1.5
        cursorLayer.shadowOffset = .zero
        cursorLayer.isHidden = true
        cursorLayer.zPosition = 5
        layer.addSublayer(cursorLayer)

        holdLayer.path = UIBezierPath(ovalIn: CGRect(x: -24, y: -24, width: 48, height: 48)).cgPath
        holdLayer.fillColor = nil
        holdLayer.lineWidth = 3
        holdLayer.isHidden = true
        holdLayer.zPosition = 6
        layer.addSublayer(holdLayer)

        let size: CGFloat = 128
        loupeLayer.bounds = CGRect(x: 0, y: 0, width: size, height: size)
        loupeLayer.cornerRadius = size / 2
        loupeLayer.masksToBounds = true
        loupeLayer.borderWidth = 2
        loupeLayer.borderColor = UIColor.white.cgColor
        loupeLayer.backgroundColor = UIColor.black.cgColor
        loupeLayer.isHidden = true
        loupeLayer.zPosition = 10
        loupeImage.frame = loupeLayer.bounds
        loupeImage.contentsGravity = .resize
        loupeLayer.addSublayer(loupeImage)
        let cross = UIBezierPath()
        cross.move(to: CGPoint(x: size / 2 - 10, y: size / 2)); cross.addLine(to: CGPoint(x: size / 2 + 10, y: size / 2))
        cross.move(to: CGPoint(x: size / 2, y: size / 2 - 10)); cross.addLine(to: CGPoint(x: size / 2, y: size / 2 + 10))
        loupeCross.path = cross.cgPath
        loupeCross.strokeColor = UIColor.white.cgColor
        loupeCross.lineWidth = 1.5
        loupeCross.shadowColor = UIColor.black.cgColor
        loupeCross.shadowOpacity = 1
        loupeCross.shadowRadius = 1
        loupeCross.shadowOffset = .zero
        loupeLayer.addSublayer(loupeCross)
        layer.addSublayer(loupeLayer)

        setUpGestures()

        isAccessibilityElement = true
        accessibilityLabel = "The PC's screen"
        accessibilityHint = "Direct touch: tap to click, touch and hold to right-click, drag to select, two fingers to scroll, pinch to zoom."
        accessibilityTraits = .allowsDirectInteraction

        resignObserver = NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.letGoLocal() }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        if let resignObserver { NotificationCenter.default.removeObserver(resignObserver) }
    }

    // MARK: - Settings from SwiftUI

    func apply(_ s: ScreenSurface) {
        onToggleKeyboard = s.onToggleKeyboard
        onHaptic = s.onHaptic
        accent = s.accent
        holdLayer.strokeColor = s.accent.cgColor
        reduceMotion = s.reduceMotion
        if let img = s.image {
            let size = CGSize(width: img.width, height: img.height)
            // Another display or resolution: start from the whole picture again.
            if size != frameSize { frameSize = size; scale = 1; offset = .zero }
        }
        image = s.image
        if trackpad != s.trackpad {
            trackpad = s.trackpad
            if trackpad, let c = socket?.cursor, c.onShared { cursor = CGPoint(x: c.x, y: c.y) }
            accessibilityHint = trackpad
                ? "Trackpad: drag one finger to move the pointer, tap to click, tap then drag to select, two fingers to scroll."
                : "Direct touch: tap to click, touch and hold to right-click, drag to select, two fingers to scroll, pinch to zoom."
        }
        scrollMode = s.scrollMode
        loupeOn = s.loupe
        follow = s.follow
        if canControl != s.canControl {
            canControl = s.canControl
            if !canControl { letGoLocal() }
        }
        active = s.active
        if keyboardShown != s.keyboardShown {
            keyboardShown = s.keyboardShown
            if isFirstResponder { reloadInputViews() }
        }
        syncResponder()
        if s.fitTick != fitTick {
            fitTick = s.fitTick
            scale = 1
            offset = .zero
            redraw(animated: true)
        }
        if s.findTick != findTick {
            findTick = s.findTick
            if socket?.prepareFindCursor() == true { findCursor() }
        }
        if s.findRequest != findRequest {
            findRequest = s.findRequest
            findCursor()
        }
        if s.cursorRevision != cursorRevision {
            cursorRevision = s.cursorRevision
            followPC()
        } else {
            redraw(animated: false)
        }
    }

    // MARK: - Geometry

    /// The picture fitted inside the view at scale 1.
    private var fitRect: CGRect {
        guard frameSize.width > 0, frameSize.height > 0, bounds.width > 0, bounds.height > 0 else { return bounds }
        let s = min(bounds.width / frameSize.width, bounds.height / frameSize.height)
        let size = CGSize(width: frameSize.width * s, height: frameSize.height * s)
        return CGRect(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height)
    }

    /// Where the picture is drawn now, zoom and pan included.
    private var imageRect: CGRect {
        let f = fitRect
        let w = f.width * scale, h = f.height * scale
        return CGRect(x: f.midX + offset.x - w / 2, y: f.midY + offset.y - h / 2, width: w, height: h)
    }

    private func clampOffset() {
        let f = fitRect
        let mx = max(0, (f.width * scale - bounds.width) / 2)
        let my = max(0, (f.height * scale - bounds.height) / 2)
        offset.x = min(mx, max(-mx, offset.x))
        offset.y = min(my, max(-my, offset.y))
    }

    private func rawNormalized(_ p: CGPoint) -> CGPoint {
        let r = imageRect
        guard r.width > 0, r.height > 0 else { return CGPoint(x: 0.5, y: 0.5) }
        return CGPoint(x: (p.x - r.minX) / r.width, y: (p.y - r.minY) / r.height)
    }

    private func normalized(_ p: CGPoint) -> CGPoint {
        let n = rawNormalized(p)
        return CGPoint(x: min(1, max(0, n.x)), y: min(1, max(0, n.y)))
    }

    private func point(_ n: CGPoint) -> CGPoint {
        let r = imageRect
        return CGPoint(x: r.minX + n.x * r.width, y: r.minY + n.y * r.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        clampOffset()
        redraw(animated: false)
        // Auto quality asks for a picture as wide as this view's pixels.
        let px = Int(bounds.width * (window?.screen.scale ?? 2))
        if let socket, px > 0, lastSentWidth == 0 || abs(px - lastSentWidth) > lastSentWidth / 10 {
            lastSentWidth = px
            socket.viewWidthPixels = px
            if socket.prefs.quality == .auto { socket.sendConfig() }
        }
    }

    private func redraw(animated: Bool) {
        CATransaction.begin()
        let animate = animated && !reduceMotion
        CATransaction.setDisableActions(!animate)
        if animate { CATransaction.setAnimationDuration(0.22) }
        imageLayer.contents = image
        imageLayer.frame = imageRect
        cursorLayer.isHidden = !(trackpad && canControl && image != nil)
        cursorLayer.position = point(cursor)
        CATransaction.commit()
    }

    private func center(on n: CGPoint, animated: Bool) {
        let p = point(n)
        offset.x += bounds.midX - p.x
        offset.y += bounds.midY - p.y
        clampOffset()
        redraw(animated: animated)
    }

    private func zoom(to newScale: CGFloat, around p: CGPoint) {
        let n = rawNormalized(p)
        scale = min(5, max(1, newScale))
        let q = point(n)
        offset.x += p.x - q.x
        offset.y += p.y - q.y
        clampOffset()
        redraw(animated: false)
    }

    // MARK: - Following the PC

    /// While zoomed in, keep the PC's text caret (when it moves) or cursor in view, unless a finger is on the picture.
    private func followPC() {
        guard let c = socket?.cursor, c.onShared else { redraw(animated: false); return }
        if trackpad && touching == 0 && !dragging && CFAbsoluteTimeGetCurrent() - lastTrackpadMove > 0.6 {
            cursor = CGPoint(x: c.x, y: c.y)
        }
        var target = CGPoint(x: c.x, y: c.y)
        if let cx = c.caretX, let cy = c.caretY {
            let caret = CGPoint(x: cx, y: cy)
            if caret != lastCaret { target = caret }
            lastCaret = caret
        } else {
            lastCaret = nil
        }
        guard follow, scale > 1.01, touching == 0, !dragging else { redraw(animated: false); return }
        let p = point(target)
        let safe = bounds.insetBy(dx: bounds.width * 0.15, dy: bounds.height * 0.15)
        if safe.contains(p) { redraw(animated: false) } else { center(on: target, animated: true) }
    }

    private func findCursor() {
        guard let c = socket?.cursor, c.onShared else { return }
        let n = CGPoint(x: c.x, y: c.y)
        if trackpad { cursor = n }
        scale = max(scale, 2)
        center(on: n, animated: true)
        ring(at: point(n), find: true)
        UIAccessibility.post(notification: .announcement, argument: "Zoomed in on the PC's cursor.")
    }

    // MARK: - Feedback

    private func ring(at p: CGPoint, find: Bool) {
        let size: CGFloat = find ? 72 : 48
        let l = CAShapeLayer()
        l.frame = CGRect(x: p.x - size / 2, y: p.y - size / 2, width: size, height: size)
        l.path = UIBezierPath(ovalIn: l.bounds.insetBy(dx: 2, dy: 2)).cgPath
        if find {
            l.fillColor = nil
            l.strokeColor = accent.cgColor
            l.lineWidth = 3
        } else {
            l.fillColor = UIColor.white.withAlphaComponent(0.55).cgColor
        }
        l.zPosition = 7
        l.opacity = 0
        layer.addSublayer(l)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.95
        fade.toValue = 0
        let group = CAAnimationGroup()
        if reduceMotion {
            group.animations = [fade]
            group.duration = find ? 1.4 : 0.3
        } else {
            let grow = CABasicAnimation(keyPath: "transform.scale")
            grow.fromValue = find ? 2.4 : 0.3
            grow.toValue = find ? 0.4 : 1.1
            group.animations = [grow, fade]
            group.duration = find ? 0.9 : 0.35
            group.repeatCount = find ? 2 : 1
        }
        l.add(group, forKey: "ring")
        let total = group.duration * Double(max(1, group.repeatCount))
        DispatchQueue.main.asyncAfter(deadline: .now() + total + 0.05) { l.removeFromSuperlayer() }
    }

    private func showHold(at p: CGPoint) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        holdLayer.position = p
        holdLayer.isHidden = false
        CATransaction.commit()
        let shrink = CABasicAnimation(keyPath: "transform.scale")
        shrink.fromValue = reduceMotion ? 1 : 1.6
        shrink.toValue = reduceMotion ? 1 : 0.6
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.25
        fade.toValue = 1
        let group = CAAnimationGroup()
        group.animations = [shrink, fade]
        group.duration = 0.5
        group.fillMode = .forwards
        group.isRemovedOnCompletion = false
        holdLayer.add(group, forKey: "hold")
    }

    private func hideHold() {
        holdLayer.removeAllAnimations()
        holdLayer.isHidden = true
    }

    /// The magnifier, above the finger: three times larger, with a crosshair on the pixel a click goes to.
    private func showLoupe(at p: CGPoint) {
        guard loupeOn, canControl, scale < 3, let image else { return }
        let r = imageRect
        guard r.width > 0, r.height > 0 else { return }
        let size: CGFloat = 128, zoom: CGFloat = 3
        let n = rawNormalized(p)
        let w = size / zoom / r.width, h = size / zoom / r.height
        var y = p.y - size / 2 - 56
        if y - size / 2 < 4 { y = p.y + size / 2 + 56 }
        let x = min(max(size / 2 + 4, p.x), bounds.width - size / 2 - 4)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        loupeImage.contents = image
        loupeImage.contentsRect = CGRect(x: n.x - w / 2, y: n.y - h / 2, width: w, height: h)
        loupeLayer.position = CGPoint(x: x, y: min(bounds.height - size / 2 - 4, y))
        loupeLayer.isHidden = false
        CATransaction.commit()
    }

    private func hideLoupe() {
        loupeWork?.cancel()
        loupeWork = nil
        loupeLayer.isHidden = true
    }

    // MARK: - Gestures

    private var tap1: UITapGestureRecognizer!
    private var tap2: UITapGestureRecognizer!
    private var tap3: UITapGestureRecognizer!
    private var longPress: UILongPressGestureRecognizer!
    private var pan1: UIPanGestureRecognizer!
    private var pan2: UIPanGestureRecognizer!
    private var pinch: UIPinchGestureRecognizer!

    private func setUpGestures() {
        let touchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue), NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        tap1 = UITapGestureRecognizer(target: self, action: #selector(onTap1(_:)))
        tap2 = UITapGestureRecognizer(target: self, action: #selector(onTap2(_:)))
        tap2.numberOfTouchesRequired = 2
        tap3 = UITapGestureRecognizer(target: self, action: #selector(onTap3(_:)))
        tap3.numberOfTouchesRequired = 3
        longPress = UILongPressGestureRecognizer(target: self, action: #selector(onLong(_:)))
        longPress.minimumPressDuration = 0.5
        longPress.allowableMovement = 12
        pan1 = UIPanGestureRecognizer(target: self, action: #selector(onPan1(_:)))
        pan1.minimumNumberOfTouches = 1
        pan1.maximumNumberOfTouches = 1
        pan2 = UIPanGestureRecognizer(target: self, action: #selector(onPan2(_:)))
        pan2.minimumNumberOfTouches = 2
        pan2.maximumNumberOfTouches = 2
        pinch = UIPinchGestureRecognizer(target: self, action: #selector(onPinch(_:)))
        let all: [UIGestureRecognizer] = [tap1!, tap2!, tap3!, longPress!, pan1!, pan2!, pinch!]
        for g in all {
            g.allowedTouchTypes = touchTypes
            g.delegate = self
            addGestureRecognizer(g)
        }
        // A two-finger tap isn't also a one-finger tap, and a three-finger tap isn't a two-finger one.
        tap1.require(toFail: tap2)
        tap2.require(toFail: tap3)

        // iPad trackpad and mouse: scrolling and hovering (clicks arrive as indirect-pointer touches, below).
        let scroll = UIPanGestureRecognizer(target: self, action: #selector(onScroll(_:)))
        scroll.allowedScrollTypesMask = .all
        scroll.allowedTouchTypes = []
        addGestureRecognizer(scroll)
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(onHover(_:)))
        addGestureRecognizer(hover)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        (g === pinch && other === pan2) || (g === pan2 && other === pinch)
    }

    private var ready: Bool { canControl && image != nil && socket != nil }

    @objc private func onTap1(_ g: UITapGestureRecognizer) {
        guard ready, let socket else { return }
        let p = g.location(in: self)
        if trackpad {
            socket.click(0, x: cursor.x, y: cursor.y)
            ring(at: point(cursor), find: false)
        } else {
            guard imageRect.contains(p) else { return }
            let n = normalized(p)
            socket.click(0, x: n.x, y: n.y)
            ring(at: p, find: false)
        }
        lastTapEnd = CFAbsoluteTimeGetCurrent()
        onHaptic?(.lightTap)
    }

    @objc private func onTap2(_ g: UITapGestureRecognizer) {
        guard ready, let socket else { return }
        let n = trackpad ? cursor : normalized(g.location(in: self))
        socket.click(2, x: n.x, y: n.y)
        ring(at: point(n), find: false)
        onHaptic?(.mediumTap)
    }

    @objc private func onTap3(_ g: UITapGestureRecognizer) {
        guard canControl else { return }
        onToggleKeyboard?()
        onHaptic?(.selection)
    }

    @objc private func onLong(_ g: UILongPressGestureRecognizer) {
        guard g.state == .began else { return }
        hideHold()
        hideLoupe()
        guard ready, let socket else { return }
        let p = g.location(in: self)
        if !trackpad && !imageRect.contains(p) { return }
        let n = trackpad ? cursor : normalized(p)
        socket.click(2, x: n.x, y: n.y)
        ring(at: point(n), find: false)
        onHaptic?(.mediumTap)
    }

    @objc private func onPan1(_ g: UIPanGestureRecognizer) {
        guard ready, let socket else { if g.state != .changed { finishDrag(); hideLoupe() }; return }
        let loc = g.location(in: self)
        switch g.state {
        case .began:
            hideHold()
            lastPan = g.translation(in: self)
            wheelRemainder = .zero
            if trackpad {
                if CFAbsoluteTimeGetCurrent() - lastTapEnd < 0.45 {
                    dragging = true
                    dragPoint = cursor
                    socket.sendButton(0, down: true, normalizedX: cursor.x, normalizedY: cursor.y)
                    onHaptic?(.lightTap)
                }
            } else if !scrollMode {
                let start = CGPoint(x: loc.x - lastPan.x, y: loc.y - lastPan.y)
                guard imageRect.contains(start) else { return }
                let n = normalized(start)
                socket.sendMove(normalizedX: n.x, normalizedY: n.y)
                socket.sendButton(0, down: true, normalizedX: n.x, normalizedY: n.y)
                dragging = true
                dragPoint = normalized(loc)
                socket.sendMove(normalizedX: dragPoint.x, normalizedY: dragPoint.y)
                showLoupe(at: loc)
                onHaptic?(.lightTap)
            }
        case .changed:
            let t = g.translation(in: self)
            let d = CGPoint(x: t.x - lastPan.x, y: t.y - lastPan.y)
            lastPan = t
            if trackpad {
                moveTrackpad(by: d, velocity: g.velocity(in: self))
            } else if scrollMode {
                wheel(d)
            } else if dragging {
                dragPoint = normalized(loc)
                socket.sendMove(normalizedX: dragPoint.x, normalizedY: dragPoint.y)
                showLoupe(at: loc)
            }
        default:
            finishDrag()
            hideLoupe()
        }
    }

    private func finishDrag() {
        guard dragging else { return }
        dragging = false
        socket?.sendButton(0, down: false, normalizedX: dragPoint.x, normalizedY: dragPoint.y)
    }

    /// Trackpad pointer: relative, and faster the faster the finger moves; the zoomed view keeps the pointer in sight.
    private func moveTrackpad(by d: CGPoint, velocity v: CGPoint) {
        let r = imageRect
        guard r.width > 0, r.height > 0, let socket else { return }
        let accel = 1 + min(2.5, hypot(v.x, v.y) / 900)
        cursor.x = min(1, max(0, cursor.x + d.x * accel / r.width))
        cursor.y = min(1, max(0, cursor.y + d.y * accel / r.height))
        lastTrackpadMove = CFAbsoluteTimeGetCurrent()
        if dragging { dragPoint = cursor }
        socket.sendMove(normalizedX: cursor.x, normalizedY: cursor.y)
        if scale > 1.01 {
            let p = point(cursor)
            let inner = bounds.insetBy(dx: 24, dy: 24)
            if p.x < inner.minX { offset.x += inner.minX - p.x } else if p.x > inner.maxX { offset.x -= p.x - inner.maxX }
            if p.y < inner.minY { offset.y += inner.minY - p.y } else if p.y > inner.maxY { offset.y -= p.y - inner.maxY }
            clampOffset()
        }
        redraw(animated: false)
    }

    /// Finger movement to wheel steps (120 per notch, about 30 points of travel), content following the finger.
    private func wheel(_ d: CGPoint) {
        guard let socket else { return }
        wheelRemainder.x -= d.x * 4
        wheelRemainder.y += d.y * 4
        let dx = Int(wheelRemainder.x), dy = Int(wheelRemainder.y)
        guard dx != 0 || dy != 0 else { return }
        wheelRemainder.x -= CGFloat(dx)
        wheelRemainder.y -= CGFloat(dy)
        socket.sendWheel(dx: dx, dy: dy)
    }

    @objc private func onPan2(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began:
            lastPan2 = g.translation(in: self)
            wheelRemainder = .zero
            hideHold()
        case .changed:
            let t = g.translation(in: self)
            let d = CGPoint(x: t.x - lastPan2.x, y: t.y - lastPan2.y)
            lastPan2 = t
            if !trackpad && scale > 1.01 {
                offset.x += d.x
                offset.y += d.y
                clampOffset()
                redraw(animated: false)
            } else if ready {
                wheel(d)
            }
        default:
            break
        }
    }

    @objc private func onPinch(_ g: UIPinchGestureRecognizer) {
        switch g.state {
        case .began:
            pinchStart = scale
            hideHold()
            hideLoupe()
        case .changed:
            guard g.numberOfTouches >= 2 else { return }
            zoom(to: pinchStart * g.scale, around: g.location(in: self))
        default:
            break
        }
    }

    @objc private func onScroll(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began:
            lastScroll = g.translation(in: self)
            wheelRemainder = .zero
        case .changed:
            let t = g.translation(in: self)
            let d = CGPoint(x: t.x - lastScroll.x, y: t.y - lastScroll.y)
            lastScroll = t
            if ready { wheel(d) }
        default:
            break
        }
    }

    @objc private func onHover(_ g: UIHoverGestureRecognizer) {
        guard ready, let socket, g.state == .began || g.state == .changed else { return }
        let p = g.location(in: self)
        guard imageRect.contains(p) else { return }
        let n = normalized(p)
        cursor = n
        socket.sendMove(normalizedX: n.x, normalizedY: n.y)
    }

    // MARK: - Touches: hold ring, delayed magnifier, and iPad pointer clicks

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let p = t.location(in: self)
            if t.type == .indirectPointer {
                pointerDown(at: p, event: event)
            } else {
                touching += 1
                guard touching == 1, ready, !trackpad, imageRect.contains(p) else { hideHold(); hideLoupe(); continue }
                touchStart = p
                showHold(at: p)
                let work = DispatchWorkItem { [weak self] in
                    guard let self, self.touching == 1, let start = self.touchStart else { return }
                    self.showLoupe(at: start)
                }
                loupeWork = work
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.18, execute: work)
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let p = t.location(in: self)
            if t.type == .indirectPointer {
                guard pointerButton != nil, let socket else { continue }
                let n = normalized(p)
                socket.sendMove(normalizedX: n.x, normalizedY: n.y)
            } else if let start = touchStart, hypot(p.x - start.x, p.y - start.y) > 12 {
                hideHold()
                if !dragging { hideLoupe() }
                touchStart = nil
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        endTouches(touches)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        endTouches(touches)
    }

    private func endTouches(_ touches: Set<UITouch>) {
        for t in touches {
            if t.type == .indirectPointer {
                pointerUp(at: t.location(in: self))
            } else {
                touching = max(0, touching - 1)
            }
        }
        if touching == 0 {
            touchStart = nil
            hideHold()
            if !dragging { hideLoupe() }
        }
    }

    private func pointerDown(at p: CGPoint, event: UIEvent?) {
        guard ready, let socket, imageRect.contains(p), pointerButton == nil else { return }
        let mask = event?.buttonMask ?? .primary
        let button = mask.contains(.secondary) ? 2 : mask.contains(UIEvent.ButtonMask.button(3)) ? 1 : 0
        let n = normalized(p)
        pointerButton = button
        socket.sendMove(normalizedX: n.x, normalizedY: n.y)
        socket.sendButton(button, down: true, normalizedX: n.x, normalizedY: n.y)
    }

    private func pointerUp(at p: CGPoint) {
        guard let button = pointerButton else { return }
        pointerButton = nil
        let n = normalized(p)
        socket?.sendButton(button, down: false, normalizedX: n.x, normalizedY: n.y)
    }

    // MARK: - Keyboard

    override var canBecomeFirstResponder: Bool { canControl }

    /// No soft keyboard unless asked for; a hardware keyboard still types into the PC.
    override var inputView: UIView? { keyboardShown ? nil : emptyInput }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { letGoLocal() } else { DispatchQueue.main.async { [weak self] in self?.syncResponder() } }
    }

    private func syncResponder() {
        guard window != nil else { return }
        if canControl && active && !isFirstResponder {
            becomeFirstResponder()
        } else if (!canControl || !active) && isFirstResponder {
            resignFirstResponder()
        }
        inputAssistantItem.leadingBarButtonGroups = []
        inputAssistantItem.trailingBarButtonGroups = []
    }

    override func resignFirstResponder() -> Bool {
        releaseHardwareKeys()
        return super.resignFirstResponder()
    }

    /// Lets go of everything this view holds down on the PC: hardware keys, a drag's button, a pointer button.
    func letGoLocal() {
        releaseHardwareKeys()
        finishDrag()
        if let button = pointerButton {
            pointerButton = nil
            socket?.sendButton(button, down: false)
        }
        touching = 0
        touchStart = nil
        hideHold()
        hideLoupe()
    }

    private func releaseHardwareKeys() {
        guard !heldHardware.isEmpty else { return }
        for code in heldHardware.reversed() { socket?.sendKey(code: code, down: false) }
        heldHardware.removeAll()
    }

    var hasText: Bool { true }

    func insertText(_ text: String) {
        socket?.typed(text)
    }

    func deleteBackward() {
        guard canControl else { return }
        socket?.tapKey(code: "Backspace")
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = Set<UIPress>()
        for press in presses {
            guard canControl, let socket, let key = press.key, let code = Self.domCode(key.keyCode) else { rest.insert(press); continue }
            if !socket.latchedMods.isEmpty && !Self.modifierCodes.contains(code) {
                // A Keys-row latch (Ctrl, Win…) wraps this key.
                socket.tapKey(code: code)
                continue
            }
            if !heldHardware.contains(code) { heldHardware.append(code) }
            socket.sendKey(code: code, down: true)
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = keysUp(presses)
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = keysUp(presses)
        if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
    }

    private func keysUp(_ presses: Set<UIPress>) -> Set<UIPress> {
        var rest = Set<UIPress>()
        for press in presses {
            guard let key = press.key, let code = Self.domCode(key.keyCode) else { rest.insert(press); continue }
            if let i = heldHardware.firstIndex(of: code) {
                heldHardware.remove(at: i)
                socket?.sendKey(code: code, down: false)
            }
        }
        return rest
    }

    private static let modifierCodes: Set<String> = ["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "CapsLock"]

    private static let hidCodes: [Int: String] = [
        0x28: "Enter", 0x29: "Escape", 0x2A: "Backspace", 0x2B: "Tab", 0x2C: "Space", 0x2D: "Minus", 0x2E: "Equal",
        0x2F: "BracketLeft", 0x30: "BracketRight", 0x31: "Backslash", 0x33: "Semicolon", 0x34: "Quote", 0x35: "Backquote",
        0x36: "Comma", 0x37: "Period", 0x38: "Slash", 0x39: "CapsLock", 0x46: "PrintScreen", 0x47: "ScrollLock", 0x48: "Pause",
        0x49: "Insert", 0x4A: "Home", 0x4B: "PageUp", 0x4C: "Delete", 0x4D: "End", 0x4E: "PageDown", 0x4F: "ArrowRight",
        0x50: "ArrowLeft", 0x51: "ArrowDown", 0x52: "ArrowUp", 0x53: "NumLock", 0x54: "NumpadDivide", 0x55: "NumpadMultiply",
        0x56: "NumpadSubtract", 0x57: "NumpadAdd", 0x58: "NumpadEnter", 0x63: "NumpadDecimal", 0x64: "IntlBackslash",
        0x65: "ContextMenu", 0x7F: "AudioVolumeMute", 0x80: "AudioVolumeUp", 0x81: "AudioVolumeDown",
        0xE0: "ControlLeft", 0xE1: "ShiftLeft", 0xE2: "AltLeft", 0xE3: "MetaLeft",
        0xE4: "ControlRight", 0xE5: "ShiftRight", 0xE6: "AltRight", 0xE7: "MetaRight",
    ]

    /// HID usage (what an iPad keyboard reports) to the key code the companion understands (the browser's KeyboardEvent.code).
    static func domCode(_ usage: UIKeyboardHIDUsage) -> String? {
        let v = usage.rawValue
        switch v {
        case 0x04...0x1D: return "Key" + String(Character(UnicodeScalar(UInt8(0x41 + v - 0x04))))
        case 0x1E...0x26: return "Digit\(v - 0x1D)"
        case 0x27: return "Digit0"
        case 0x3A...0x45: return "F\(v - 0x39)"
        case 0x68...0x73: return "F\(v - 0x5B)"
        case 0x59...0x61: return "Numpad\(v - 0x58)"
        case 0x62: return "Numpad0"
        default: return hidCodes[v]
        }
    }
}
