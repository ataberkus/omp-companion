import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct SettingsAdminView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.ompPresentation) private var presentation
    @Bindable var store: AppStore

    private enum AdminDestination: String, Hashable, CaseIterable {
        case spend
        case budget
        case accounts
        case settings
        case mcp
        case plugins
        case tools
        case storage
        case system
        case devices
    }

    /// A row that opens an admin page. Its title and subtitle are what Search matches.
    private struct AdminLink: Identifiable {
        let destination: AdminDestination
        let title: String
        let subtitle: String
        let icon: String
        let tint: Color
        var id: AdminDestination { destination }
    }

    @State private var navPath: [AdminDestination] = []
    @State private var showAddHost = false
    @State private var editingHost: HostProfile?
    @State private var searchText = ""
    @ScaledMetric(relativeTo: .subheadline) private var iconTile: CGFloat = 28

    public init(store: AppStore) {
        self.store = store
    }

    private let editorChoices: [(id: String, label: String)] = [
        ("auto", "Automatic"),
        ("vscode", "VS Code"),
        ("vscode-insiders", "VS Code Insiders"),
        ("cursor", "Cursor"),
        ("windsurf", "Windsurf"),
        ("reveal", "Show in Folder"),
    ]

    // MARK: - Search

    private var query: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// True while nothing is searched, or when any of the texts contains the search.
    private func matches(_ texts: [String]) -> Bool {
        guard !query.isEmpty else { return true }
        return texts.contains { $0.localizedCaseInsensitiveContains(query) }
    }

    private var appearanceTitle: String { String(localized: "Appearance", bundle: .main) }
    private var privacyTitle: String { String(localized: "Privacy and notifications", bundle: .main) }
    private var hostsTitle: String { String(localized: "Companion hosts", bundle: .main) }
    private var hostPreferencesTitle: String { String(localized: "Host preferences", bundle: .main) }
    private var configurationTitle: String { String(localized: "Usage and configuration", bundle: .main) }
    private var maintenanceTitle: String { String(localized: "Tools and maintenance", bundle: .main) }

    private var showsAppearance: Bool {
        matches([
            appearanceTitle,
            String(localized: "Theme", bundle: .main),
            String(localized: "Density", bundle: .main),
            String(localized: "Keyboard shortcuts", bundle: .main),
            String(localized: "Formula size", bundle: .main),
        ])
    }

    private var showsPrivacy: Bool {
        matches([
            privacyTitle,
            String(localized: "Lock and privacy blur", bundle: .main),
            String(localized: "Attention notifications", bundle: .main),
            String(localized: "Haptic feedback", bundle: .main),
        ])
    }

    private var showsHosts: Bool {
        matches([hostsTitle, String(localized: "Add companion host", bundle: .main)] + store.hosts.map(\.name))
    }

    private var showsHostPreferences: Bool {
        store.activeHost != nil && matches([
            hostPreferencesTitle,
            String(localized: "Open files in", bundle: .main),
            String(localized: "Prompt enhance mode", bundle: .main),
            String(localized: "Write new tests", bundle: .main),
            String(localized: "Allow smoke runs", bundle: .main),
            String(localized: "Advisor", bundle: .main),
        ])
    }

    private var configurationLinks: [AdminLink] {
        [
            AdminLink(
                destination: .budget,
                title: "Spending limits",
                subtitle: "Daily and monthly budgets",
                icon: "dollarsign.circle",
                tint: palette.green
            ),
            AdminLink(
                destination: .spend,
                title: String(localized: "Spend and usage", bundle: .main),
                subtitle: String(localized: "Daily and per-model cost charts", bundle: .main),
                icon: "chart.bar.xaxis",
                tint: palette.green
            ),
            AdminLink(
                destination: .accounts,
                title: String(localized: "Accounts and rate limits", bundle: .main),
                subtitle: String(localized: "OAuth accounts and live quota windows", bundle: .main),
                icon: "person.2.badge.key",
                tint: palette.accent
            ),
            AdminLink(
                destination: .settings,
                title: String(localized: "OMP settings", bundle: .main),
                subtitle: String(localized: "Searchable config with redacted secrets", bundle: .main),
                icon: "slider.horizontal.3",
                tint: palette.violet
            ),
            AdminLink(
                destination: .mcp,
                title: String(localized: "MCP servers", bundle: .main),
                subtitle: String(localized: "User and project servers, on or off", bundle: .main),
                icon: "cable.connector",
                tint: palette.cyan
            ),
            AdminLink(
                destination: .plugins,
                title: String(localized: "Plugins", bundle: .main),
                subtitle: String(localized: "Install, enable, disable and remove plugins", bundle: .main),
                icon: "puzzlepiece.extension",
                tint: palette.amber
            ),
        ].filter { matches([configurationTitle, $0.title, $0.subtitle]) }
    }

    private var maintenanceLinks: [AdminLink] {
        [
            AdminLink(
                destination: .devices,
                title: "Device access",
                subtitle: "Connection, paired devices and recent actions",
                icon: "iphone.and.arrow.forward",
                tint: palette.green
            ),
            AdminLink(
                destination: .tools,
                title: String(localized: "OMP CLI tools and jobs", bundle: .main),
                subtitle: String(localized: "Run OMP CLI actions and read their logs", bundle: .main),
                icon: "wrench.and.screwdriver",
                tint: palette.accent
            ),
            AdminLink(
                destination: .storage,
                title: String(localized: "Disk space and worktrees", bundle: .main),
                subtitle: String(localized: "Scan worktrees, clean ignored files, prune orphans", bundle: .main),
                icon: "internaldrive",
                tint: palette.amber
            ),
            AdminLink(
                destination: .system,
                title: String(localized: "OMP updates and host power", bundle: .main),
                subtitle: store.snapshot.autoShutdown?.on == true
                    ? String(localized: "Auto-shutdown armed, restart and update controls", bundle: .main)
                    : String(localized: "Update OMP, auto-shutdown, restart and power off", bundle: .main),
                icon: "power",
                tint: palette.red
            ),
        ].filter { matches([maintenanceTitle, $0.title, $0.subtitle]) }
    }

    private var hasResults: Bool {
        showsAppearance || showsPrivacy || showsHosts || showsHostPreferences
            || !configurationLinks.isEmpty || !maintenanceLinks.isEmpty
    }

    // MARK: - Body

    public var body: some View {
        NavigationStack(path: $navPath) {
            List {
                if showsAppearance { appearanceSection }
                if showsPrivacy { privacySection }
                if showsHosts { hostsSection }
                if showsHostPreferences { hostPreferencesSection }
                if !configurationLinks.isEmpty {
                    linksSection(title: configurationTitle, links: configurationLinks)
                }
                if !maintenanceLinks.isEmpty {
                    linksSection(title: maintenanceTitle, links: maintenanceLinks)
                }
                if !hasResults {
                    Section {
                        OMPEmptyStateView(
                            systemImage: "magnifyingglass",
                            title: String(localized: "No settings match", bundle: .main),
                            message: String(localized: "Try another word, or clear the search to see every setting.", bundle: .main)
                        )
                        .listRowBackground(Color.clear)
                    }
                }
            }
            .ompAdminForm(palette)
            .searchable(text: $searchText, prompt: Text("Search settings"))
            .navigationTitle(AppSection.settings.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if presentation == .sheet {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { dismiss() }
                    }
                }
            }
            .navigationDestination(for: AdminDestination.self) { dest in
                switch dest {
                case .budget:
                    BudgetView(store: store)
                case .spend:
                    SpendChartsView(store: store)
                case .accounts:
                    ProviderAccountsAdminView(store: store)
                case .settings:
                    OmpSettingsAdminView(store: store)
                case .mcp:
                    McpServersAdminView(store: store)
                case .plugins:
                    PluginsAdminView(store: store)
                case .devices:
                    DevicesView(store: store)
                case .tools:
                    CliToolsAdminView(store: store)
                case .storage:
                    StorageAdminView(store: store)
                case .system:
                    SystemPowerAdminView(store: store)
                }
            }
            .onAppear {
                openRequestedSection()
            }
            .onChange(of: store.settingsInitialSection) { _, _ in
                openRequestedSection()
            }
            .sheet(isPresented: $showAddHost) {
                HostSetupView(store: store)
            }
            .sheet(item: $editingHost) { host in
                HostSetupView(store: store, editingHost: host)
            }
        }
    }

    /// Opens the page another screen asked for, whether Settings was just shown or was already on screen.
    private func openRequestedSection() {
        guard let raw = store.settingsInitialSection,
              let dest = AdminDestination(rawValue: raw) else { return }
        searchText = ""
        navPath = [dest]
        store.settingsInitialSection = nil
    }

    // MARK: - Sections

    private var appearanceSection: some View {
        Section {
            Picker(selection: $store.themePreference) {
                ForEach(ThemePreference.allCases) { theme in
                    Text(theme.label).tag(theme)
                }
            } label: {
                Label("Theme", systemImage: "circle.lefthalf.filled")
                    .foregroundStyle(palette.foreground)
            }
            .ompFormRow(palette, density: density)

            Picker(selection: $store.density) {
                ForEach(OMPDensity.allCases) { option in
                    Text(option.label).tag(option)
                }
            } label: {
                Label("Density", systemImage: store.density.systemImage)
                    .foregroundStyle(palette.foreground)
            }
            .ompFormRow(palette, density: density)

            FormulaSizeControlsView()
                .ompFormRow(palette, density: density)

            Button {
                store.isShortcutsPresented = true
            } label: {
                HStack(spacing: OMPSpace.sm) {
                    Label("Keyboard shortcuts", systemImage: "keyboard")
                        .foregroundStyle(palette.foreground)
                    Spacer(minLength: OMPSpace.sm)
                    Image(systemName: "chevron.right")
                        .font(OMPFont.micro.weight(.semibold))
                        .foregroundStyle(palette.muted)
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .accessibilityHint("Shows every hardware keyboard shortcut")
            .ompFormRow(palette, density: density)
        } header: {
            AdminSectionHeader(verbatim: appearanceTitle)
        }
    }

    private var privacySection: some View {
        Section {
            Toggle(isOn: Binding(
                get: { store.biometricLock.isEnabled },
                set: { next in
                    store.biometricLock.isEnabled = next
                    store.notificationManager.triggerHaptic(.selection)
                }
            )) {
                Label(
                    "\(store.biometricLock.biometryDisplayName) lock and privacy blur",
                    systemImage: store.biometricLock.biometrySystemImage
                )
                .foregroundStyle(palette.foreground)
            }
            .tint(palette.accent)
            .disabled(!store.biometricLock.canUseDeviceAuthentication)
            .ompFormRow(palette, density: density)

            if store.biometricLock.isEnabled {
                Button {
                    store.biometricLock.lockNow()
                    if presentation == .sheet { dismiss() }
                } label: {
                    Label("Lock app now", systemImage: "lock.fill")
                        .foregroundStyle(palette.foreground)
                }
                .ompFormRow(palette, density: density)
            }

            Toggle(isOn: Binding(
                get: { store.notificationManager.notificationsEnabled },
                set: { store.notificationManager.notificationsEnabled = $0 }
            )) {
                Label("Attention notifications", systemImage: "bell")
                    .foregroundStyle(palette.foreground)
            }
            .tint(palette.accent)
            .ompFormRow(palette, density: density)

            if store.notificationManager.authorizationStatus == .notDetermined {
                Button {
                    Task { _ = await store.notificationManager.requestAuthorization() }
                } label: {
                    Label("Allow notifications", systemImage: "bell.badge")
                        .foregroundStyle(palette.accent)
                }
                .ompFormRow(palette, density: density)
            } else if store.notificationManager.authorizationStatus == .denied {
                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                    Text("Notifications are turned off for this app in iOS Settings.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.amber)
                        .fixedSize(horizontal: false, vertical: true)
                    #if canImport(UIKit)
                    Button("Open iOS Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .buttonStyle(.borderless)
                    .frame(minHeight: 44)
                    #endif
                }
                .ompFormRow(palette, density: density)
            }

            Toggle(isOn: Binding(
                get: { store.notificationManager.hapticsEnabled },
                set: { store.notificationManager.hapticsEnabled = $0 }
            )) {
                Label("Haptic feedback", systemImage: "hand.tap")
                    .foregroundStyle(palette.foreground)
            }
            .tint(palette.accent)
            .ompFormRow(palette, density: density)
        } header: {
            AdminSectionHeader(verbatim: privacyTitle)
        }
    }

    private var hostsSection: some View {
        Section {
            if store.hosts.isEmpty {
                Text("No hosts yet. Add the computer that runs OMP to start.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .ompFormRow(palette, density: density)
            }

            ForEach(store.hosts) { host in
                hostRow(host)
            }

            Button {
                showAddHost = true
            } label: {
                Label("Add companion host", systemImage: "plus.circle.fill")
                    .foregroundStyle(palette.accent)
            }
            .ompFormRow(palette, density: density)

            if let ts = store.lastTailscaleInfo, let magic = ts.tailscale?.name, !magic.isEmpty {
                HStack(spacing: OMPSpace.sm) {
                    Text("Active host MagicDNS")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .layoutPriority(1)
                    Spacer(minLength: OMPSpace.sm)
                    Text(magic)
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .accessibilityElement(children: .combine)
                .ompFullValue(magic, title: String(localized: "Active host MagicDNS", bundle: .main))
                .ompFormRow(palette, density: density)
            }
        } header: {
            AdminSectionHeader(verbatim: hostsTitle, count: store.hosts.isEmpty ? nil : store.hosts.count)
        } footer: {
            Text("Credentials stay in the iOS Keychain and are hidden from app-switcher previews while the lock is on.")
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
        }
    }

    private func hostRow(_ host: HostProfile) -> some View {
        let isActive = host.id == store.activeHostID
        return HStack(spacing: OMPSpace.md) {
            hostDot(for: host)
            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                HStack(spacing: OMPSpace.sm) {
                    Text(host.name)
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                    OMPTag(host.endpointKind.badge, tint: host.endpointKind.isTailscale ? palette.green : palette.amber)
                }
                Text(host.baseURL)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: OMPSpace.sm)
            if isActive {
                OMPTag(String(localized: "Active", bundle: .main), tint: palette.green)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAddTraits(isActive ? .isSelected : [])
        .accessibilityHint(isActive ? Text("Edits this host") : Text("Switches to this host"))
        .onTapGesture {
            if !isActive {
                Task { await store.selectHost(host.id) }
            } else {
                editingHost = host
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button("Edit") {
                editingHost = host
            }
            .tint(palette.accent)

            Button("Delete", role: .destructive) {
                Task { await store.deleteHost(host.id) }
            }
        }
        .ompFullValue(host.baseURL, title: host.name)
        .ompFormRow(palette, density: density)
    }

    private var hostPreferencesSection: some View {
        Section {
            Picker("Open files in", selection: Binding(
                get: { store.snapshot.editor ?? "auto" },
                set: { next in Task { await store.setHostEditor(next) } }
            )) {
                ForEach(editorChoices, id: \.id) { choice in
                    Text(choice.label).tag(choice.id)
                }
            }
            .foregroundStyle(palette.foreground)
            .disabled(!store.canPerformMutatingActions)
            .ompFormRow(palette, density: density)

            Picker("Prompt enhance mode", selection: Binding(
                get: { EnhanceMode(rawValue: store.snapshot.enhanceMode ?? "full")?.rawValue ?? EnhanceMode.full.rawValue },
                set: { next in Task { await store.setHostEnhanceMode(next) } }
            )) {
                ForEach(EnhanceMode.allCases) { mode in
                    Text(mode.title).tag(mode.rawValue)
                }
            }
            .foregroundStyle(palette.foreground)
            .disabled(!store.canPerformMutatingActions)
            .ompFormRow(palette, density: density)

            Toggle(isOn: Binding(
                get: { store.snapshot.enhanceTests ?? false },
                set: { next in Task { await store.setHostEnhanceChecks(tests: next) } }
            )) {
                AdminRowText(
                    title: "Write new tests",
                    detail: "Enhanced prompts ask the agent to add tests for new behaviour. Off: existing checks only."
                )
            }
            .tint(palette.accent)
            .disabled(!store.canPerformMutatingActions)
            .ompFormRow(palette, density: density)

            Toggle(isOn: Binding(
                get: { store.snapshot.enhanceSmoke ?? false },
                set: { next in Task { await store.setHostEnhanceChecks(smoke: next) } }
            )) {
                AdminRowText(
                    title: "Allow smoke runs",
                    detail: "The agent may start the app, a dev server or a browser once. Can freeze the computer."
                )
            }
            .tint(palette.accent)
            .disabled(!store.canPerformMutatingActions)
            .ompFormRow(palette, density: density)

            Toggle(isOn: Binding(
                get: { store.snapshot.enhanceVideoReview ?? false },
                set: { next in Task { await store.setHostEnhanceChecks(videoReview: next) } }
            )) {
                AdminRowText(
                    title: "Preview before render",
                    detail: "Video mode only: the agent previews the riskiest shot before the final render. Takes extra time."
                )
            }
            .tint(palette.accent)
            .disabled(!store.canPerformMutatingActions)
            .ompFormRow(palette, density: density)

            if let adv = store.advisorConfig {
                let model = adv.model.isEmpty ? String(localized: "Not set", bundle: .main) : adv.model
                HStack(spacing: OMPSpace.sm) {
                    VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                        Text("Advisor")
                            .font(OMPFont.body)
                            .foregroundStyle(palette.foreground)
                        Text(adv.source)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .layoutPriority(1)
                    Spacer(minLength: OMPSpace.sm)
                    Text(model)
                        .font(OMPFont.mono)
                        .foregroundStyle(adv.enabled ? palette.violet : palette.muted)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .accessibilityElement(children: .combine)
                .ompFullValue(model, title: String(localized: "Advisor", bundle: .main))
                .ompFormRow(palette, density: density)
            }
        } header: {
            AdminSectionHeader(verbatim: hostPreferencesTitle)
        }
    }

    private func linksSection(title: String, links: [AdminLink]) -> some View {
        Section {
            ForEach(links) { link in
                adminNavRow(link)
            }
        } header: {
            AdminSectionHeader(verbatim: title)
        } footer: {
            if store.activeHost == nil {
                Text("Connect to a host to open these pages.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }
        }
    }

    private func adminNavRow(_ link: AdminLink) -> some View {
        NavigationLink(value: link.destination) {
            HStack(spacing: OMPSpace.md) {
                Image(systemName: link.icon)
                    .font(OMPFont.body.weight(.semibold))
                    .foregroundStyle(link.tint)
                    .frame(width: iconTile, height: iconTile)
                    .background(link.tint.opacity(0.13), in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(link.title)
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(link.subtitle)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .lineLimit(density == .compact ? 1 : 2)
                }
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        }
        .disabled(store.activeHost == nil)
        .ompFormRow(palette, density: density)
    }

    @ViewBuilder
    private func hostDot(for host: HostProfile) -> some View {
        switch store.reachabilityByHost[host.id] {
        case .reachable:
            Circle().fill(palette.green).frame(width: 8, height: 8)
                .accessibilityLabel("Reachable")
        case .checking:
            ProgressView().controlSize(.mini)
                .accessibilityLabel("Checking")
        case .unreachable:
            Circle().fill(palette.red).frame(width: 8, height: 8)
                .accessibilityLabel("Unreachable")
        default:
            Circle().fill(palette.muted.opacity(0.45)).frame(width: 8, height: 8)
                .accessibilityHidden(true)
        }
    }
}

// MARK: - Shared admin form pieces

/// A settings-form section header: sentence case (never all caps), with an optional count.
struct AdminSectionHeader: View {
    @Environment(\.ompPalette) private var palette
    private let title: Text
    private let count: Int?

    init(_ title: LocalizedStringKey, count: Int? = nil) {
        self.title = Text(title)
        self.count = count
    }

    init(verbatim title: String, count: Int? = nil) {
        self.title = Text(verbatim: title)
        self.count = count
    }

    var body: some View {
        HStack(spacing: OMPSpace.sm) {
            title
                .font(OMPFont.sectionLabel)
                .foregroundStyle(palette.muted)
                .textCase(nil)
            if let count {
                Text(verbatim: "\(count)")
                    .font(OMPFont.count)
                    .foregroundStyle(palette.muted.opacity(0.8))
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A form row's title with a wrapping explanation under it.
struct AdminRowText: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    let title: LocalizedStringKey
    var detail: LocalizedStringKey?

    var body: some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing) {
            Text(title)
                .font(OMPFont.body)
                .foregroundStyle(palette.foreground)
            if let detail {
                Text(detail)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A calm, explicit error line with an optional Retry.
struct AdminErrorRow: View {
    @Environment(\.ompPalette) private var palette
    let message: String
    var retry: (() -> Void)?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(OMPFont.meta)
                .foregroundStyle(palette.red)
                .accessibilityHidden(true)
            Text(message)
                .font(OMPFont.meta)
                .foregroundStyle(palette.foreground)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let retry {
                Button("Retry", action: retry)
                    .font(OMPFont.meta.weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .buttonStyle(.borderless)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
        }
    }
}

/// A single loading line for a form section whose content has not arrived yet.
struct AdminLoadingRow: View {
    @Environment(\.ompPalette) private var palette
    let title: LocalizedStringKey

    var body: some View {
        HStack(spacing: OMPSpace.sm) {
            ProgressView()
                .controlSize(.small)
            Text(title)
                .font(OMPFont.meta)
                .foregroundStyle(palette.muted)
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// The settings-form screen: inset grouped, the app background behind it, compact section spacing, 44 pt rows.
    func ompAdminForm(_ palette: OMPPalette) -> some View {
        self
            .listStyle(.insetGrouped)
            .listSectionSpacing(.compact)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .environment(\.defaultMinListRowHeight, 44)
    }

    /// A settings-form row: the calm card background, hairline separators and the density's vertical padding.
    func ompFormRow(_ palette: OMPPalette, density: OMPDensity, background: Color? = nil) -> some View {
        self
            .padding(.vertical, density.formRowVerticalPadding)
            .listRowBackground(background ?? palette.card)
            .listRowSeparatorTint(palette.border)
    }
}
