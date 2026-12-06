import SwiftUI

// MARK: - Provider Accounts & Rate Limits

public struct ProviderAccountsAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var accountsResponse: AccountsResponse?
    @State private var usageResponse: ProviderUsageResponse?
    @State private var isLoadingAccounts = false
    @State private var isLoadingUsage = false
    @State private var savingProvider: String?
    @State private var errorMessage: String?

    public init(store: AppStore) {
        self.store = store
    }

    private var activeUsageSession: SessionSummary? {
        store.selectedSession ?? store.visibleSessions.first(where: { $0.hidden != true })
    }

    public var body: some View {
        List {
            if let errorMessage {
                Section {
                    AdminErrorRow(message: errorMessage) {
                        Task { await reloadAll() }
                    }
                    .ompFormRow(palette, density: density, background: palette.redSoft)
                }
            }

            Section {
                if isLoadingAccounts && accountsResponse == nil {
                    SkeletonListPlaceholder(count: 3)
                        .listRowBackground(Color.clear)
                } else if let providers = accountsResponse?.providers, !providers.isEmpty {
                    ForEach(providers) { group in
                        providerRow(group)
                            .ompFormRow(palette, density: density)
                    }
                } else {
                    OMPEmptyStateView(
                        systemImage: "person.2.badge.key",
                        title: String(localized: "No multi-account providers", bundle: .main),
                        message: String(localized: "Authenticated providers with switchable OAuth accounts appear here.", bundle: .main)
                    )
                    .listRowBackground(Color.clear)
                }
            } header: {
                AdminSectionHeader("Provider OAuth accounts")
            } footer: {
                Text("OMP matches your chosen account label the next time a session prompts with that provider.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }

            Section {
                if isLoadingUsage && usageResponse == nil {
                    SkeletonListPlaceholder(count: 2)
                        .listRowBackground(Color.clear)
                } else if let usage = usageResponse, !usage.providers.isEmpty {
                    ForEach(usage.providers) { group in
                        usageRow(group)
                            .ompFormRow(palette, density: density)
                    }
                } else {
                    Text(activeUsageSession == nil
                         ? String(localized: "Start or open a session to inspect provider rate limits.", bundle: .main)
                         : String(localized: "No active quota windows reported.", bundle: .main))
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .ompFormRow(palette, density: density)
                }
            } header: {
                AdminSectionHeader("Rate limits and quotas")
            }
        }
        .ompAdminForm(palette)
        .navigationTitle("Accounts and quotas")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await reloadAll() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh accounts")
            }
        }
        .refreshable {
            await reloadAll()
        }
        .task {
            await reloadAll()
        }
    }

    private func providerRow(_ group: ProviderAccountGroup) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            HStack(spacing: OMPSpace.sm) {
                Text(group.name)
                    .font(OMPFont.rowTitle)
                    .foregroundStyle(palette.foreground)
                    .layoutPriority(1)
                Spacer(minLength: OMPSpace.sm)
                if savingProvider == group.id {
                    ProgressView().controlSize(.small)
                } else {
                    Text(group.selected ?? String(localized: "Auto / Active", bundle: .main))
                        .font(OMPFont.mono)
                        .foregroundStyle(palette.accent)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            .accessibilityElement(children: .combine)

            if group.accounts.isEmpty {
                Text("No saved OAuth accounts reported.")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            } else {
                ForEach(group.accounts, id: \.self) { account in
                    let isChosen = (group.selected ?? store.snapshot.accountChoices?[group.id]) == account
                    Button {
                        Task { await select(provider: group.id, account: account) }
                    } label: {
                        HStack(spacing: OMPSpace.sm) {
                            Text(account)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                                .truncationMode(.middle)
                            Spacer(minLength: OMPSpace.xs)
                            if isChosen {
                                Image(systemName: "checkmark")
                                    .font(OMPFont.meta.weight(.semibold))
                                    .foregroundStyle(palette.accent)
                                    .accessibilityHidden(true)
                            }
                        }
                        .padding(.horizontal, OMPSpace.sm)
                        .frame(minHeight: 44)
                        .background(
                            isChosen ? palette.accentSoft : Color.clear,
                            in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous)
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isChosen ? .isSelected : [])
                    .disabled(!store.canPerformMutatingActions || savingProvider != nil)
                }
            }
        }
    }

    private func usageRow(_ group: ProviderUsageGroup) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xs) {
            Text(group.provider)
                .font(OMPFont.rowTitle)
                .foregroundStyle(palette.foreground)
            if let unavailable = group.unavailable {
                Text(unavailable)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(group.accounts) { acc in
                VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
                    Text(acc.name)
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.accent)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    ForEach(acc.limits) { lim in
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: OMPSpace.sm) {
                                    Text(lim.label)
                                        .font(OMPFont.micro.weight(.medium))
                                        .foregroundStyle(palette.foreground)
                                    Spacer(minLength: OMPSpace.sm)
                                    Text(lim.summary)
                                        .font(OMPFont.micro.monospacedDigit())
                                        .foregroundStyle(palette.muted)
                                }
                                VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                                    Text(lim.label)
                                        .font(OMPFont.micro.weight(.medium))
                                        .foregroundStyle(palette.foreground)
                                    Text(lim.summary)
                                        .font(OMPFont.micro.monospacedDigit())
                                        .foregroundStyle(palette.muted)
                                }
                            }
                            if let frac = lim.fraction {
                                ProgressView(value: min(1.0, max(0.0, frac)))
                                    .tint(frac > 0.85 ? palette.red : (frac > 0.65 ? palette.amber : palette.green))
                            }
                            if let reset = lim.resetLabel, !reset.isEmpty {
                                Text("Resets \(reset)")
                                    .font(OMPFont.micro)
                                    .foregroundStyle(palette.muted)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    private func reloadAll() async {
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await loadAccounts() }
            group.addTask { await loadUsage() }
        }
    }

    private func loadAccounts() async {
        guard let client = store.activeClient else { return }
        isLoadingAccounts = true
        defer { isLoadingAccounts = false }
        do {
            accountsResponse = try await client.fetchAccounts()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadUsage() async {
        guard let client = store.activeClient, let sid = activeUsageSession?.id else { return }
        isLoadingUsage = true
        defer { isLoadingUsage = false }
        if let res = try? await client.fetchUsage(sessionId: sid) {
            usageResponse = res
        }
    }

    private func select(provider: String, account: String) async {
        guard let client = store.activeClient else { return }
        savingProvider = provider
        defer { savingProvider = nil }
        do {
            try await client.selectAccount(provider: provider, account: account)
            accountsResponse = try await client.fetchAccounts()
            store.showToast(String(localized: "Selected \(account) for \(provider)", bundle: .main))
            store.notificationManager.triggerHaptic(.selection)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}
