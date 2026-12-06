import SwiftUI

// MARK: - MCP Servers Inspector & Toggle

public struct McpServersAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var response: McpResponse?
    @State private var searchText: String = ""
    @State private var isLoading = false
    @State private var togglingId: String?
    @State private var errorMessage: String?

    public init(store: AppStore) {
        self.store = store
    }

    private var filteredServers: [McpServerItem] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (response?.servers ?? []).filter { s in
            guard !q.isEmpty else { return true }
            let fields = [s.name, s.command, s.url, s.source.path, s.source.providerName, s.project?.name]
                .compactMap { $0?.lowercased() }
            return fields.contains(where: { $0.contains(q) })
        }
    }

    private var userServers: [McpServerItem] {
        filteredServers.filter { $0.project == nil }
    }

    private var projectServersGrouped: [(projectName: String, servers: [McpServerItem])] {
        var map: [String: [McpServerItem]] = [:]
        for srv in filteredServers where srv.project != nil {
            let name = srv.project?.name ?? "Project"
            map[name, default: []].append(srv)
        }
        return map.keys.sorted().map { ($0, map[$0] ?? []) }
    }

    public var body: some View {
        List {
            if let errorMessage {
                Section {
                    AdminErrorRow(message: errorMessage) {
                        Task { await loadMcp() }
                    }
                    .ompFormRow(palette, density: density, background: palette.redSoft)
                }
            }

            if let warnings = response?.warnings, !warnings.isEmpty {
                Section {
                    ForEach(warnings, id: \.self) { w in
                        Text(w)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.amber)
                            .fixedSize(horizontal: false, vertical: true)
                            .ompFormRow(palette, density: density)
                    }
                } header: {
                    AdminSectionHeader("Discovery warnings", count: warnings.count)
                }
            }

            if let resp = response, !resp.projectConfig, resp.servers.contains(where: { $0.project != nil }) {
                Section {
                    Label("mcp.enableProjectConfig is off, so project-level servers below are not loaded.", systemImage: "exclamationmark.triangle.fill")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.amber)
                        .fixedSize(horizontal: false, vertical: true)
                        .ompFormRow(palette, density: density, background: palette.amberSoft)
                }
            }

            if isLoading && response == nil {
                Section {
                    SkeletonListPlaceholder(count: 4).listRowBackground(Color.clear)
                }
            } else if filteredServers.isEmpty {
                Section {
                    OMPEmptyStateView(
                        systemImage: "cable.connector",
                        title: String(localized: "No MCP servers found", bundle: .main),
                        message: String(localized: "Configure MCP servers in ~/.omp/agent/mcp.json or a project's .mcp.json to manage them here.", bundle: .main)
                    )
                    .listRowBackground(Color.clear)
                }
            } else {
                if !userServers.isEmpty {
                    Section {
                        ForEach(userServers) { srv in
                            mcpRow(srv)
                                .ompFormRow(palette, density: density)
                        }
                    } header: {
                        AdminSectionHeader("User servers", count: userServers.count)
                    }
                }

                ForEach(projectServersGrouped, id: \.projectName) { grp in
                    Section {
                        ForEach(grp.servers) { srv in
                            mcpRow(srv)
                                .ompFormRow(palette, density: density)
                        }
                    } header: {
                        AdminSectionHeader("Project \(grp.projectName)", count: grp.servers.count)
                    }
                }
            }
        }
        .ompAdminForm(palette)
        .searchable(text: $searchText, prompt: Text("Filter MCP servers"))
        .navigationTitle("MCP servers")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await loadMcp() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh MCP servers")
            }
        }
        .refreshable {
            await loadMcp()
        }
        .task {
            await loadMcp()
        }
    }

    @ViewBuilder
    private func mcpRow(_ srv: McpServerItem) -> some View {
        VStack(alignment: .leading, spacing: density.rowLineSpacing + OMPSpace.xxs) {
            HStack(spacing: OMPSpace.sm) {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    HStack(spacing: OMPSpace.sm) {
                        Text(srv.name)
                            .font(OMPFont.rowTitle)
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        OMPTag(srv.state.capitalized, tint: stateColor(srv.state))
                    }
                    HStack(spacing: OMPSpace.sm) {
                        Text(srv.source.providerName)
                            .lineLimit(1)
                        Text(srv.transport.uppercased())
                    }
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                }
                .accessibilityElement(children: .combine)

                Spacer(minLength: OMPSpace.xs)

                if srv.state == "shadowed" {
                    Text("Overridden")
                        .font(OMPFont.micro)
                        .foregroundStyle(palette.muted)
                } else if togglingId == srv.id {
                    ProgressView().controlSize(.small)
                        .frame(minWidth: 44, minHeight: 44)
                } else {
                    Toggle(isOn: Binding(
                        get: { srv.enabled },
                        set: { next in Task { await toggleServer(srv, enabled: next) } }
                    )) {
                        Text(srv.name)
                    }
                    .labelsHidden()
                    .tint(palette.accent)
                    .disabled(!store.canPerformMutatingActions || togglingId != nil)
                }
            }

            if let cmd = srv.command {
                let line = ([cmd] + (srv.args ?? [])).joined(separator: " ")
                Text(line)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.accent)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .ompFullValue(line, title: srv.name)
            } else if let url = srv.url {
                Text(url)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.accent)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .ompFullValue(url, title: srv.name)
            }

            if let env = srv.env, !env.isEmpty {
                Text("Redacted env keys: \(env.joined(separator: ", "))")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let headers = srv.headers, !headers.isEmpty {
                Text("Redacted headers: \(headers.joined(separator: ", "))")
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let reason = srv.reason, !reason.isEmpty {
                Text(reason)
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.amber)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let path = srv.source.path, !path.isEmpty {
                Text(path)
                    .font(OMPFont.monoMicro)
                    .foregroundStyle(palette.muted)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .ompFullValue(path, title: String(localized: "Config file", bundle: .main))
            }
        }
    }

    private func stateColor(_ state: String) -> Color {
        switch state {
        case "active": return palette.green
        case "disabled": return palette.amber
        default: return palette.muted
        }
    }

    private func loadMcp() async {
        guard let client = store.activeClient else { return }
        if response == nil { isLoading = true }
        defer { isLoading = false }
        do {
            response = try await client.fetchMcp()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func toggleServer(_ srv: McpServerItem, enabled: Bool) async {
        guard let client = store.activeClient else { return }
        togglingId = srv.id
        defer { togglingId = nil }
        do {
            response = try await client.mcpAction(
                action: enabled ? "enable" : "disable",
                name: srv.name,
                projectId: srv.project?.id
            )
            store.showToast(enabled ? String(localized: "Enabled \(srv.name)", bundle: .main) : String(localized: "Disabled \(srv.name)", bundle: .main))
            store.notificationManager.triggerHaptic(.selection)
        } catch {
            store.showToast(error.localizedDescription, isError: true)
        }
    }
}
