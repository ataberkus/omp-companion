import SwiftUI

/// Every hardware-keyboard shortcut in one sheet (⌘/, the palette, Settings). Holding ⌘ on iPad also lists the menu
/// commands and the titled shortcut buttons in the system's own overlay; this sheet adds the ones that only work in place
/// (inspector tabs, Escape, send) and works on iPhone keyboards too.
public struct KeyboardShortcutsView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density

    public init() {}

    private struct Shortcut: Identifiable {
        let keys: String
        let title: String
        var id: String { keys + title }
    }

    private struct ShortcutGroup: Identifiable {
        let title: String
        let items: [Shortcut]
        var id: String { title }
    }

    private var groups: [ShortcutGroup] {
        [
            ShortcutGroup(title: String(localized: "General", bundle: .main), items: [
                Shortcut(keys: "⌘N", title: String(localized: "New session", bundle: .main)),
                Shortcut(keys: "⌘K", title: String(localized: "Command palette", bundle: .main)),
                Shortcut(keys: "⇧⌘H", title: String(localized: "Switch host", bundle: .main)),
                Shortcut(keys: "⌘R", title: String(localized: "Sync now", bundle: .main)),
                Shortcut(keys: "⌘.", title: String(localized: "Stop the active turn", bundle: .main)),
                Shortcut(keys: "⇧⌘D", title: String(localized: "Switch density", bundle: .main)),
                Shortcut(keys: "⌘/", title: String(localized: "Keyboard shortcuts", bundle: .main)),
            ]),
            ShortcutGroup(title: String(localized: "Go to", bundle: .main), items: AppSection.allCases.map {
                Shortcut(keys: "⌘\($0.shortcutKey)", title: $0.title)
            }),
            ShortcutGroup(title: String(localized: "In a session", bundle: .main), items: [
                Shortcut(keys: "⌘1", title: String(localized: "Chat", bundle: .main)),
                Shortcut(keys: "⌘2", title: String(localized: "Changes", bundle: .main)),
                Shortcut(keys: "⌘3", title: String(localized: "Todos", bundle: .main)),
                Shortcut(keys: "⌘4", title: String(localized: "Agents", bundle: .main)),
                Shortcut(keys: "⌘5", title: String(localized: "Screen", bundle: .main)),
                Shortcut(keys: "⌘↩", title: String(localized: "Send the message", bundle: .main)),
                Shortcut(keys: "esc", title: String(localized: "Stop a working turn", bundle: .main)),
            ]),
        ]
    }

    public var body: some View {
        NavigationStack {
            List {
                ForEach(groups) { group in
                    Section {
                        ForEach(group.items) { item in
                            HStack(spacing: OMPSpace.md) {
                                Text(item.title)
                                    .font(OMPFont.body)
                                    .foregroundStyle(palette.foreground)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: OMPSpace.sm)
                                Text(item.keys)
                                    .font(OMPFont.mono.weight(.semibold))
                                    .foregroundStyle(palette.foreground)
                                    .padding(.horizontal, OMPSpace.sm)
                                    .padding(.vertical, OMPSpace.xxs)
                                    .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: OMPRadius.sm, style: .continuous)
                                            .stroke(palette.borderStrong, lineWidth: 1)
                                    )
                                    .fixedSize()
                            }
                            .padding(.vertical, density.formRowVerticalPadding)
                            .listRowBackground(palette.card)
                            .accessibilityElement(children: .combine)
                        }
                    } header: {
                        OMPSectionHeader(group.title)
                    }
                }

                Section {
                    Text("On iPad, hold ⌘ to see the menu commands at any time.")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                        .listRowBackground(Color.clear)
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(palette.background)
            .navigationTitle("Keyboard shortcuts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
