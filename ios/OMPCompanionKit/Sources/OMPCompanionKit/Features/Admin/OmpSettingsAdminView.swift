import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - OMP Settings Editor

public struct OmpSettingsAdminView: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore

    @State private var response: SettingsResponse?
    @State private var searchText: String = ""
    @State private var showModifiedOnly = false
    @State private var selectedGroup: String = "all"
    @State private var isLoading = false
    @State private var savingKey: String?
    @State private var errorMessage: String?
    @State private var editingSetting: SettingItem?

    public init(store: AppStore) {
        self.store = store
    }

    private var groups: [String] {
        guard let items = response?.settings else { return [] }
        var seen = Set<String>()
        var out: [String] = []
        for item in items where !seen.contains(item.group) {
            seen.insert(item.group)
            out.append(item.group)
        }
        return out
    }

    private var filteredSettings: [SettingItem] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return (response?.settings ?? []).filter { item in
            if showModifiedOnly && !item.modified { return false }
            if selectedGroup != "all" && item.group != selectedGroup { return false }
            if !q.isEmpty {
                let opts = (item.options ?? []).joined(separator: " ").lowercased()
                return item.key.lowercased().contains(q)
                    || item.description.lowercased().contains(q)
                    || item.group.lowercased().contains(q)
                    || opts.contains(q)
            }
            return true
        }
    }

    public var body: some View {
        let settings = filteredSettings
        List {
            if let errorMessage {
                Section {
                    AdminErrorRow(message: errorMessage) {
                        Task { await loadSettings() }
                    }
                    .ompFormRow(palette, density: density, background: palette.redSoft)
                }
            }

            if let file = response?.file, !file.isEmpty {
                Section {
                    HStack(spacing: OMPSpace.sm) {
                        VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                            Text("Config file")
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(palette.muted)
                            Text(file)
                                .font(OMPFont.mono)
                                .foregroundStyle(palette.foreground)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        .accessibilityElement(children: .combine)
                        .ompFullValue(file, title: String(localized: "Config file", bundle: .main))
                        Spacer(minLength: OMPSpace.xs)
                        OMPIconButton("doc.on.doc", label: String(localized: "Copy config path", bundle: .main), tint: palette.muted) {
                            #if canImport(UIKit)
                            UIPasteboard.general.string = file
                            store.showToast(String(localized: "Copied config path", bundle: .main))
                            #endif
                        }
                    }
                    .ompFormRow(palette, density: density)
                }
            }

            Section {
                Toggle("Modified only", isOn: $showModifiedOnly)
                    .tint(palette.accent)
                    .foregroundStyle(palette.foreground)
                    .ompFormRow(palette, density: density)

                if !groups.isEmpty {
                    Picker("Group", selection: $selectedGroup) {
                        Text("All groups").tag("all")
                        ForEach(groups, id: \.self) { grp in
                            Text(grp.capitalized).tag(grp)
                        }
                    }
                    .foregroundStyle(palette.foreground)
                    .ompFormRow(palette, density: density)
                }
            } header: {
                AdminSectionHeader("Filter")
            }

            if isLoading && response == nil {
                Section {
                    SkeletonListPlaceholder(count: 6)
                        .listRowBackground(Color.clear)
                }
            } else if settings.isEmpty {
                Section {
                    OMPEmptyStateView(
                        systemImage: "slider.horizontal.3",
                        title: String(localized: "No settings match", bundle: .main),
                        message: showModifiedOnly ? String(localized: "No settings have been modified from their defaults.", bundle: .main) : String(localized: "Try clearing the search query or group filter.", bundle: .main)
                    )
                    .listRowBackground(Color.clear)
                }
            } else {
                Section {
                    ForEach(settings) { item in
                        settingRow(item)
                            .ompFormRow(palette, density: density)
                    }
                } header: {
                    AdminSectionHeader("Settings", count: settings.count)
                }
            }
        }
        .ompAdminForm(palette)
        .searchable(text: $searchText, prompt: Text("Search OMP settings"))
        .navigationTitle("OMP settings")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await loadSettings() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .accessibilityLabel("Refresh settings")
            }
        }
        .refreshable {
            await loadSettings()
        }
        .task {
            await loadSettings()
        }
        .sheet(item: $editingSetting) { item in
            SettingValueEditorSheet(
                item: item,
                canMutate: store.canPerformMutatingActions
            ) { nextValue in
                await updateSetting(key: item.key, value: nextValue)
            } onReset: {
                await resetSetting(key: item.key)
            }
        }
    }

    @ViewBuilder
    private func settingRow(_ item: SettingItem) -> some View {
        if item.type == "boolean" && !item.sensitive {
            VStack(alignment: .leading, spacing: OMPSpace.xs) {
                Toggle(isOn: Binding(
                    get: { item.value?.boolValue ?? false },
                    set: { next in Task { _ = await updateSetting(key: item.key, value: next) } }
                )) {
                    VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                        HStack(spacing: OMPSpace.sm) {
                            Text(item.key)
                                .font(OMPFont.mono.weight(.semibold))
                                .foregroundStyle(palette.foreground)
                                .lineLimit(2)
                                .truncationMode(.middle)
                            if item.modified {
                                OMPTag(String(localized: "Modified", bundle: .main), tint: palette.amber)
                            }
                        }
                        if !item.description.isEmpty {
                            Text(item.description)
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .tint(palette.accent)
                .disabled(!store.canPerformMutatingActions || savingKey == item.key)

                if item.modified {
                    Button("Reset to default (\(item.default?.displayString ?? "unset"))") {
                        Task { _ = await resetSetting(key: item.key) }
                    }
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(palette.accent)
                    .buttonStyle(.borderless)
                    .frame(minHeight: 44, alignment: .leading)
                    .disabled(!store.canPerformMutatingActions || savingKey == item.key)
                }
            }
        } else {
            Button {
                editingSetting = item
            } label: {
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    HStack(spacing: OMPSpace.sm) {
                        Text(item.key)
                            .font(OMPFont.mono.weight(.semibold))
                            .foregroundStyle(palette.foreground)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if item.sensitive {
                            OMPTag(String(localized: "Secret", bundle: .main), systemImage: "lock.fill", tint: palette.red)
                        }
                        if item.modified {
                            OMPTag(String(localized: "Modified", bundle: .main), tint: palette.amber)
                        }
                        Spacer(minLength: OMPSpace.xs)
                        if savingKey == item.key {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "chevron.right")
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(palette.muted)
                                .accessibilityHidden(true)
                        }
                    }

                    Text(displayValueSummary(for: item))
                        .font(OMPFont.mono)
                        .foregroundStyle(item.sensitive ? palette.muted : palette.accent)
                        .lineLimit(2)
                        .truncationMode(.middle)

                    if !item.description.isEmpty {
                        Text(item.description)
                            .font(OMPFont.micro)
                            .foregroundStyle(palette.muted)
                            .lineLimit(density == .compact ? 2 : 3)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens the editor for this setting")
        }
    }

    private func displayValueSummary(for item: SettingItem) -> String {
        if item.sensitive {
            return item.isSet ? "•••••••• (redacted on host)" : "(not set)"
        }
        guard let val = item.value else { return "(unset)" }
        return val.displayString
    }

    private func loadSettings() async {
        guard let client = store.activeClient else { return }
        if response == nil { isLoading = true }
        defer { isLoading = false }
        do {
            response = try await client.fetchSettings()
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @discardableResult
    private func updateSetting(key: String, value: Any) async -> Bool {
        guard let client = store.activeClient else { return false }
        savingKey = key
        defer { savingKey = nil }
        do {
            response = try await client.setSetting(key: key, value: value)
            store.showToast(String(localized: "Saved \(key)", bundle: .main))
            store.notificationManager.triggerHaptic(.success)
            return true
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            return false
        }
    }

    @discardableResult
    private func resetSetting(key: String) async -> Bool {
        guard let client = store.activeClient else { return false }
        savingKey = key
        defer { savingKey = nil }
        do {
            response = try await client.resetSetting(key: key)
            store.showToast(String(localized: "Reset \(key)", bundle: .main))
            store.notificationManager.triggerHaptic(.selection)
            return true
        } catch {
            store.showToast(error.localizedDescription, isError: true)
            return false
        }
    }
}

private struct SettingValueEditorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density

    let item: SettingItem
    let canMutate: Bool
    let onSave: (Any) async -> Bool
    let onReset: () async -> Bool

    @State private var draftText: String
    @State private var selectedOption: String
    @State private var revealSecret = false
    @State private var isSaving = false
    @State private var validationError: String?

    init(
        item: SettingItem,
        canMutate: Bool,
        onSave: @escaping (Any) async -> Bool,
        onReset: @escaping () async -> Bool
    ) {
        self.item = item
        self.canMutate = canMutate
        self.onSave = onSave
        self.onReset = onReset

        let initialText: String
        if item.sensitive {
            initialText = ""
        } else if let v = item.value {
            initialText = v.displayString
        } else {
            initialText = ""
        }
        self._draftText = State(initialValue: initialText)
        self._selectedOption = State(initialValue: item.value?.stringValue ?? item.options?.first ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(item.key)
                        .font(OMPFont.mono.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .ompFormRow(palette, density: density)
                    if !item.description.isEmpty {
                        Text(item.description)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .ompFormRow(palette, density: density)
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: OMPSpace.lg) {
                            Text("Type: \(item.type)")
                            Text("Group: \(item.group)")
                            Spacer(minLength: 0)
                        }
                        VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                            Text("Type: \(item.type)")
                            Text("Group: \(item.group)")
                        }
                    }
                    .font(OMPFont.micro)
                    .foregroundStyle(palette.muted)
                    .ompFormRow(palette, density: density)
                } header: {
                    AdminSectionHeader("Setting")
                }

                if let validationError {
                    Section {
                        AdminErrorRow(message: validationError)
                            .ompFormRow(palette, density: density, background: palette.redSoft)
                    }
                }

                Section {
                    Group {
                        if let opts = item.options, !opts.isEmpty, item.type == "enum" || item.type == "string" {
                            Picker("Option", selection: $selectedOption) {
                                ForEach(opts, id: \.self) { opt in
                                    Text(opt).tag(opt)
                                }
                            }
                        } else if item.type == "array" || item.type == "record" {
                            TextEditor(text: $draftText)
                                .font(OMPFont.mono)
                                .frame(minHeight: 160)
                                .scrollContentBackground(.hidden)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        } else if item.sensitive {
                            HStack(spacing: OMPSpace.sm) {
                                if revealSecret {
                                    TextField("Enter new secret value", text: $draftText)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()
                                } else {
                                    SecureField(item.isSet ? "•••••••• (leave blank to keep)" : "Enter secret value", text: $draftText)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()
                                }
                                OMPIconButton(
                                    revealSecret ? "eye.slash" : "eye",
                                    label: revealSecret ? String(localized: "Hide secret", bundle: .main) : String(localized: "Show secret", bundle: .main),
                                    tint: palette.muted
                                ) {
                                    revealSecret.toggle()
                                }
                            }
                        } else {
                            if let choices = item.choices, !choices.isEmpty {
                                Menu(item.key == "live.voice" ? "Choose voice" : "Choose device") {
                                    ForEach(choices, id: \.value) { choice in
                                        Button(choice.label) { draftText = choice.value }
                                    }
                                }
                            }
                            TextField("Value", text: $draftText)
                                .font(OMPFont.mono)
                                .keyboardType(item.type == "number" ? .decimalPad : .default)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                    }
                    .ompFormRow(palette, density: density)
                } header: {
                    if item.sensitive {
                        AdminSectionHeader("New secret value, never echoed back")
                    } else {
                        AdminSectionHeader("Value")
                    }
                }

                if !item.sensitive, let def = item.default {
                    Section {
                        Text(def.displayString)
                            .font(OMPFont.mono)
                            .foregroundStyle(palette.muted)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .ompFormRow(palette, density: density)
                    } header: {
                        AdminSectionHeader("Default")
                    }
                }

                if item.modified || item.isSet {
                    Section {
                        Button("Reset to default", role: .destructive) {
                            Task {
                                isSaving = true
                                let ok = await onReset()
                                isSaving = false
                                if ok { dismiss() }
                            }
                        }
                        .disabled(!canMutate || isSaving)
                        .ompFormRow(palette, density: density)
                    }
                }
            }
            .ompAdminForm(palette)
            .navigationTitle("Edit setting")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") {
                        Task { await submit() }
                    }
                    .disabled(!canMutate || isSaving)
                }
            }
        }
    }

    private func submit() async {
        validationError = nil
        let payloadValue: Any

        if let opts = item.options, !opts.isEmpty, item.type == "enum" || item.type == "string" {
            payloadValue = selectedOption
        } else if item.type == "number" {
            let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let num = Double(trimmed), num.isFinite else {
                validationError = "Enter a valid finite number."
                return
            }
            payloadValue = num
        } else if item.type == "array" {
            guard let data = draftText.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: data) as? [Any] else {
                validationError = "Enter a valid JSON array (for example: [\"item1\", \"item2\"])."
                return
            }
            payloadValue = parsed
        } else if item.type == "record" {
            guard let data = draftText.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                validationError = "Enter a valid JSON object (for example: {\"default\": \"...\"})."
                return
            }
            payloadValue = parsed
        } else {
            if item.sensitive && draftText.isEmpty {
                validationError = "Enter a new secret value, or tap Reset to Default."
                return
            }
            payloadValue = draftText
        }

        isSaving = true
        let ok = await onSave(payloadValue)
        isSaving = false
        if ok { dismiss() }
    }
}
