import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

// MARK: - Interactive UI Request Host (ask, select, confirm, input, editor, custom)

/// A session's pending questions on a light accent tint, joined to whatever holds them. As tall as its content, up to
/// `maxHeight`, then it scrolls. The question the composer answers comes last, right above the composer.
struct PendingQuestionPanel: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    let session: SessionSummary
    /// The question whose free text goes through the composer; nil where there is no composer.
    let composerRequestID: String?
    let maxHeight: CGFloat

    @State private var contentHeight: CGFloat?

    var body: some View {
        let requests = orderedRequests
        ScrollView {
            VStack(spacing: 0) {
                ForEach(requests) { request in
                    if request.id != requests.first?.id {
                        Rectangle().fill(palette.border).frame(height: 1)
                    }
                    if store.isReadOnlyDevice {
                        ReadOnlyQuestion(request: request)
                    } else {
                        InteractivePromptCard(
                            store: store,
                            session: session,
                            request: request,
                            answersInComposer: request.id == composerRequestID
                        )
                    }
                }
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { height in
                contentHeight = height
            }
        }
        .defaultScrollAnchor(requests.count > 1 ? .bottom : .top)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(contentHeight ?? maxHeight, maxHeight))
        .background(palette.questionTint)
    }

    private var orderedRequests: [UIRequest] {
        let requests = session.uiRequests ?? []
        return requests.filter { $0.id != composerRequestID } + requests.filter { $0.id == composerRequestID }
    }
}

/// A pending question on a read-only device: what is asked and the options, with nothing to tap.
private struct ReadOnlyQuestion: View {
    @Environment(\.ompPalette) private var palette
    let request: UIRequest

    var body: some View {
        VStack(alignment: .leading, spacing: OMPSpace.md) {
            if let questions = request.questions, !questions.isEmpty {
                ForEach(questions) { question in
                    entry(question.question, options: question.options.map(\.label))
                }
            } else {
                entry(request.questionText, options: request.options ?? [])
            }
        }
        .padding(OMPSpace.md)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func entry(_ question: String, options: [String]) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.xs) {
            HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                Image(systemName: "questionmark.circle.fill")
                    .font(OMPFont.body.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .accessibilityHidden(true)
                Text(question)
                    .font(OMPFont.title)
                    .foregroundStyle(palette.foreground)
                    .accessibilityLabel(Text("Waiting for answer, \(question)"))
                    .accessibilityAddTraits(.isHeader)
            }
            ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                Text(verbatim: "• \(option)")
                    .font(OMPFont.body)
                    .foregroundStyle(palette.muted)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

public struct InteractivePromptCard: View {
    @Environment(\.ompPalette) private var palette
    @Environment(\.ompDensity) private var density
    @Bindable var store: AppStore
    public let session: SessionSummary
    public let request: UIRequest
    /// The composer right below takes this question's free text, so its options answer with one tap and it has no field.
    let answersInComposer: Bool

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    // Single input/editor draft
    @State private var textAnswer: String = ""

    // Ask multi-question state keyed by AskQuestion.id
    @State private var selectedByQuestion: [String: Set<String>] = [:]
    @State private var customByQuestion: [String: String] = [:]

    init(store: AppStore, session: SessionSummary, request: UIRequest, answersInComposer: Bool = false) {
        self.store = store
        self.session = session
        self.request = request
        self.answersInComposer = answersInComposer
        self._textAnswer = State(initialValue: request.prefill ?? "")
        self._selectedByQuestion = State(initialValue: Self.initialPicks(request))
        self._customByQuestion = State(initialValue: Self.initialTexts(request))
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: density.cardPadding) {
            HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                Image(systemName: headerIcon)
                    .font(OMPFont.body.weight(.semibold))
                    .foregroundStyle(palette.amber)
                    .accessibilityHidden(true)

                Text(headerTitle)
                    .font(OMPFont.title)
                    .foregroundStyle(palette.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel(Text("Waiting for answer, \(headerTitle)"))
                    .accessibilityAddTraits(.isHeader)

                Button {
                    Task { await cancelRequest() }
                } label: {
                    Text(request.method == "custom" ? "Close" : "Cancel question")
                        .font(OMPFont.meta.weight(.semibold))
                        .foregroundStyle(palette.muted)
                        .padding(.horizontal, OMPSpace.sm)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isSubmitting || !store.canPerformMutatingActions)
                .accessibilityLabel(request.method == "custom" ? "Close interactive panel" : "Cancel question")
            }

            if let errorMessage {
                Label {
                    Text(errorMessage)
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                }
                .font(OMPFont.meta)
                .foregroundStyle(palette.red)
            }

            switch request.method {
            case "ask":
                if answersInComposer, let question = request.singleChoiceQuestion {
                    choiceBody(question)
                } else {
                    askFormBody
                }
            case "select":
                selectBody
            case "confirm":
                confirmBody
            case "input":
                inputBody
            case "editor":
                editorBody
            case "custom":
                CustomTerminalPanelView(
                    store: store,
                    sessionId: session.id,
                    request: request,
                    compactEmbedded: true
                )
            default:
                Text("Unsupported prompt method: \(request.method)")
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
            }
        }
        .padding(OMPSpace.md)
        .onChange(of: request.id) { _, _ in
            textAnswer = request.prefill ?? ""
            selectedByQuestion = Self.initialPicks(request)
            customByQuestion = Self.initialTexts(request)
            errorMessage = nil
        }
    }

    /// The full-width primary action of a prompt (Submit, Yes): accent fill, 44pt tall.
    private func primaryActionLabel(_ title: LocalizedStringKey, systemImage: String? = nil) -> some View {
        HStack(spacing: OMPSpace.sm) {
            if isSubmitting {
                ProgressView()
                    .controlSize(.small)
                    .tint(palette.accentForeground)
            } else if let systemImage {
                Image(systemName: systemImage)
            }
            Text(title)
        }
        .font(OMPFont.body.weight(.semibold))
        .foregroundStyle(palette.accentForeground)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(palette.accent, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
        .contentShape(Rectangle())
    }

    /// The secondary action beside a primary one (No): quiet raised fill, 44pt tall.
    private func secondaryActionLabel(_ title: LocalizedStringKey, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .font(OMPFont.body.weight(.semibold))
            .foregroundStyle(palette.foreground)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                    .stroke(palette.border, lineWidth: 1)
            )
            .contentShape(Rectangle())
    }

    private func fieldBackground() -> some View {
        RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
            .fill(palette.surface)
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                    .stroke(palette.border, lineWidth: 1)
            )
    }

