import SwiftUI

/// The state symbol on a row's leading edge. New activity has no status of its own, so it gets its own symbol.
struct InboxStateSymbol: View {
    @Environment(\.ompPalette) private var palette
    @ScaledMetric(relativeTo: .caption) private var size: CGFloat = 16
    let state: DashboardInboxState

    var body: some View {
        if let glance = state.glance {
            SessionGlanceIndicator(glance)
        } else {
            Image(systemName: "text.bubble.fill")
                .font(OMPFont.meta.weight(.semibold))
                .foregroundStyle(palette.accent)
                .frame(width: size, height: size)
        }
    }
}

/// How long ago a session changed, and its pin: the trailing edge of every row.
struct SessionRowAge: View {
    @Environment(\.ompPalette) private var palette
    let age: String
    let isPinned: Bool
    var isUnseen = false

    var body: some View {
        HStack(spacing: OMPSpace.xs) {
            if isPinned {
                Image(systemName: "pin.fill")
                    .font(OMPFont.micro)
                    .imageScale(.small)
                    .foregroundStyle(palette.muted)
                    .accessibilityHidden(true)
            }
            Text(age)
                .font(OMPFont.count)
                .foregroundStyle(isUnseen ? palette.accent : palette.muted)
                .lineLimit(1)
                .fixedSize()
        }
    }
}

/// A Needs you row: what the session asks for, then the buttons that settle it here. The rest of the row opens it.
struct InboxRequestRow<RowActions: View>: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let request: DashboardRequest
    let state: DashboardInboxState
    let age: String
    let isPinned: Bool
    let isSelected: Bool
    /// False on a read-only device.
    let showsButtons: Bool
    let isOnline: Bool
    /// The last button tapped is still on its way to the PC.
    let isBusy: Bool
    let open: () -> Void
    let perform: (InboxAction) -> Void
    /// Pin, Stop, Archive and the rest, for VoiceOver.
    @ViewBuilder let rowActions: () -> RowActions

    var body: some View {
        HStack(alignment: .top, spacing: OMPSpace.sm) {
            InboxStateSymbol(state: state)
                .padding(.top, OMPSpace.xxs)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: OMPSpace.sm) {
                summary
                if showsButtons { buttons }
            }
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
        .accessibilityElement(children: .contain)
    }

    private var summary: some View {
        let isLargeText = dynamicTypeSize.isAccessibilitySize
        return Button(action: open) {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                    Text(request.title)
                        .font(OMPFont.title)
                        .foregroundStyle(palette.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(request.detail)
                        .font(OMPFont.body)
                        .foregroundStyle(palette.muted)
                        .lineLimit(isLargeText ? nil : 3)
                    if isLargeText { SessionRowAge(age: age, isPinned: isPinned) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !isLargeText { SessionRowAge(age: age, isPinned: isPinned) }
            }
            .frame(minHeight: 44, alignment: .top)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text(spokenLabel))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityActions { rowActions() }
    }

    private var buttons: some View {
        OMPFlowLayout(spacing: OMPSpace.sm) {
            ForEach(Array(request.actions.enumerated()), id: \.offset) { index, action in
                OMPActionButton(title: action.title, isQuiet: index > 0 && action.isSecondary) { perform(action) }
                    .disabled(isBusy || (action.needsConnection && !isOnline))
                    .accessibilityHint(Text(request.title))
                    // A tap on a button that is off must not fall through to the row and open the session.
                    .background {
                        Color.clear.contentShape(Rectangle()).onTapGesture {}.accessibilityHidden(true)
                    }
            }
            if isBusy {
                ProgressView()
                    .controlSize(.small)
                    .frame(minHeight: 44)
            }
        }
    }

    /// Every title but a question's already names the state.
    private var spokenLabel: String {
        var parts = request.isQuestion ? [state.label] : []
        parts += [request.title, request.detail]
        if isPinned { parts.append(String(localized: "Pinned", bundle: .main)) }
        parts.append(age)
        return parts.joined(separator: ", ")
    }
}

/// A Working or Recent row: symbol, title, one short line and the age.
struct InboxQuietRow: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let state: DashboardInboxState
    /// What a working session is doing; nil for the others.
    let step: String?
    let folder: String
    let age: String
    let isPinned: Bool
    let isUnseen: Bool
    let open: () -> Void

    var body: some View {
        let isLargeText = dynamicTypeSize.isAccessibilitySize
        Button(action: open) {
            HStack(alignment: .top, spacing: OMPSpace.sm) {
                InboxStateSymbol(state: state)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: density.rowLineSpacing) {
                    Text(title)
                        .font(OMPFont.body.weight(titleWeight))
                        .foregroundStyle(palette.foreground)
                        .lineLimit(isLargeText ? nil : density.rowTitleLineLimit)
                    detail(isLargeText: isLargeText)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                    if isLargeText { SessionRowAge(age: age, isPinned: isPinned, isUnseen: isUnseen) }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !isLargeText { SessionRowAge(age: age, isPinned: isPinned, isUnseen: isUnseen) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
    }

    private var titleWeight: Font.Weight {
        if isUnseen { return .semibold }
        return step == nil ? .regular : .medium
    }

    @ViewBuilder
    private func detail(isLargeText: Bool) -> some View {
        if let step, !isLargeText {
            // A long step gives way; the workspace stays readable.
            HStack(spacing: 0) {
                Text(step)
                    .lineLimit(1)
                Text(verbatim: ", \(folder)")
                    .lineLimit(1)
                    .layoutPriority(1)
            }
        } else {
            Text([step, folder].compactMap { $0 }.joined(separator: ", "))
                .lineLimit(isLargeText ? nil : 1)
        }
    }
}
