import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Phones (compact width, iPad 1/3 split and Slide Over included): a tab bar with Sessions, Activity, History,
/// Workspaces and Settings, the session opening full screen over Sessions. iPad (regular width): sidebar, list and
/// detail columns. The old sheet flags for Activity, History, Workspaces and Settings open the matching place.
public struct RootContainerView: View {
    @Environment(\.colorScheme) private var systemColorScheme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: AppStore
    /// The iPad columns the user left showing: automatic, all, double or detail.
    @AppStorage("omp.ipad.columns") private var columnsRaw: String = "automatic"

    public init(store: AppStore) {
        self.store = store
    }

    private var palette: OMPPalette {
        OMPPalette.resolve(preference: store.themePreference, colorScheme: systemColorScheme)
    }

    private var usesTabs: Bool {
        horizontalSizeClass != .regular
    }

    /// Room the toast leaves for the tab bar; the session detail hides the tab bar.
    private var toastBottomInset: CGFloat {
        guard usesTabs, !store.hosts.isEmpty else { return OMPSpace.lg }
        if store.section == .sessions && store.isDetailActiveOnCompact { return OMPSpace.lg }
        return 56
    }

    public var body: some View {
        Group {
            if store.hosts.isEmpty {
                onboardingLanding
            } else if usesTabs {
                tabContent
            } else {
                splitViewContent
            }
        }
        .environment(\.ompPalette, palette)
        .environment(\.ompDensity, store.density)
        .tint(palette.accent)
        .privacyShield(lock: store.biometricLock)
        .overlay(alignment: .top) {
            if let banner = store.notificationManager.activeBanner {
                attentionBannerOverlay(banner)
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.top, OMPSpace.sm)
                    .frame(maxWidth: 560)
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.move(edge: .top).combined(with: .opacity))
            }
        }
        .overlay(alignment: .bottom) {
            if let toast = store.toast {
                toastOverlay(toast)
                    .padding(.horizontal, OMPSpace.md)
                    .padding(.bottom, toastBottomInset)
                    .frame(maxWidth: 560)
                    .transition(reduceMotion ? AnyTransition.opacity : AnyTransition.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.85), value: store.notificationManager.activeBanner?.id)
        .animation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.88), value: store.toast?.id)
        .sheet(isPresented: $store.isQuickStartPresented) {
            QuickStartSheet(store: store)
                .environment(\.ompPalette, palette)
                .environment(\.ompDensity, store.density)
        }
        .sheet(isPresented: $store.isQuickSwitcherPresented) {
            QuickSwitcherView(store: store)
                .environment(\.ompPalette, palette)
                .environment(\.ompDensity, store.density)
        }
        .sheet(isPresented: $store.isHostSwitcherPresented) {
            HostSwitcherSheet(store: store)
                .environment(\.ompPalette, palette)
                .environment(\.ompDensity, store.density)
        }
        .sheet(isPresented: $store.isAddHostPresented) {
            HostSetupView(store: store)
                .environment(\.ompPalette, palette)
                .environment(\.ompDensity, store.density)
        }
        .sheet(isPresented: $store.isShortcutsPresented) {
            KeyboardShortcutsView()
                .environment(\.ompPalette, palette)
                .environment(\.ompDensity, store.density)
        }
        // Activity, History, Workspaces and Settings are places now (tabs, the iPad sidebar); anything that still raises
        // their sheet flag (the palette, notifications, the session menu) opens the place instead.
        .onChange(of: store.isActivityPresented) { _, on in
            guard on else { return }
            store.isActivityPresented = false
            store.open(.activity)
        }
        .onChange(of: store.isHistoryPresented) { _, on in
            guard on else { return }
            store.isHistoryPresented = false
            store.open(.history)
        }
        .onChange(of: store.isWorkspacesPresented) { _, on in
            guard on else { return }
            store.isWorkspacesPresented = false
            store.open(.workspaces)
        }
        .onChange(of: store.isSettingsPresented) { _, on in
            guard on else { return }
            store.isSettingsPresented = false
            store.open(.settings)
        }
        .onChange(of: store.section) { _, section in
            if section == .activity {
                Task { await store.refreshActivityOnly() }
            }
        }
        .onChange(of: store.toast?.id) { _, _ in
            announceToast()
        }
        .onAppear { store.usesTabNavigation = usesTabs }
        .onChange(of: usesTabs) { _, tabs in store.usesTabNavigation = tabs }
        // Phones reopen the last session as it was left; the iPad split view does it in its own select-first task.
        .task(id: "\(store.activeHost?.id.uuidString ?? "")|\(store.snapshot.sessions.isEmpty)") {
            guard usesTabs else { return }
            await store.restoreLastSessionIfNeeded()
        }
        .background { shortcutButtons }
    }

    // MARK: - Phone

    private var tabContent: some View {
        TabView(selection: $store.section) {
            sessionsStack
                .tabItem { Label(AppSection.sessions.title, systemImage: AppSection.sessions.systemImage) }
                .tag(AppSection.sessions)
                .badge(store.attentionCount)

            ActivityFeedView(store: store)
                .environment(\.ompPresentation, .embedded)
                .tabItem { Label(AppSection.activity.title, systemImage: AppSection.activity.systemImage) }
                .tag(AppSection.activity)
                .badge(activityErrorCount)

            NativeHistoryView(store: store)
                .environment(\.ompPresentation, .embedded)
                .tabItem { Label(AppSection.history.title, systemImage: AppSection.history.systemImage) }
                .tag(AppSection.history)

            WorkspacesView(store: store)
                .environment(\.ompPresentation, .embedded)
                .tabItem { Label(AppSection.workspaces.title, systemImage: AppSection.workspaces.systemImage) }
                .tag(AppSection.workspaces)

            SettingsAdminView(store: store)
                .environment(\.ompPresentation, .embedded)
                .tabItem { Label(AppSection.settings.title, systemImage: AppSection.settings.systemImage) }
                .tag(AppSection.settings)
        }
    }

    private var sessionsStack: some View {
        NavigationStack {
            DashboardView(store: store)
                .navigationDestination(isPresented: $store.isDetailActiveOnCompact) {
                    Group {
                        if let session = store.selectedSession {
                            // One detail per session: its composer text and expanded editor do not carry over to the next.
                            SessionDetailView(store: store, session: session)
                                .id(session.id)
                        } else if store.selectedSessionID != nil {
                            SessionOpeningView(store: store)
                        } else {
                            OMPEmptyStateView(
                                systemImage: "bubble.left.and.bubble.right",
                                title: String(localized: "Session Unavailable", bundle: .main),
                                message: String(localized: "This session was hidden or closed on the companion host.", bundle: .main)
                            )
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(palette.background)
                    .toolbar(.hidden, for: .tabBar)
                }
        }
        // A session opened from another tab is pushed now that this tab shows, not in the update that switched to it.
        .onAppear {
            Task { @MainActor in store.presentPendingSessionDetail() }
        }
    }

    private var activityErrorCount: Int {
        store.activityItems.reduce(0) { $0 + ($1.type == "error" ? 1 : 0) }
    }

    // MARK: - iPad

    private var columnVisibility: Binding<NavigationSplitViewVisibility> {
        Binding(
            get: {
                switch columnsRaw {
                case "all": return .all
                case "double": return .doubleColumn
                case "detail": return .detailOnly
                default: return .automatic
                }
            },
            set: { value in
                switch value {
                case .all: columnsRaw = "all"
                case .doubleColumn: columnsRaw = "double"
                case .detailOnly: columnsRaw = "detail"
                default: columnsRaw = "automatic"
                }
            }
        )
    }

    private var splitViewContent: some View {
        NavigationSplitView(columnVisibility: columnVisibility) {
            AppSidebarView(store: store)
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 320)
        } content: {
            sectionContent
                .navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 460)
        } detail: {
            if let session = store.selectedSession {
                SessionDetailView(store: store, session: session)
                    .id(session.id)
            } else if store.selectedSessionID != nil {
                SessionOpeningView(store: store)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(palette.background)
            } else {
                OMPEmptyStateView(
                    systemImage: "sparkles.rectangle.stack",
                    title: String(localized: "Select or Start a Session", bundle: .main),
                    message: String(localized: "Pick a session from the sidebar, press Cmd+K to jump anywhere, or start a new session.", bundle: .main),
                    actionTitle: store.canPerformMutatingActions ? String(localized: "New Session", bundle: .main) : nil
                ) {
                    store.presentQuickStart()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(palette.background)
            }
        }
        .navigationSplitViewStyle(.balanced)
        .task(id: store.visibleSessions.first?.id) {
            if await store.restoreLastSessionIfNeeded() { return }
            if store.selectedSessionID == nil, let first = store.visibleSessions.first {
                await store.selectSession(first.id, openDetail: false)
            }
        }
    }

    @ViewBuilder
    private var sectionContent: some View {
        switch store.section {
        case .sessions:
            DashboardView(store: store)
        case .activity:
            ActivityFeedView(store: store)
                .environment(\.ompPresentation, .embedded)
        case .history:
            NativeHistoryView(store: store)
                .environment(\.ompPresentation, .embedded)
        case .workspaces:
            WorkspacesView(store: store)
                .environment(\.ompPresentation, .embedded)
        case .settings:
            SettingsAdminView(store: store)
                .environment(\.ompPresentation, .embedded)
        }
    }

    // MARK: - Keyboard

    /// Titled so iPadOS lists them in the hold-⌘ overlay; invisible and hidden from VoiceOver.
    private var shortcutButtons: some View {
        VStack {
            ForEach(AppSection.allCases) { section in
                Button(section.title) { store.open(section) }
                    .keyboardShortcut(KeyEquivalent(section.shortcutKey), modifiers: .command)
            }
            Button(String(localized: "Keyboard shortcuts", bundle: .main)) { store.isShortcutsPresented = true }
                .keyboardShortcut("/", modifiers: .command)
            Button(String(localized: "Switch density", bundle: .main)) { store.toggleDensity() }
                .keyboardShortcut("d", modifiers: [.command, .shift])
        }
        .frame(width: 0, height: 0)
        .opacity(0)
        .accessibilityHidden(true)
    }

    // MARK: - Onboarding

    private var onboardingLanding: some View {
        NavigationStack {
            ZStack {
                palette.background.ignoresSafeArea()
                RadialGradient(
                    colors: [palette.accent.opacity(0.16), .clear],
                    center: .top,
                    startRadius: 0,
                    endRadius: 420
                )
                .ignoresSafeArea()
                .accessibilityHidden(true)

                ScrollView {
                    VStack(spacing: OMPSpace.xl) {
                        RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                            .fill(palette.brandGradient)
                            .frame(width: 56, height: 56)
                            .overlay(
                                Image(systemName: "terminal")
                                    .font(.system(size: 24, weight: .semibold))
                                    .foregroundStyle(.white)
                            )
                            .accessibilityHidden(true)

                        VStack(spacing: OMPSpace.sm) {
                            Text("OMP Control Room")
                                .font(.title2.weight(.semibold))
                                .foregroundStyle(palette.foreground)
                                .multilineTextAlignment(.center)
                            Text("Control your coding agents across Windows, macOS, and Linux directly over your Tailscale VPN.")
                                .font(OMPFont.body)
                                .foregroundStyle(palette.muted)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: 360)
                        }

                        Button {
                            store.isAddHostPresented = true
                        } label: {
                            Label("Connect Companion Host", systemImage: "plus")
                                .font(OMPFont.body.weight(.semibold))
                                .frame(maxWidth: 320)
                                .frame(minHeight: 44)
                                .foregroundStyle(palette.accentForeground)
                                .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                        }
                        .buttonStyle(.plain)

                        VStack(alignment: .leading, spacing: OMPSpace.sm) {
                            Label("Make sure Tailscale VPN is active on this device", systemImage: "checkmark.shield")
                            Label("Supports MagicDNS (.ts.net), 100.64/10, fd7a::/48 & HTTPS", systemImage: "lock")
                            Label("In OMP Control Room on desktop: Settings -> Pair iOS app", systemImage: "qrcode")
                        }
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(OMPSpace.md)
                        .frame(maxWidth: 400, alignment: .leading)
                        .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous).stroke(palette.border, lineWidth: 1))
                    }
                    .padding(.horizontal, OMPSpace.lg)
                    .padding(.vertical, OMPSpace.xxl)
                    .frame(maxWidth: .infinity)
                }
            }
        }
    }

    // MARK: - Overlays

    @ViewBuilder
    private func attentionBannerOverlay(_ banner: AttentionBannerItem) -> some View {
        Button {
            store.notificationManager.dismissBanner()
            Task {
                if store.activeHostID != banner.hostID {
                    await store.selectHost(banner.hostID)
                }
                await store.selectSession(banner.sessionID, tab: .chat, openDetail: true)
            }
        } label: {
            HStack(spacing: OMPSpace.md) {
                Image(systemName: banner.kind == "error" ? "exclamationmark.circle.fill" : "questionmark.circle.fill")
                    .foregroundStyle(banner.kind == "error" ? palette.red : palette.amber)
                    .font(OMPFont.title)
                    .accessibilityLabel(banner.kind == "error" ? "Error" : "Needs attention")

                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                    HStack(spacing: OMPSpace.xs) {
                        Text(banner.sessionTitle)
                            .font(OMPFont.meta.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                        Text(banner.hostName)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .layoutPriority(-1)
                    }
                    Text(banner.detail)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(2)
                }

                Spacer(minLength: 0)

                Button {
                    store.notificationManager.dismissBanner()
                } label: {
                    Image(systemName: "xmark")
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.muted)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss notification")
            }
            .padding(.leading, OMPSpace.md)
            .padding(.vertical, OMPSpace.xs)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                    .stroke(palette.borderStrong, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.22), radius: 12, y: 4)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func toastOverlay(_ toast: AppToast) -> some View {
        HStack(spacing: OMPSpace.sm) {
            Image(systemName: toast.isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .foregroundStyle(toast.isError ? palette.red : palette.green)
                .accessibilityHidden(true)
            Text(toast.message)
                .font(OMPFont.meta.weight(.medium))
                .foregroundStyle(palette.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let action = toast.action {
                Rectangle()
                    .fill(palette.borderStrong)
                    .frame(width: 1, height: 18)
                    .accessibilityHidden(true)
                Button {
                    store.performToastAction()
                } label: {
                    Text(action.title)
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.accent)
                        .padding(.horizontal, OMPSpace.sm)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.leading, OMPSpace.md)
        .padding(.trailing, toast.action == nil ? OMPSpace.md : OMPSpace.xs)
        .frame(minHeight: 44)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: OMPRadius.xl, style: .continuous)
                .stroke(toast.isError ? palette.red.opacity(0.35) : palette.borderStrong, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.2), radius: 10, y: 3)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(toast.isError ? Text("Error: \(toast.message)") : Text(toast.message))
        .accessibilityAction(named: Text("Dismiss")) { store.toast = nil }
        .onTapGesture {
            store.toast = nil
        }
    }

    private func announceToast() {
        #if canImport(UIKit)
        guard let toast = store.toast else { return }
        let text = toast.action.map { "\(toast.message). \($0.title)" } ?? toast.message
        UIAccessibility.post(notification: .announcement, argument: text)
        #endif
    }
}

/// The selected session before the list holds it (selected before the poll that carries it came back): says it is
/// opening, or why it could not be read with Retry, rather than an empty screen. A poll that finds the session gone
/// clears the selection, which shows "Session Unavailable" instead.
struct SessionOpeningView: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    @State private var isRetrying = false

    private var failure: String? {
        switch store.connectionStatus {
        case .offline(_, let message, _), .error(let message, _): return message
        default: return nil
        }
    }

    var body: some View {
        ScrollView {
            Group {
                if let failure, !isRetrying {
                    OMPEmptyStateView(
                        systemImage: "exclamationmark.triangle",
                        title: String(localized: "Session Not Loaded", bundle: .main),
                        message: failure,
                        actionTitle: String(localized: "Retry", bundle: .main)
                    ) {
                        Task {
                            isRetrying = true
                            await store.forceSync()
                            isRetrying = false
                        }
                    }
                } else {
                    VStack(spacing: OMPSpace.md) {
                        ProgressView()
                            .controlSize(.large)
                        Text("Opening session…")
                            .font(OMPFont.body)
                            .foregroundStyle(palette.muted)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, OMPSpace.xl)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, OMPSpace.xl)
        }
        .navigationBarTitleDisplayMode(.inline)
    }
}