    private var headerIcon: String {
        switch request.method {
        case "custom": return "terminal.fill"
        case "confirm": return "checkmark.shield.fill"
        case "select": return "list.bullet.circle.fill"
        default: return "questionmark.circle.fill"
        }
    }

    private var headerTitle: String {
        if let question = request.singleQuestion { return question.question }
        if let title = request.title, !title.isEmpty { return title }
        switch request.method {
        case "ask": return "Agent Questions"
        case "custom": return "Interactive Panel"
        case "confirm": return "Confirmation Required"
        case "select": return "Choose an Option"
        default: return "Input Required"
        }
    }

    // MARK: - Ask

    @ViewBuilder
    private var askFormBody: some View {
        let questions = request.questions ?? []
        VStack(alignment: .leading, spacing: OMPSpace.md) {
            ForEach(questions) { q in
                VStack(alignment: .leading, spacing: OMPSpace.sm) {
                    HStack(spacing: OMPSpace.sm) {
                        if let header = q.header, !header.isEmpty {
                            Text(header)
                                .font(OMPFont.micro.weight(.semibold))
                                .foregroundStyle(palette.accent)
                                .lineLimit(1)
                        }
                        if q.multi == true {
                            Text("Choose any")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                        }
                        if q.required == true {
                            Text("Required")
                                .font(OMPFont.micro)
                                .foregroundStyle(palette.muted)
                        }
                    }

                    // The header already asks a single question.
                    if questions.count > 1 {
                        Text(q.question)
                            .font(OMPFont.body.weight(.medium))
                            .foregroundStyle(palette.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                    }

                    if let context = q.context, !context.isEmpty {
                        Text(context)
                            .font(OMPFont.meta)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    VStack(spacing: OMPSpace.xs) {
                        ForEach(Array(q.options.enumerated()), id: \.offset) { idx, opt in
                            let selected = selectedByQuestion[q.id]?.contains(opt.label) ?? false
                            let recommended = q.recommended == idx
                            Button {
                                toggleAskOption(question: q, label: opt.label)
                            } label: {
                                VStack(alignment: .leading, spacing: OMPSpace.xs) {
                                    HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                                        Image(systemName: q.multi == true
                                              ? (selected ? "checkmark.square.fill" : "square")
                                              : (selected ? "largecircle.fill.circle" : "circle"))
                                        .foregroundStyle(selected ? palette.accent : palette.muted)
                                        .accessibilityHidden(true)

                                        Text(Self.displayLabel(opt.label, recommended: recommended))
                                            .font(OMPFont.body.weight(.medium))
                                            .foregroundStyle(palette.foreground)
                                            .multilineTextAlignment(.leading)
                                            .frame(maxWidth: .infinity, alignment: .leading)

                                        if recommended {
                                            Text("Recommended")
                                                .font(OMPFont.micro.weight(.semibold))
                                                .foregroundStyle(palette.green)
                                                .fixedSize()
                                        }
                                    }

                                    if let desc = opt.description, !desc.isEmpty {
                                        Text(desc)
                                            .font(OMPFont.meta)
                                            .foregroundStyle(palette.muted)
                                            .multilineTextAlignment(.leading)
                                            .padding(.leading, OMPSpace.xl)
                                    }
                                    if let preview = opt.preview, !preview.isEmpty {
                                        ScrollView(.horizontal, showsIndicators: false) {
                                            Text(preview)
                                                .font(OMPFont.monoMicro)
                                                .foregroundStyle(palette.foreground)
                                                .padding(OMPSpace.sm)
                                        }
                                        .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.sm))
                                        .padding(.leading, OMPSpace.xl)
                                    }
                                }
                                .padding(.horizontal, OMPSpace.md)
                                .padding(.vertical, density.rowVerticalPadding + OMPSpace.xs)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .background(selected ? palette.accentSoft : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                                        .stroke(selected ? palette.accentLine : recommended ? palette.green.opacity(0.6) : palette.border, lineWidth: recommended && !selected ? 1.5 : 1)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(opt.disabled == true)
                            .opacity(opt.disabled == true ? 0.55 : 1)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityValue(recommended ? Text("Recommended") : Text(verbatim: ""))
                        }
                    }

                    if let field = q.text {
                        TextField(
                            field.placeholder ?? "",
                            text: Binding(
                                get: { customByQuestion[q.id] ?? "" },
                                set: { customByQuestion[q.id] = $0 }
                            ),
                            axis: field.multiline == true ? .vertical : .horizontal
                        )
                        .font(OMPFont.body)
                        .lineLimit(field.multiline == true ? 3...10 : 1...1)
                        .padding(.horizontal, OMPSpace.md)
                        .padding(.vertical, OMPSpace.xs)
                        .frame(minHeight: 44)
                        .background(fieldBackground())
                        .accessibilityLabel(q.question)
                    } else if q.noOther != true {
                        TextField(
                            "Other (type your own)",
                            text: Binding(
                                get: { customByQuestion[q.id] ?? "" },
                                set: { val in
                                    customByQuestion[q.id] = val
                                    if q.multi != true && !val.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                        selectedByQuestion[q.id] = []
                                    }
                                }
                            )
                        )
                        .font(OMPFont.body)
                        .padding(.horizontal, OMPSpace.md)
                        .frame(minHeight: 44)
                        .background(fieldBackground())
                        .accessibilityLabel("Other answer for \(q.question)")
                    }
                }
            }

            Button {
                Task { await submitAsk() }
            } label: {
                primaryActionLabel(questions.count > 1 ? "Submit Answers" : "Submit Answer")
            }
            .buttonStyle(.plain)
            .disabled(isSubmitting || !store.canPerformMutatingActions || questions.isEmpty)
        }
    }

