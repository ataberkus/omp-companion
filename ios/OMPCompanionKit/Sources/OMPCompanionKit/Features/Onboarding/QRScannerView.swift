import SwiftUI
import AVFoundation

#if canImport(UIKit)
import UIKit
#endif

public struct QRScannerView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .title) private var markSize: CGFloat = 52
    @FocusState private var linkFocused: Bool
    public let onScanned: (String) -> Void

    @State private var permissionDenied = false
    @State private var cameraUnavailable = false
    @State private var manualLink = ""

    public init(onScanned: @escaping (String) -> Void) {
        self.onScanned = onScanned
    }

    private var trimmedLink: String {
        manualLink.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func useManualLink() {
        guard !trimmedLink.isEmpty else { return }
        onScanned(trimmedLink)
        dismiss()
    }

    /// No camera (denied or missing): paste the pairing link instead. Scrolls, so it stays usable in landscape with the
    /// keyboard up and at large text sizes.
    private var manualEntry: some View {
        ScrollView {
            VStack(spacing: OMPSpace.lg) {
                RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                    .fill(palette.brandGradient)
                    .frame(width: markSize, height: markSize)
                    .overlay(
                        Image(systemName: "qrcode.viewfinder")
                            .font(.system(size: markSize * 0.46, weight: .semibold))
                            .foregroundStyle(palette.accentForeground)
                    )
                    .accessibilityHidden(true)

                VStack(spacing: OMPSpace.xs) {
                    Text(permissionDenied ? "Camera access is disabled" : "Camera is unavailable on this device")
                        .font(OMPFont.title)
                        .foregroundStyle(palette.foreground)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    Text("Copy the pairing link from OMP Control Room on your computer (Settings, Pair iOS app) and paste it below.")
                        .font(OMPFont.body)
                        .foregroundStyle(palette.muted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                TextField("omp://connect?url=... or JSON", text: $manualLink, axis: .vertical)
                    .font(OMPFont.mono)
                    .lineLimit(1...4)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($linkFocused)
                    .submitLabel(.go)
                    .onSubmit(useManualLink)
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.vertical, OMPSpace.sm)
                    .frame(minHeight: 44)
                    .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous)
                            .stroke(linkFocused ? palette.accentLine : palette.border, lineWidth: 1)
                    )

                Button(action: useManualLink) {
                    Text("Use Pasted Link")
                        .font(OMPFont.body.weight(.semibold))
                        .foregroundStyle(palette.accentForeground)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.md, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(trimmedLink.isEmpty)
                .opacity(trimmedLink.isEmpty ? 0.5 : 1)

                #if canImport(UIKit)
                Button {
                    if let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                        manualLink = text
                    }
                } label: {
                    Label("Paste From Clipboard", systemImage: "doc.on.clipboard")
                        .font(OMPFont.body.weight(.medium))
                        .foregroundStyle(palette.accent)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                #endif
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, OMPSpace.lg)
            .padding(.vertical, OMPSpace.xl)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    public var body: some View {
        NavigationStack {
            ZStack {
                palette.background.ignoresSafeArea()

                if cameraUnavailable || permissionDenied {
                    manualEntry
                } else {
                    #if canImport(UIKit)
                    CameraQRPreview(
                        onCode: { code in
                            onScanned(code)
                            dismiss()
                        },
                        onUnavailable: {
                            cameraUnavailable = true
                        }
                    )
                    .ignoresSafeArea()
                    .accessibilityLabel("Camera viewfinder")
                    #endif

                    GeometryReader { proxy in
                        let side = min(240, min(proxy.size.width, proxy.size.height) * 0.6)
                        VStack(spacing: OMPSpace.md) {
                            Spacer(minLength: 0)
                            RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                                .stroke(palette.accent, lineWidth: 2)
                                .frame(width: side, height: side)
                                .accessibilityHidden(true)
                            Spacer(minLength: 0)
                            VStack(spacing: OMPSpace.xs) {
                                Text("Point your camera at the Pair iOS App QR code in OMP Control Room")
                                    .font(OMPFont.body.weight(.medium))
                                    .foregroundStyle(.primary)
                                    .multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                                Button("Paste From Clipboard Instead") {
                                    #if canImport(UIKit)
                                    if let text = UIPasteboard.general.string, !text.isEmpty {
                                        onScanned(text)
                                        dismiss()
                                    }
                                    #endif
                                }
                                .font(OMPFont.body.weight(.semibold))
                                .tint(palette.accent)
                                .frame(minHeight: 44)
                            }
                            .padding(.horizontal, OMPSpace.lg)
                            .padding(.vertical, OMPSpace.sm)
                            .frame(maxWidth: 420)
                            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
                            .padding(.horizontal, OMPSpace.lg)
                            .padding(.bottom, OMPSpace.lg)
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
            .navigationTitle("Scan pairing code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .task {
                await checkCameraPermission()
            }
        }
    }

    private func checkCameraPermission() async {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            permissionDenied = false
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            permissionDenied = !granted
        default:
            permissionDenied = true
        }
    }
}

#if canImport(UIKit)
private struct CameraQRPreview: UIViewControllerRepresentable {
    let onCode: (String) -> Void
    let onUnavailable: () -> Void

    func makeUIViewController(context: Context) -> QRScannerController {
        let controller = QRScannerController()
        controller.onCode = onCode
        controller.onUnavailable = onUnavailable
        return controller
    }

    func updateUIViewController(_ uiViewController: QRScannerController, context: Context) {}
}

private final class QRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    var onUnavailable: (() -> Void)?

    private var session: AVCaptureSession?
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var didEmit = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        setupSession()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let s = session
        DispatchQueue.global(qos: .userInitiated).async {
            if s?.isRunning == false { s?.startRunning() }
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let s = session
        DispatchQueue.global(qos: .userInitiated).async {
            if s?.isRunning == true { s?.stopRunning() }
        }
    }

    private func setupSession() {
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device) else {
            onUnavailable?()
            return
        }
        let session = AVCaptureSession()
        guard session.canAddInput(input) else {
            onUnavailable?()
            return
        }
        session.addInput(input)

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            onUnavailable?()
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        guard output.availableMetadataObjectTypes.contains(.qr) else {
            onUnavailable?()
            return
        }
        output.metadataObjectTypes = [.qr]
        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        self.previewLayer = preview
        self.session = session
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !didEmit,
              let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let stringValue = obj.stringValue,
              !stringValue.isEmpty else {
            return
        }
        didEmit = true
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        session?.stopRunning()
        onCode?(stringValue)
    }
}
#endif
