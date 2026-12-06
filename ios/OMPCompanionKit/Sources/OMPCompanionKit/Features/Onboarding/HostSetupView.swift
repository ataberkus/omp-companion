import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct HostSetupView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .title) private var markSize: CGFloat = 52
    @Bindable var store: AppStore
    @FocusState private var focusedField: Field?

    private enum Field: Hashable {
        case name, url, secret
    }

    public let editingHost: HostProfile?

    @State private var name: String = ""
    @State private var urlInput: String = ""
    @State private var authKind: HostAuthKind = .connectionToken
    @State private var secret: String = ""
    @State private var showSecret = false
    @State private var isTesting = false
    @State private var isSaving = false
    @State private var testStatus: TestResultBanner?
    @State private var showScanner = false
    /// The action waiting on the user's consent to send the credential unencrypted, and the URL they already accepted.
    @State private var pendingInsecureAction: InsecureAction?
    @State private var acceptedInsecureURL: String?

    private enum InsecureAction: Identifiable {
        case test, save
        var id: Self { self }
    }

    private enum TestResultBanner {
        case success(latencyMs: Int, hostName: String?, urls: [String])
        case failure(CompanionAPIError)
    }

    public init(store: AppStore, editingHost: HostProfile? = nil) {
        self.store = store
        self.editingHost = editingHost
    }

    private var normalizedPreview: String {
        HostProfile.normalizeBaseURL(urlInput)
    }

    private var endpointKind: TailscaleEndpointKind {
        HostProfile.classifyURL(urlInput)
    }

    private var canSubmit: Bool {
        !normalizedPreview.isEmpty && !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The web Connect screen's mark: the brand gradient tile with the shield glyph.
    private var brandHeader: some View {
        VStack(spacing: OMPSpace.sm) {
            RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                .fill(palette.brandGradient)
                .frame(width: markSize, height: markSize)
                .overlay(
                    Image(systemName: "network.badge.shield.half.filled")
                        .font(.system(size: markSize * 0.46, weight: .semibold))
                        .foregroundStyle(palette.accentForeground)
                )
                .accessibilityHidden(true)
            Text("OMP Control Room")
                .font(.title3.weight(.semibold))
                .foregroundStyle(palette.foreground)
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text("Pair with the companion on your computer: scan its QR code or enter its address.")
                .font(OMPFont.body)
                .foregroundStyle(palette.muted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 360)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, OMPSpace.sm)
    }

    private func actionRow(_ title: LocalizedStringKey, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OMPSpace.md) {
                Image(systemName: systemImage)
                    .font(OMPFont.body.weight(.medium))
                    .foregroundStyle(palette.accent)
                    .frame(width: 22)
                    .accessibilityHidden(true)
                Text(title)
                    .font(OMPFont.body)
                    .foregroundStyle(palette.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    public var body: some View {
        NavigationStack {
            Form {
                if editingHost == nil {
                    Section {
                        brandHeader
                    }
                    .listRowBackground(Color.clear)
                }

                Section {
                    actionRow("Scan Pair QR Code", systemImage: "qrcode.viewfinder") {
                        showScanner = true
                    }
                    actionRow("Paste Connection URL or Pairing Link", systemImage: "doc.on.clipboard") {
                        pastePairingPayload()
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Quick pairing", bundle: .main))
                } footer: {
                    Text("Accepts `omp://connect` links, QR payloads, or companion URLs with `#token=…`.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .listRowBackground(palette.card)

                Section {
                    TextField("Host Label (e.g., Windows PC, MacBook Pro)", text: $name)
                        .font(OMPFont.body)
                        .textContentType(.name)
                        .submitLabel(.next)
                        .focused($focusedField, equals: .name)
                        .onSubmit { focusedField = .url }
                        .frame(minHeight: 44)

                    TextField("MagicDNS, Tailnet IP, or https:// URL", text: $urlInput)
                        .font(OMPFont.mono)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .focused($focusedField, equals: .url)
                        .onSubmit { focusedField = .secret }
                        .frame(minHeight: 44)

                    if !normalizedPreview.isEmpty {
                        HStack(spacing: OMPSpace.sm) {
                            Text(normalizedPreview)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.muted)
                                .lineLimit(1)
                                .truncationMode(.middle)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .ompFullValue(normalizedPreview, title: String(localized: "Address", bundle: .main))
                            OMPTag(endpointKind.badge, tint: endpointKind.isTailscale ? palette.green : palette.amber)
                                .fixedSize()
                        }
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Tailscale host", bundle: .main))
                } footer: {
                    Text("Ensure the Tailscale app is active on this device. Supports `.ts.net` MagicDNS, `100.64.0.0/10` IPv4, `[fd7a:115c:a1e0::...]` IPv6, and `tailscale serve` HTTPS URLs.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .listRowBackground(palette.card)

                Section {
                    Picker("Authentication", selection: $authKind) {
                        ForEach(HostAuthKind.allCases, id: \.self) { kind in
                            Text(kind.label).tag(kind)
                        }
                    }
                    .font(OMPFont.body)
                    .frame(minHeight: 44)

                    HStack(spacing: OMPSpace.xs) {
                        Group {
                            if showSecret {
                                TextField(authKind == .remotePassword ? "Remote Password" : "Bearer Token", text: $secret)
                            } else {
                                SecureField(authKind == .remotePassword ? "Remote Password" : "Bearer Token", text: $secret)
                            }
                        }
                        .font(OMPFont.body)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .focused($focusedField, equals: .secret)
                        .onSubmit {
                            if canSubmit && !isTesting { guardCleartext(.test) }
                        }

                        OMPIconButton(
                            showSecret ? "eye.slash" : "eye",
                            label: showSecret ? String(localized: "Hide secret", bundle: .main) : String(localized: "Reveal secret", bundle: .main),
                            tint: palette.muted
                        ) {
                            showSecret.toggle()
                        }
                    }
                } header: {
                    OMPSectionHeader(String(localized: "Credentials (stored in the iOS Keychain)", bundle: .main))
                }
                .listRowBackground(palette.card)

                Section {
                    Button {
                        focusedField = nil
                        guardCleartext(.test)
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            if isTesting {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "bolt.horizontal.circle")
                                    .accessibilityHidden(true)
                            }
                            Text(isTesting ? "Testing Tailscale Reachability…" : "Test Connection")
                                .font(OMPFont.body.weight(.medium))
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(canSubmit ? palette.accent : palette.muted)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSubmit || isTesting)

                    if let testStatus {
                        switch testStatus {
                        case .success(let latencyMs, let hostName, let urls):
                            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                Label("Connected in \(latencyMs) ms", systemImage: "checkmark.circle.fill")
                                    .foregroundStyle(palette.green)
                                    .font(OMPFont.body.weight(.semibold))
                                if let hostName, !hostName.isEmpty {
                                    Text("MagicDNS: \(hostName)")
                                        .font(OMPFont.mono)
                                        .foregroundStyle(palette.muted)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                        .ompFullValue(hostName, title: "MagicDNS")
                                }
                                if !urls.isEmpty {
                                    Menu("Switch to Discovered URL") {
                                        ForEach(urls, id: \.self) { u in
                                            Button(u) { urlInput = u }
                                        }
                                    }
                                    .font(OMPFont.meta.weight(.medium))
                                    .tint(palette.accent)
                                    .frame(minHeight: 44)
                                }
                            }
                            .padding(.vertical, density.formRowVerticalPadding)
                            .transition(.opacity)

                        case .failure(let apiError):
                            DiagnosticErrorBanner(
                                title: apiError.kind.title,
                                message: apiError.localizedDescription,
                                kind: apiError.kind
                            )
                            .listRowInsets(EdgeInsets(top: OMPSpace.sm, leading: OMPSpace.sm, bottom: OMPSpace.sm, trailing: OMPSpace.sm))
                            .transition(.opacity)
                        }
                    }
                }
                .listRowBackground(palette.card)
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(palette.background)
            .animation(OMPMotion.standard(reduceMotion), value: isTesting)
            .navigationTitle(editingHost == nil ? "Connect Companion Host" : "Edit Host")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        store.pendingPairingPayload = nil
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") {
                        guardCleartext(.save)
                    }
                    .disabled(normalizedPreview.isEmpty || secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSaving)
                }
            }
            .sheet(isPresented: $showScanner) {
                QRScannerView { scanned in
                    applyPairingText(scanned)
                }
            }
            .alert(
                "Send credential unencrypted?",
                isPresented: Binding(get: { pendingInsecureAction != nil }, set: { if !$0 { pendingInsecureAction = nil } }),
                presenting: pendingInsecureAction
            ) { action in
                Button("Send over plain HTTP", role: .destructive) {
                    acceptedInsecureURL = normalizedPreview
                    perform(action)
                }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text(authKind == .remotePassword
                    ? "\(normalizedPreview) is not a Tailscale address, so the password would cross this network as plain HTTP that anyone on it can read. Use the PC's MagicDNS name, its 100.x Tailscale address or a tailscale serve https:// URL instead."
                    : "\(normalizedPreview) is not a Tailscale address, so the token would cross this network as plain HTTP that anyone on it can read. Use the PC's MagicDNS name, its 100.x Tailscale address or a tailscale serve https:// URL instead.")
            }
            .onAppear {
                if let host = editingHost {
                    name = host.name
                    urlInput = host.baseURL
                    authKind = host.authKind
                    secret = store.secret(for: host.id) ?? ""
                } else if let pending = store.pendingPairingPayload {
                    applyParsedPayload(pending)
                    store.pendingPairingPayload = nil
                }
            }
        }
    }

    private func pastePairingPayload() {
        #if canImport(UIKit)
        guard let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            store.showToast(String(localized: "Clipboard is empty.", bundle: .main), isError: true)
            return
        }
        applyPairingText(text)
        #endif
    }

    private func applyPairingText(_ raw: String) {
        guard let parsed = PairingPayload.parse(raw) else {
            store.showToast(String(localized: "Could not parse a companion URL from that code.", bundle: .main), isError: true)
            return
        }
        applyParsedPayload(parsed)
    }

    private func applyParsedPayload(_ parsed: PairingPayload) {
        urlInput = parsed.baseURL
        if let parsedName = parsed.name, !parsedName.isEmpty {
            name = parsedName
        }
        authKind = parsed.authKind
        if let tok = parsed.token, !tok.isEmpty {
            secret = tok
        }
        guardCleartext(.test)
    }

    /// Runs `action` at once unless it would send the credential as plain HTTP off the tailnet to a URL the user has not
    /// accepted yet; then asks first.
    private func guardCleartext(_ action: InsecureAction) {
        if HostProfile.sendsCredentialInClear(urlInput), acceptedInsecureURL != normalizedPreview {
            pendingInsecureAction = action
        } else {
            perform(action)
        }
    }

    private func perform(_ action: InsecureAction) {
        switch action {
        case .test: Task { await runConnectionTest() }
        case .save: Task { await save() }
        }
    }

    private func runConnectionTest() async {
        isTesting = true
        defer { isTesting = false }
        let result = await store.testHostConnection(baseURL: urlInput, secret: secret)
        switch result {
        case .success(let info):
            testStatus = .success(latencyMs: info.latencyMs, hostName: info.tailscale.tailscale?.name, urls: info.tailscale.tailnetUrls)
            if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               let tsName = info.tailscale.tailscale?.name, !tsName.isEmpty {
                name = tsName.split(separator: ".").first.map(String.init) ?? tsName
            }
            store.notificationManager.triggerHaptic(.success)
        case .failure(let err):
            testStatus = .failure(err)
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        do {
            try await store.saveHost(
                existingID: editingHost?.id,
                name: name,
                baseURL: urlInput,
                authKind: authKind,
                secret: secret,
                selectAsActive: true
            )
            store.notificationManager.triggerHaptic(.success)
            dismiss()
        } catch let err as CompanionAPIError {
            testStatus = .failure(err)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}