    /// An option's label as shown: a "(Recommended)" it carries (Claude Code's, Antigravity's and Codex's way of marking the
    /// recommended option) is shown once, as the Recommended tag. The answer still sends the exact label.
    static func displayLabel(_ label: String, recommended: Bool) -> String {
        guard recommended else { return label }
        let stripped = label
            .replacingOccurrences(of: #"^\s*\((?i:recommended)\)\s*|\s*\((?i:recommended)\)\s*$"#, with: "", options: .regularExpression)
        return stripped.isEmpty ? label : stripped
    }

    private func toggleAskOption(question: AskQuestion, label: String) {
        var current = selectedByQuestion[question.id] ?? []
        if question.multi == true {
            if current.contains(label) {
                current.remove(label)
            } else {
                current.insert(label)
            }
        } else {
            current = [label]
            customByQuestion[question.id] = ""
        }
        selectedByQuestion[question.id] = current
    }

    /// The options a form preselects and the text its fields hold before anything is typed.
    private static func initialPicks(_ request: UIRequest) -> [String: Set<String>] {
        Dictionary((request.questions ?? []).map { q in
            (q.id, Set(q.options.filter { $0.checked == true && $0.disabled != true }.map(\.label)))
        }, uniquingKeysWith: { first, _ in first })
    }

    private static func initialTexts(_ request: UIRequest) -> [String: String] {
        Dictionary((request.questions ?? []).map { q in (q.id, q.text?.value ?? "") }, uniquingKeysWith: { first, _ in first })
    }

    private func submitAsk() async {
        let questions = request.questions ?? []
        var payloadAnswers: [[String: Any]] = []
        for q in questions {
            // A text field answers with exactly what it holds.
            if q.text != nil {
                payloadAnswers.append(["id": q.id, "selectedOptions": [String](), "customInput": customByQuestion[q.id] ?? ""])
                continue
            }
            let picked = Array(selectedByQuestion[q.id] ?? [])
            let custom = (customByQuestion[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if picked.isEmpty && custom.isEmpty && q.optional != true {
                errorMessage = "Please answer \"\(q.question)\"."
                return
            }
            if q.multi != true && (picked.count > 1 || (!picked.isEmpty && !custom.isEmpty)) {
                errorMessage = "\"\(q.question)\" accepts a single choice or custom text."
                return
            }
            var item: [String: Any] = [
                "id": q.id,
                "selectedOptions": picked,
            ]
            if !custom.isEmpty {
                item["customInput"] = custom
            }
            payloadAnswers.append(item)
        }
        await sendAnswer(["answers": payloadAnswers])
    }

    /// A single-choice question whose free text is typed in the composer: one tap on an option answers.
    private func choiceBody(_ question: AskQuestion) -> some View {
        VStack(alignment: .leading, spacing: OMPSpace.sm) {
            if let context = question.context, !context.isEmpty {
                Text(context)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: OMPSpace.xs) {
                ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                    choiceButton(
                        Self.displayLabel(option.label, recommended: question.recommended == index),
                        detail: option.description,
                        preview: option.preview,
                        isChecked: option.checked == true,
                        isRecommended: question.recommended == index,
                        isUnavailable: option.disabled == true,
                        answer: request.answer(choosing: option.label)
                    )
                }
            }
            if question.optional == true {
                OMPActionButton(title: String(localized: "Skip", bundle: .main), isQuiet: true) {
                    Task { await sendAnswer(request.answerSkipping()) }
                }
                .disabled(isSubmitting || !store.canPerformMutatingActions)
            }
        }
    }

    // MARK: - Select

    @ViewBuilder
    private var selectBody: some View {
        let options = request.options ?? []
        let checkedSet = Set(request.checked ?? [])
        let disabledSet = Set(request.disabled ?? [])
        VStack(spacing: OMPSpace.xs) {
            ForEach(Array(options.enumerated()), id: \.offset) { idx, option in
                choiceButton(
                    option,
                    detail: request.optionDetails?.indices.contains(idx) == true ? request.optionDetails?[idx].description : nil,
                    preview: nil,
                    isChecked: checkedSet.contains(idx),
                    isRecommended: false,
                    isUnavailable: disabledSet.contains(idx),
                    answer: request.answer(choosing: option)
                )
            }
        }
    }

    /// An option that answers at once.
    private func choiceButton(
        _ title: String,
        detail: String?,
        preview: String?,
        isChecked: Bool,
        isRecommended: Bool,
        isUnavailable: Bool,
        answer: [String: Any]
    ) -> some View {
        Button {
            Task { await sendAnswer(answer) }
        } label: {
            VStack(alignment: .leading, spacing: OMPSpace.xxs) {
                HStack(alignment: .firstTextBaseline, spacing: OMPSpace.sm) {
                    if isChecked {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(palette.green)
                            .accessibilityHidden(true)
                    }
                    Text(title)
                        .font(OMPFont.body.weight(.medium))
                        .foregroundStyle(palette.foreground)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if isRecommended {
                        Text("Recommended")
                            .font(OMPFont.micro.weight(.semibold))
                            .foregroundStyle(palette.green)
                            .fixedSize()
                    }
                }
                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(OMPFont.meta)
                        .foregroundStyle(palette.muted)
                }
                if let preview, !preview.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(preview)
                            .font(OMPFont.monoMicro)
                            .foregroundStyle(palette.foreground)
                            .padding(OMPSpace.sm)
                    }
                    .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: OMPRadius.sm))
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, OMPSpace.md)
            .padding(.vertical, density.rowVerticalPadding + OMPSpace.xs)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(palette.card, in: RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: OMPRadius.lg, style: .continuous)
                    .stroke(isRecommended ? palette.green.opacity(0.6) : palette.borderStrong, lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isChecked ? .isSelected : [])
        .disabled(isSubmitting || isUnavailable || !store.canPerformMutatingActions)
        .opacity(isUnavailable ? 0.5 : 1)
        .accessibilityHint(isUnavailable ? "Not available" : "Sends this choice")
    }

    // MARK: - Confirm

    @ViewBuilder
    private var confirmBody: some View {
        VStack(alignment: .leading, spacing: density.cardPadding) {
            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(OMPFont.body)
                    .foregroundStyle(palette.foreground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: OMPSpace.sm) { confirmButtons }
                VStack(spacing: OMPSpace.sm) { confirmButtons }
            }
        }
    }

    @ViewBuilder
    private var confirmButtons: some View {
        Button {
            Task { await sendAnswer(["confirmed": true], successHaptic: .success) }
        } label: {
            primaryActionLabel("Yes", systemImage: "checkmark")
        }
        .buttonStyle(.plain)
        .disabled(isSubmitting || !store.canPerformMutatingActions)
        .accessibilityLabel("Yes, approve")

        Button {
            Task { await sendAnswer(["confirmed": false], successHaptic: .warning) }
        } label: {
            secondaryActionLabel("No", systemImage: "xmark")
        }
        .buttonStyle(.plain)
        .disabled(isSubmitting || !store.canPerformMutatingActions)
        .accessibilityLabel("No, deny")
    }

    // MARK: - Input

    @ViewBuilder
    private var inputBody: some View {
        VStack(alignment: .leading, spacing: density.cardPadding) {
            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Group {
                if request.secret == true {
                    SecureField(request.placeholder ?? "Enter secret value…", text: $textAnswer)
                } else {
                    TextField(request.placeholder ?? "Your answer…", text: $textAnswer)
                }
            }
            .font(OMPFont.body)
            .padding(.horizontal, OMPSpace.md)
            .frame(minHeight: 44)
            .background(fieldBackground())
            .submitLabel(.send)
            .onSubmit {
                Task { await sendAnswer(["value": textAnswer]) }
            }

            Button {
                Task { await sendAnswer(["value": textAnswer]) }
            } label: {
                primaryActionLabel("Submit Answer")
            }
            .buttonStyle(.plain)
            .disabled(isSubmitting || !store.canPerformMutatingActions)
        }
    }

    // MARK: - Editor

    @ViewBuilder
    private var editorBody: some View {
        VStack(alignment: .leading, spacing: density.cardPadding) {
            if let message = request.message, !message.isEmpty {
                Text(message)
                    .font(OMPFont.meta)
                    .foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            TextEditor(text: $textAnswer)
                .font(OMPFont.mono)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 110, maxHeight: 200)
                .padding(OMPSpace.xs)
                .background(fieldBackground())
                .accessibilityLabel(request.title ?? "Text")

            Button {
                Task { await sendAnswer(["value": textAnswer]) }
            } label: {
                primaryActionLabel("Submit Text")
            }
            .buttonStyle(.plain)
            .disabled(isSubmitting || !store.canPerformMutatingActions)
        }
    }

    // MARK: - Transport

    private func sendAnswer(_ fields: [String: Any], successHaptic: HapticKind = .success) async {
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }
        do {
            if try await store.answerRequest(request.id, in: session.id, with: fields) {
                store.notificationManager.triggerHaptic(successHaptic)
            }
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }

    private func cancelRequest() async {
        await sendAnswer(["cancelled": true], successHaptic: .lightTap)
    }
}

