import SwiftUI

/// The session's messages held on this phone while the PC was unreachable (`PromptOutbox`), above the composer: waiting
/// to go out on their own, being sent, or failed and left to the user to send again, edit or delete.
struct OutboxQueueBar: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    let store: AppStore
    let sessionID: String
    /// Edit: the item is taken out of the outbox and handed back to the composer.
    var onEdit: (OutboxItem) -> Void

    init(store: AppStore, sessionID: String, onEdit: @escaping (OutboxItem) -> Void) {
        self.store = store
        self.sessionID = sessionID
        self.onEdit = onEdit
    }

    var body: some View {
        let items = store.outboxItems(sessionID: sessionID)
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            if !items.isEmpty {
                HStack(spacing: OMPSpace.sm) {
                    Image(systemName: "tray.and.arrow.up")
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.amber)
                        .accessibilityHidden(true)
                    Text(items.count == 1 ? "1 message on this phone" : "\(items.count) messages on this phone")
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, OMPSpace.xs)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                ForEach(items) { item in
                    row(item)
                }
            }
        }
        .padding(.horizontal, items.isEmpty ? 0 : OMPSpace.md)
        .padding(.vertical, items.isEmpty ? 0 : density.rowVerticalPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(items.isEmpty ? Color.clear : palette.amberSoft.opacity(0.35))
        .overlay(alignment: .top) {
            if !items.isEmpty {
                Rectangle().fill(palette.border).frame(height: 1)
            }
        }
        .task(id: store.activeHost?.id) {
            await store.loadOutbox()
        }
    }

    @ViewBuilder
    private func row(_ item: OutboxItem) -> some View {
        let tint = item.state == .failed ? palette.red : palette.amber
        HStack(alignment: .center, spacing: OMPSpace.sm) {
            Image(systemName: item.state == .failed ? "exclamationmark.circle" : "clock")
                .font(OMPFont.meta)
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                Text(statusLine(item))
                    .font(OMPFont.micro.weight(.semibold))
                    .foregroundStyle(tint)
                    .lineLimit(3)
                Text(preview(item))
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.foreground)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)

            if item.state == .sending {
                ProgressView()
                    .controlSize(.small)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Sending")
            } else {
                OMPIconButton(
                    "arrow.up.circle",
                    label: item.state == .failed
                        ? String(localized: "Send this message again", bundle: .main)
                        : String(localized: "Send this message now", bundle: .main),
                    tint: palette.accent
                ) {
                    Task { await store.sendOutboxItemNow(item.id) }
                }
                OMPIconButton("pencil", label: String(localized: "Edit this message in the composer", bundle: .main), tint: palette.muted) {
                    onEdit(item)
                }
                OMPIconButton("trash", label: String(localized: "Delete this message", bundle: .main), tint: palette.red) {
                    Task { await store.deleteOutboxItem(item.id) }
                }
            }
        }
    }

    private func statusLine(_ item: OutboxItem) -> String {
        switch item.state {
        case .pending: return String(localized: "Waiting to send", bundle: .main)
        case .sending: return String(localized: "Sending…", bundle: .main)
        case .failed: return String(localized: "Failed: \(item.lastError ?? String(localized: "not sent", bundle: .main))", bundle: .main)
        }
    }

    private func preview(_ item: OutboxItem) -> String {
        var parts: [String] = []
        let text = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { parts.append(text) }
        if !item.images.isEmpty { parts.append(item.images.count == 1 ? String(localized: "1 image", bundle: .main) : String(localized: "\(item.images.count) images", bundle: .main)) }
        if !item.pdfs.isEmpty { parts.append(item.pdfs.count == 1 ? String(localized: "1 PDF", bundle: .main) : String(localized: "\(item.pdfs.count) PDFs", bundle: .main)) }
        return parts.joined(separator: ", ")
    }
}
