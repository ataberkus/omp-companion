import SwiftUI

// MARK: - Plugins Manager

public struct PluginsAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var response: PluginsResponse?
    @State private var installSpec: String = ""
    @State private var installScope: String = "user"
    @State private var searchText: String = ""
    @State private var isLoading = false
    @State private var busyPluginId: String?
    @State private var confirmUninstallPlugin: PluginItem?
    @State private var errorMessage: String?

    public init(store: AppStore) {
        self.store = store
    }

    private var installedIds: Set<String> {
        Set((response?.plugins ?? []).map { $0.id.lowercased() })
    }

    private var filteredInstalled: [PluginItem] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (response?.plugins ?? []).filter {
            q.isEmpty || $0.id.lowercased().contains(q) || ($0.description?.lowercased().contains(q) ?? false)
        }
    }

    private var filteredAvailable: [AvailablePlugin] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (response?.available ?? []).filter { avail in
            !installedIds.contains(avail.id.lowercased())
                && (q.isEmpty || avail.id.lowercased().contains(q) || avail.description.lowercased().contains(q))
        }
    }

    public var body: some View {
        let trimmedSpec = installSpec.trimmingCharacters(in: .whitespacesAndNewlines)
        List {
            if let errorMessage {
                Section {
                    AdminErrorRow(message: errorMessage) {
                        Task { await loadPlugins() }
                    }
                    .ompFormRow(palette, density: density, background: palette.redSoft)
                }
            }

            Section {
                TextField("name@marketplace or owner/repo", text: $installSpec)
                    .font(OMPFont.mono)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .ompFormRow(palette, density: density)

                Picker("Scope", selection: $installScope) {
                    Text("User").tag("user")
                    Text("Project").tag("project")
                }
                .pickerStyle(.segmented)
                .frame(minHeight: 44)
                .ompFormRow(palette, density: density)

                Button {
                    if !trimmedSpec.isEmpty {
                        Task {
                            await runPluginAction("install", id: trimmedSpec, scope: installScope)
                            installSpec = ""
                        }
                    }
                } label: {
                    if busyPluginId == trimmedSpec && !installSpec.isEmpty {
                        HStack(spacing: OMPSpace.sm) {
                            ProgressView().controlSize(.small)
                            Text("Installing…")
                                .foregroundStyle(palette.muted)
                        }
                    } else {
                        Label("Install plugin", systemImage: "square.and.arrow.down")
                            .font(OMPFont.rowTitle)
                    }
                }
                .disabled(!store.canPerformMutatingActions || trimmedSpec.isEmpty || busyPluginId != nil)
                .ompFormRow(palette, density: density)
            } header: {
                AdminSectionHeader("Install a plugin")
            }

            if isLoading && response == nil {
                Section {
                    SkeletonListPlaceholder(count: 4).listRowBackground(Color.clear)
                }
            } else {
                Section {
                    if filteredInstalled.isEmpty {
                        Text(searchText.isEmpty
                             ? String(localized: "No plugins installed yet.", bundle: .main)
                             : String(localized: "No installed plugins match.", bundle: .main))
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .ompFormRow(palette, density: density)
                    } else {
                        ForEach(filteredInstalled) { plugin in
                            installedRow(plugin)
                                .ompFormRow(palette, density: density)
                        }
                    }
                } header: {
                    AdminSectionHeader("Installed", count: filteredInstalled.count)
                }

                if !filteredAvailable.isEmpty {
                    Section {
                        ForEach(filteredAvailable) { avail in
                            availableRow(avail)
                                .ompFormRow(palette, density: density)
                        }
                    } header: {
                        AdminSectionHeader("Discoverable", count: filteredAvailable.count)
                    }
                }
            }
        }
        .ompAdminForm(palette)
        .searchable(text: $searchText, prompt: Text("Search plugins"))
        .navigationTitle("Plugins")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await loadPlugins() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh plugins")
            }
        }
        .refreshable {
            await loadPlugins()
        }
        .task {
            await loadPlugins()
        }
        .confirmationDialog(
            "Uninstall plugin",
            isPresented: Binding(
                get: { confirmUninstallPlugin != nil },
                set: { if !$0 { confirmUninstallPlugin = nil } }
            ),
            presenting: confirmUninstallPlugin
        ) { plugin in
            Button("Uninstall \(plugin.id)", role: .destructive) {
                Task { await runPluginAction("uninstall", id: plugin.id, scope: nil) }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func installedRow(_ plugin: PluginItem) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            HStack(spacing: OMPSpace.sm) {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(plugin.id)
                        .font(OMPFont.rowTitle)
                        .foregroundStyle(palette.foreground)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    HStack(spacing: OMPSpace.sm) {
                        if let ver = plugin.version, !ver.isEmpty {
                            Text(verbatim: "v\(ver)")
                        }
                        if let scope = plugin.scope, !scope.isEmpty {
                            Text(scope)
                        }
                    }
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.muted)
                }
                .accessibilityElement(children: .combine)
                .ompFullValue(plugin.id, title: String(localized: "Plugin", bundle: .main))
                Spacer(minLength: OMPSpace.xs)
                if busyPluginId == plugin.id {
                    ProgressView().controlSize(.small)
                        .frame(minWidth: 44, minHeight: 44)
                } else {
                    Toggle(isOn: Binding(
                        get: { plugin.enabled },
                        set: { next in
                            Task { await runPluginAction(next ? "enable" : "disable", id: plugin.id, scope: nil) }
                        }
                    )) {
                        Text(plugin.id)
                    }
                    .labelsHidden()
                    .tint(palette.accent)
                    .disabled(!store.canPerformMutatingActions || busyPluginId != nil)
                }
            }

            if let desc = plugin.description, !desc.isEmpty {
                Text(desc)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(density == .compact ? 2 : 4)
            }

            HStack {
                Spacer(minLength: 0)
                Button(role: .destructive) {
                    confirmUninstallPlugin = plugin
                } label: {
                    Label("Uninstall", systemImage: "trash")
                        .font(OMPFont.meta.weight(.semibold))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .disabled(!store.canPerformMutatingActions || busyPluginId != nil)
                .accessibilityLabel(Text("Uninstall \(plugin.id)"))
            }
        }
    }

    private func availableRow(_ avail: AvailablePlugin) -> some View {
        HStack(spacing: OMPSpace.sm) {
            VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                Text(avail.id)
                    .font(OMPFont.rowTitle)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !avail.description.isEmpty {
                    Text(avail.description)
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                        .lineLimit(density == .compact ? 2 : 3)
                }
            }
            .accessibilityElement(children: .combine)
            .ompFullValue(avail.id, title: String(localized: "Plugin", bundle: .main))
            Spacer(minLength: OMPSpace.xs)
            if busyPluginId == avail.id {
                ProgressView().controlSize(.small)
                    .frame(minWidth: 44, minHeight: 44)
            } else {
                Button("Install") {
                    Task { await runPluginAction("install", id: avail.id, scope: installScope) }
                }
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.accent)
                .buttonStyle(.borderless)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
                .disabled(!store.canPerformMutatingActions || busyPluginId != nil)
                .accessibilityLabel(Text("Install \(avail.id)"))
            }
        }
    }

    private func loadPlugins() async {
        guard let client = store.activeClient else { return }
        if response == nil { isLoading = true }
        defer { isLoading = false }
        do {
            response = try await client.fetchPlugins()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func runPluginAction(_ action: String, id: String, scope: String?) async {
        guard let client = store.activeClient else { return }
        busyPluginId = id
        defer { busyPluginId = nil }
        do {
            response = try await client.pluginAction(action: action, id: id, scope: scope)
            store.showToast(String(localized: "Plugin \(action) complete: \(id)", bundle: .main))
            store.notificationManager.triggerHaptic(.success)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}