// MARK: - Custom Terminal Panel (`companion/omp/hosts/custom-ui.mjs`)

public struct CustomTerminalPanelView: View {
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let sessionId: String
    public let request: UIRequest
    public var compactEmbedded: Bool = true

    @State private var fontSize: CGFloat = 12
    @State private var baseFontSize: CGFloat = 12
    @State private var ctrlArmed: Bool = false
    @State private var altArmed: Bool = false
    @State private var bufferedInput: String = ""
    @State private var lastSentDimensions: String = ""
    @State private var isSending: Bool = false
    @State private var panelError: String?

    public init(store: AppStore, sessionId: String, request: UIRequest, compactEmbedded: Bool = true) {
        self.store = store
        self.sessionId = sessionId
        self.request = request
        self.compactEmbedded = compactEmbedded
    }

    private var lines: [String] {
        request.lines ?? []
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let panelError {
                Text(panelError)
                    .font(.caption2)
                    .foregroundStyle(palette.red)
            }

            GeometryReader { geo in
                let cols = max(20, min(300, Int(floor((geo.size.width - 16) / max(5.5, fontSize * 0.62)))))
                let rows = max(5, min(100, Int(floor((geo.size.height - 16) / max(12, fontSize * 1.35)))))

                ScrollView([.vertical, .horizontal], showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 0) {
                        if lines.isEmpty {
                            Text("Waiting for panel render…")
                                .font(.system(size: fontSize, design: .monospaced))
                                .foregroundStyle(palette.muted)
                        } else {
                            ForEach(Array(lines.enumerated()), id: \.offset) { _, row in
                                Text(
                                    SGRParser.attributedLine(
                                        row.isEmpty ? " " : row,
                                        defaultForeground: palette.foreground,
                                        defaultBackground: palette.codeBackground,
                                        font: .system(size: fontSize, design: .monospaced)
                                    )
                                )
                                .fixedSize(horizontal: true, vertical: false)
                            }
                        }
                    }
                    .padding(8)
                    .frame(minWidth: geo.size.width, alignment: .leading)
                }
                .background(palette.codeBackground, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(palette.borderStrong, lineWidth: 1))
                .gesture(
                    MagnifyGesture()
                        .onChanged { val in
                            fontSize = min(24, max(8, baseFontSize * val.magnification))
                        }
                        .onEnded { _ in
                            baseFontSize = fontSize
                            let nextCols = max(20, min(300, Int(floor((geo.size.width - 16) / max(5.5, fontSize * 0.62)))))
                            let nextRows = max(5, min(100, Int(floor((geo.size.height - 16) / max(12, fontSize * 1.35)))))
                            Task { await sendResizeIfNeeded(columns: nextCols, rows: nextRows) }
                        }
                )
                .task(id: "\(request.id):\(cols)x\(rows)") {
                    try? await Task.sleep(nanoseconds: 180_000_000)
                    guard !Task.isCancelled else { return }
                    await sendResizeIfNeeded(columns: cols, rows: rows)
                }
            }
            .frame(height: compactEmbedded ? 260 : 420)
            .accessibilityLabel("Interactive terminal panel")

