import Foundation

/// How a pending question can be answered from its inbox row.
enum InlineAnswer: Equatable {
    /// One tap on an option answers. `other`: the question also takes typed text.
    case choices([String], other: Bool)
    case confirm
    /// Several questions, multi-select, text, secrets, panels and long lists need the session's full form.
    case openSession
}

extension UIRequest {
    /// More options than this do not fit a row.
    static let maxInlineChoices = 4

    /// The question itself, in words. A confirm asks with its title and message together, so both are shown before Yes or No.
    var questionText: String {
        let parts: [String?] = method == "confirm" ? [title, message] : [singleQuestion?.question ?? title ?? message]
        let text = parts
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        return text.isEmpty ? String(localized: "Waiting for answer", bundle: .main) : text
    }

    /// The question of a request that asks exactly one.
    var singleQuestion: AskQuestion? {
        guard method == "ask", let questions, questions.count == 1 else { return nil }
        return questions[0]
    }

    /// The one question that takes a single option, rather than several or a text field.
    var singleChoiceQuestion: AskQuestion? {
        guard let question = singleQuestion, question.multi != true, question.text == nil else { return nil }
        return question
    }

    /// The composer can answer this request: a single-choice question that allows free text.
    var takesTypedAnswer: Bool {
        guard let question = singleChoiceQuestion else { return false }
        return question.noOther != true
    }

    var inlineAnswer: InlineAnswer {
        let choices: [String]
        switch method {
        case "confirm":
            return .confirm
        case "select":
            let unavailable = Set(disabled ?? [])
            choices = (options ?? []).enumerated().filter { !unavailable.contains($0.offset) }.map(\.element)
        case "ask":
            choices = (singleChoiceQuestion?.options ?? []).filter { $0.disabled != true }.map(\.label)
        default:
            return .openSession
        }
        guard (1...Self.maxInlineChoices).contains(choices.count) else { return .openSession }
        return .choices(choices, other: takesTypedAnswer)
    }

    /// What the companion expects for one chosen option.
    func answer(choosing option: String) -> [String: Any] {
        guard let question = singleChoiceQuestion else { return ["value": option] }
        return ["answers": [["id": question.id, "selectedOptions": [option]] as [String: Any]]]
    }

    /// What the companion expects for a typed answer to a request that `takesTypedAnswer`.
    func answer(typing text: String) -> [String: Any] {
        ["answers": [["id": singleQuestion?.id ?? "", "selectedOptions": [String](), "customInput": text] as [String: Any]]]
    }

    /// An optional question left unanswered.
    func answerSkipping() -> [String: Any] {
        ["answers": [["id": singleQuestion?.id ?? "", "selectedOptions": [String]()] as [String: Any]]]
    }
}

extension SessionSummary {
    /// The pending question the composer answers: the first that takes typed text.
    var composerRequest: UIRequest? {
        uiRequests?.first(where: \.takesTypedAnswer)
    }
}
