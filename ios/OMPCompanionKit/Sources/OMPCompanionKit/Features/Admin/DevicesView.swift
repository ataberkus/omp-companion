import SwiftUI

struct DeviceDirectory: Decodable, Sendable {
    struct Device: Decodable, Identifiable, Sendable {
        let id: String
        let name: String
        let role: String
        let lastSeen: String?
        let revocable: Bool
    }

    struct Event: Decodable, Sendable {
        let at: String
        let deviceId: String
        let action: String
        let sessionId: String?
        let status: Int
    }

    let current: String
    let devices: [Device]
    let audit: [Event]
}

struct DevicesView: View {
    @Bindable var store: AppStore
    @State private var directory: DeviceDirectory?
    @State private var name = ""
    @State private var role = "read"
    @State private var token: String?
    @State private var busy = false
    @State private var revoking: DeviceDirectory.Device?
    @State private var failure: String?

    var body: some View {
        Form {
            Section("Connection") {
                LabeledContent("Protocol", value: String(store.hostProtocol.version))
                LabeledContent("Sync", value: store.isStreaming ? "Live stream" : "Polling")
                LabeledContent("Access", value: store.hostProtocol.readOnly ? "Read only" : "Full")
                Text(store.hostProtocol.capabilities.joined(separator: ", "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let failure { Text(failure).foregroundStyle(.red) }
            if let directory {
                Section("Paired devices") {
                    ForEach(directory.devices) { device in
                        VStack(alignment: .leading) {
                            Text(device.name).font(.headline)
                            if device.id == directory.current { Text("This device").font(.caption) }
                            Text(device.role == "read" ? "Read only" : "Full access")
                            Text("Last seen: \(device.lastSeen ?? "Never")").font(.caption)
                            if device.revocable && device.id != directory.current {
                                Button("Revoke access", role: .destructive) { revoking = device }
                                    .disabled(busy || !store.canPerformMutatingActions)
                            }
                        }
                    }
                }
                Section("Add a device") {
                    TextField("Device name", text: $name)
                    Picker("Access", selection: $role) {
                        Text("Read only").tag("read")
                        Text("Full").tag("full")
                    }
                    Button("Create token") { Task { await create() } }
                        .disabled(busy || !store.canPerformMutatingActions || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if let token {
                        Text("Copy this token now. It will only be shown once.")
                        Text(token).font(.caption.monospaced()).textSelection(.enabled).privacySensitive()
                        Button("Hide token") { self.token = nil }
                    }
                }
                Section("Recent actions") {
                    ForEach(Array(directory.audit.enumerated()), id: \.offset) { _, event in
                        VStack(alignment: .leading) {
                            Text("\(event.action) · \(event.status)")
                            Text(directory.devices.first(where: { $0.id == event.deviceId })?.name ?? event.deviceId)
                            if let id = event.sessionId { Text("Session \(id)") }
                            Text(event.at).foregroundStyle(.secondary)
                        }
                        .font(.caption)
                    }
                }
            }
        }
        .navigationTitle("Device access")
        .task(id: store.activeHostID) {
            directory = nil
            token = nil
            await refresh()
        }
        .refreshable { await refresh() }
        .onDisappear { token = nil }
        .confirmationDialog("Disconnect this device immediately?", isPresented: Binding(
            get: { revoking != nil }, set: { if !$0 { revoking = nil } }
        ), presenting: revoking) { device in
            Button("Revoke \(device.name)", role: .destructive) { Task { await revoke(device.id) } }
        }
    }

    @MainActor private func refresh() async {
        guard let client = store.activeClient, !store.hostProtocol.readOnly,
              store.hostProtocol.capabilities.contains("devices") else { return }
        do {
            let result = try await client.devices()
            guard store.activeHostID == client.host.id else { return }
            directory = result
            failure = nil
        } catch {
            guard store.activeHostID == client.host.id else { return }
            failure = error.localizedDescription
        }
    }

    @MainActor private func create() async {
        guard let client = store.activeClient, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let secret = try await client.createDevice(name: name, role: role)
            guard store.activeHostID == client.host.id else { return }
            token = secret
            name = ""
            await refresh()
        } catch { failure = error.localizedDescription }
    }

    @MainActor private func revoke(_ id: String) async {
        guard let client = store.activeClient, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await client.revokeDevice(id)
            token = nil
            await refresh()
        } catch { failure = error.localizedDescription }
    }
}