            // Mobile Terminal Accessory Strip
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    terminalKeyChip("Esc") { Task { await sendRawKeys(["\u{1B}"]) } }
                    terminalKeyChip("Tab") { Task { await sendRawKeys(["\t"]) } }
                    terminalToggleChip("Ctrl", active: $ctrlArmed)
                    terminalToggleChip("Alt", active: $altArmed)
                    terminalKeyChip("↑", a11y: "Up arrow") { Task { await sendRawKeys(["\u{1B}[A"]) } }
                    terminalKeyChip("↓", a11y: "Down arrow") { Task { await sendRawKeys(["\u{1B}[B"]) } }
                    terminalKeyChip("←", a11y: "Left arrow") { Task { await sendRawKeys(["\u{1B}[D"]) } }
                    terminalKeyChip("→", a11y: "Right arrow") { Task { await sendRawKeys(["\u{1B}[C"]) } }
                    terminalKeyChip("Enter") { Task { await sendRawKeys(["\r"]) } }
                    terminalKeyChip("Ctrl+C", tint: palette.red) { Task { await sendRawKeys(["\u{03}"]) } }
                    terminalKeyChip("Ctrl+D") { Task { await sendRawKeys(["\u{04}"]) } }
                    terminalKeyChip("Ctrl+Z") { Task { await sendRawKeys(["\u{1A}"]) } }
                    #if canImport(UIKit)
                    terminalKeyChip("Paste") {
                        if let text = UIPasteboard.general.string, !text.isEmpty {
                            let clipped = String(text.prefix(19_000))
                            Task { await sendRawKeys(["\u{1B}[200~\(clipped)\u{1B}[201~"]) }
                        }
                    }
                    #endif
                }
            }

            HStack(spacing: 8) {
                TextField("Type text or command…", text: $bufferedInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.callout.monospaced())
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit {
                        Task { await sendBufferedText(appendEnter: true) }
                    }

                Button("Type") {
                    Task { await sendBufferedText(appendEnter: false) }
                }
                .buttonStyle(.bordered)
                .disabled(bufferedInput.isEmpty || isSending || !store.canPerformMutatingActions)
                .minTouchTarget()

                Button("Send ↵") {
                    Task { await sendBufferedText(appendEnter: true) }
                }
                .buttonStyle(.borderedProminent)
                .tint(palette.accent)
                .disabled(isSending || !store.canPerformMutatingActions)
                .minTouchTarget()
            }
        }
    }

    @ViewBuilder
    private func terminalKeyChip(_ title: String, a11y: String? = nil, tint: Color? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(OMPFont.mono.weight(.semibold))
                .foregroundStyle(tint ?? palette.foreground)
                .padding(.horizontal, OMPSpace.md)
                .frame(minWidth: 44, minHeight: 36)
                .background(palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
                .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(palette.border, lineWidth: 1))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!store.canPerformMutatingActions)
        .accessibilityLabel(a11y ?? title)
    }

    @ViewBuilder
    private func terminalToggleChip(_ title: String, active: Binding<Bool>) -> some View {
        Button {
            active.wrappedValue.toggle()
            store.notificationManager.triggerHaptic(.selection)
        } label: {
            Text(title)
                .font(OMPFont.mono.weight(.semibold))
                .foregroundStyle(active.wrappedValue ? palette.accent : palette.foreground)
                .padding(.horizontal, OMPSpace.md)
                .frame(minWidth: 44, minHeight: 36)
                .background(active.wrappedValue ? palette.accentSoft : palette.raised, in: RoundedRectangle(cornerRadius: OMPRadius.md))
                .overlay(RoundedRectangle(cornerRadius: OMPRadius.md).stroke(active.wrappedValue ? palette.accentLine : palette.border, lineWidth: 1))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active.wrappedValue ? .isSelected : [])
    }

    private func sendBufferedText(appendEnter: Bool) async {
        var keys: [String] = []
        let text = bufferedInput
        bufferedInput = ""

        if !text.isEmpty {
            if ctrlArmed, let first = text.lowercased().first, let ascii = first.asciiValue, ascii >= 97, ascii <= 122 {
                let ctrlChar = String(UnicodeScalar(ascii & 31))
                keys.append(altArmed ? "\u{1B}\(ctrlChar)" : ctrlChar)
                let rem = String(text.dropFirst())
                if !rem.isEmpty { keys.append(rem) }
                ctrlArmed = false
                altArmed = false
            } else if altArmed {
                keys.append("\u{1B}\(text)")
                altArmed = false
            } else {
                keys.append(text)
            }
        }
        if appendEnter {
            keys.append("\r")
        }
        guard !keys.isEmpty else { return }
        await sendRawKeys(keys)
    }

    private func sendRawKeys(_ keys: [String]) async {
        guard let client = store.activeClient else { return }
        isSending = true
        panelError = nil
        defer { isSending = false }
        var effective = keys
        if ctrlArmed && effective.count == 1 && effective[0].count == 1,
           let scalar = effective[0].lowercased().unicodeScalars.first,
           scalar.value >= 97 && scalar.value <= 122 {
            effective = [String(UnicodeScalar(scalar.value & 31)!)]
            ctrlArmed = false
        }
        if altArmed && effective.count == 1 {
            effective = ["\u{1B}" + effective[0]]
            altArmed = false
        }
        do {
            let updated = try await client.sendCustomPanelInput(sessionId: sessionId, requestId: request.id, input: effective)
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.lightTap)
        } catch {
            panelError = error.localizedDescription
        }
    }

    private func sendResizeIfNeeded(columns: Int, rows: Int) async {
        let key = "\(columns)x\(rows)"
        guard key != lastSentDimensions, let client = store.activeClient else { return }
        lastSentDimensions = key
        do {
            let updated = try await client.resizeCustomPanel(sessionId: sessionId, requestId: request.id, columns: columns, rows: rows)
            store.integrateSession(updated, from: client)
        } catch {
            lastSentDimensions = ""
        }
    }
}

// MARK: - Plan Review & Approval Sheet (`companion/omp/hosts/plan-host.mjs`)

public struct PlanReviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.ompPalette) private var palette
    @Bindable var store: AppStore
    public let session: SessionSummary

    @State private var proposal: PlanProposal?
    @State private var isLoading = false
    @State private var selectedAction: PlanApprovalAction = .preserve
    @State private var feedback: String = ""
    @State private var savePath: String = ""
    @State private var executionModel: String = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    public enum PlanApprovalAction: String, CaseIterable, Identifiable {
        case preserve
        case fresh
        case compact
        case refine
        case save

        public var id: String { rawValue }

        public var title: String {
            switch self {
            case .preserve: return "Keep Context"
            case .fresh: return "Fresh Context"
            case .compact: return "Compact & Execute"
            case .refine: return "Request Refinement"
            case .save: return "Save & Quit"
            }
        }

        public var subtitle: String {
            switch self {
            case .preserve: return "Implement with the current conversation intact."
            case .fresh: return "Start a clean execution context with this plan."
            case .compact: return "Compact prior history before executing the plan."
            case .refine: return "Stay in plan mode and revise based on feedback."
            case .save: return "Write the plan to disk and reset into a fresh session."
            }
        }
    }

    public init(store: AppStore, session: SessionSummary) {
        self.store = store
        self.session = session
        self._proposal = State(initialValue: session._planReview)
    }

    private var activeProposal: PlanProposal? {
        session._planReview ?? proposal
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(palette.red)
                            .ompCard(palette)
                    }

                    if isLoading && activeProposal == nil {
                        SkeletonListPlaceholder(count: 3)
                    } else if let plan = activeProposal {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(plan.title ?? "Native Plan Proposal")
                                .font(.headline)
                                .foregroundStyle(palette.foreground)
                            if let path = plan.resolvedFilePath, !path.isEmpty {
                                Text(path)
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(palette.muted)
                            }
                        }

                        MarkdownView(text: plan.markdownContent)
                            .ompCard(palette)

                        VStack(alignment: .leading, spacing: 10) {
                            Text("Decision")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(palette.muted)

                            ForEach(PlanApprovalAction.allCases) { act in
                                Button {
                                    selectedAction = act
                                    store.notificationManager.triggerHaptic(.selection)
                                } label: {
                                    HStack(alignment: .top, spacing: 10) {
                                        Image(systemName: selectedAction == act ? "largecircle.fill.circle" : "circle")
                                            .foregroundStyle(selectedAction == act ? palette.accent : palette.muted)
                                            .accessibilityHidden(true)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(act.title)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(palette.foreground)
                                            Text(act.subtitle)
                                                .font(.caption)
                                                .foregroundStyle(palette.muted)
                                        }
                                        Spacer()
                                    }
                                    .padding(10)
                                    .background(selectedAction == act ? palette.accentSoft : palette.raised, in: RoundedRectangle(cornerRadius: 10))
                                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(selectedAction == act ? palette.accentLine : palette.border, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(selectedAction == act ? .isSelected : [])
                            }

                            if selectedAction == .refine {
                                TextField("Describe what to change in this plan…", text: $feedback, axis: .vertical)
                                    .lineLimit(3...6)
                                    .textFieldStyle(.roundedBorder)
                            } else if selectedAction == .save {
                                TextField("Optional save path on host…", text: $savePath)
                                    .font(.callout.monospaced())
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                    .textFieldStyle(.roundedBorder)
                            } else if !store.availableModels.isEmpty {
                                Picker("Execution Model", selection: $executionModel) {
                                    Text("Keep OMP Default").tag("")
                                    ForEach(store.availableModels) { m in
                                        Text(m.name).tag(m.selector)
                                    }
                                }
                                .pickerStyle(.menu)
                            }
                        }
                        .ompCard(palette)
                    } else {
                        OMPEmptyStateView(
                            systemImage: "doc.plaintext",
                            title: String(localized: "No Plan Proposal Pending", bundle: .main),
                            message: String(localized: "When OMP finishes drafting a plan in Plan Mode, it appears here for review and approval.", bundle: .main)
                        )
                    }
                }
                .padding()
            }
            .background(palette.background)
            .navigationTitle("Review Plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
                if activeProposal != nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(isSubmitting ? "Sending…" : "Confirm") {
                            Task { await submitDecision() }
                        }
                        .disabled(isSubmitting || !store.canPerformMutatingActions || (selectedAction == .refine && feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                    }
                }
            }
            .task {
                await fetchProposalIfNeeded()
            }
        }
    }

    private func fetchProposalIfNeeded() async {
        guard activeProposal == nil, let client = store.activeClient else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            proposal = try await client.reviewPlan(sessionId: session.id)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitDecision() async {
        guard let plan = activeProposal, let client = store.activeClient else { return }
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }
        do {
            let cleanFeedback = selectedAction == .refine ? feedback.trimmingCharacters(in: .whitespacesAndNewlines) : nil
            let cleanSavePath = selectedAction == .save ? savePath.trimmingCharacters(in: .whitespacesAndNewlines) : nil
            let execModel = (selectedAction != .refine && selectedAction != .save && !executionModel.isEmpty) ? executionModel : nil
            let updated = try await client.approvePlan(
                sessionId: session.id,
                proposalId: plan.id,
                action: selectedAction.rawValue,
                feedback: cleanFeedback,
                executionModel: execModel,
                savePath: cleanSavePath?.isEmpty == true ? nil : cleanSavePath
            )
            store.integrateSession(updated, from: client)
            store.notificationManager.triggerHaptic(.success)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
            store.notificationManager.triggerHaptic(.error)
        }
    }
}
