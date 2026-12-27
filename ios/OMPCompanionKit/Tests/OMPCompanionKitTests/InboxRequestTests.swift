import XCTest
@testable import OMPCompanionKit

/// What a Needs you row says and offers, and what its buttons and the composer send as an answer.
final class InboxRequestTests: XCTestCase {
    // MARK: - Wording and buttons per state

    func testQuestionRowAsksTheQuestionItself() {
        let row = DashboardRequest(item(session: session(asking: singleChoice())))
        XCTAssertEqual(row.title, "Which database?")
        XCTAssertEqual(row.detail, "Fix login, Atlas API")
        XCTAssertEqual(row.actions, [.choose("Postgres"), .choose("SQLite"), .typeAnswer])
    }

    func testPlanRow() {
        let row = DashboardRequest(item(needsReview: true))
        XCTAssertEqual(row.title, "Fix login has a plan to review")
        XCTAssertEqual(row.detail, "Atlas API")
        XCTAssertEqual(row.actions, [.reviewPlan])
    }

    func testErrorRowNamesTheReason() {
        let failed = SessionSummary(id: "s1", title: "Fix login", cwd: "", status: .error, error: "Rate limit reached\n")
        let row = DashboardRequest(item(status: .error, session: failed))
        XCTAssertEqual(row.title, "Fix login stopped with an error")
        XCTAssertEqual(row.detail, "Atlas API: Rate limit reached")
        XCTAssertEqual(row.actions, [.retry, .open])

        let silent = SessionSummary(id: "s1", title: "Fix login", cwd: "", status: .error)
        XCTAssertEqual(DashboardRequest(item(status: .error, session: silent)).detail, "Atlas API")
    }

    func testReviewAndActivityRows() {
        let review = DashboardRequest(item(status: .review))
        XCTAssertEqual(review.title, "Fix login is ready for review")
        XCTAssertEqual(review.detail, "Atlas API")
        XCTAssertEqual(review.actions, [.review, .markDone])

        let activity = DashboardRequest(item(status: .paused))
        XCTAssertEqual(activity.title, "Fix login has new activity")
        XCTAssertEqual(activity.detail, "Atlas API")
        XCTAssertEqual(activity.actions, [.open])
    }

    /// A session can fail while it also asks something: the question is what the user can act on.
    func testQuestionComesBeforeError() {
        let row = DashboardRequest(item(needsReview: true, status: .error, session: session(asking: singleChoice())))
        XCTAssertTrue(row.isQuestion)
    }

    /// Yes and No are offered in the row, so it must say everything that is being approved.
    func testConfirmRowShowsTitleAndMessage() {
        let confirm = UIRequest(id: "r1", method: "confirm", title: "Run this command?", message: "rm -rf build")
        let row = DashboardRequest(item(session: session(asking: confirm)))
        XCTAssertEqual(row.title, "Run this command?\nrm -rf build")
        XCTAssertEqual(row.actions, [.confirm(true), .confirm(false)])
    }

    // MARK: - Which questions are answered in the row

    func testOptionsThatCannotBeChosenAreNotOffered() {
        var question = AskQuestion(id: "q1", question: "Where?", options: ["A", "B", "C", "D", "E"].map { AskOption(label: $0) })
        XCTAssertEqual(ask(question).inlineAnswer, .openSession, "five options do not fit a row")
        question.options[1].disabled = true
        XCTAssertEqual(ask(question).inlineAnswer, .choices(["A", "C", "D", "E"], other: true))

        let select = UIRequest(id: "r1", method: "select", title: "Provider", options: ["One", "Two", "Three"], disabled: [0])
        XCTAssertEqual(select.inlineAnswer, .choices(["Two", "Three"], other: false))
    }

    func testOtherAnswerNeedsFreeText() {
        var question = singleQuestion()
        question.noOther = true
        XCTAssertEqual(ask(question).inlineAnswer, .choices(["Postgres", "SQLite"], other: false))
        XCTAssertFalse(ask(question).takesTypedAnswer)
    }

    func testOtherKindsOpenTheSession() {
        var multi = singleQuestion()
        multi.multi = true
        var field = singleQuestion()
        field.text = AskTextField()
        let requests = [
            ask(multi),
            ask(field),
            UIRequest(id: "r1", method: "ask", title: "2 questions", questions: [singleQuestion("q1"), singleQuestion("q2")]),
            UIRequest(id: "r1", method: "input", title: "API key", secret: true),
            UIRequest(id: "r1", method: "editor", title: "Edit the message"),
            UIRequest(id: "r1", method: "custom", title: "Panel"),
            UIRequest(id: "r1", method: "select", title: "Nothing to pick", options: [])
        ]
        for request in requests {
            XCTAssertEqual(request.inlineAnswer, .openSession, request.title ?? "")
            XCTAssertFalse(request.takesTypedAnswer, request.title ?? "")
            XCTAssertEqual(DashboardRequest(item(session: session(asking: request))).actions, [.answer])
        }
    }

    // MARK: - Answers

    func testAnswerPayloads() throws {
        XCTAssertEqual(try json(singleChoice().answer(choosing: "Postgres")), #"{"answers":[{"id":"q1","selectedOptions":["Postgres"]}]}"#)
        XCTAssertEqual(
            try json(singleChoice().answer(typing: "MySQL")),
            #"{"answers":[{"customInput":"MySQL","id":"q1","selectedOptions":[]}]}"#
        )
        XCTAssertEqual(try json(singleChoice().answerSkipping()), #"{"answers":[{"id":"q1","selectedOptions":[]}]}"#)
        let select = UIRequest(id: "r1", method: "select", title: "Provider", options: ["One"])
        XCTAssertEqual(try json(select.answer(choosing: "One")), #"{"value":"One"}"#)
    }

    /// The composer must answer the question that takes text, not whichever came first.
    func testComposerAnswersTheFirstQuestionThatTakesText() {
        let confirm = UIRequest(id: "r1", method: "confirm", title: "Sure?")
        var typed = singleChoice()
        typed.id = "r2"
        XCTAssertEqual(session(asking: confirm, typed).composerRequest?.id, "r2")
        XCTAssertNil(session(asking: confirm).composerRequest)
    }

    // MARK: - Retry

    func testResendTextSendsStoredPdfsAsReferences() {
        let stored = MessagePdf(id: "p", name: "spec.pdf", pages: 2, bytes: nil, path: "C:\\pdfs\\spec.pdf")
        let resent = TranscriptMessage(id: "m", role: .user, text: "PDF attached", pdfs: [stored]).resendText
        XCTAssertEqual(resent?.hasPrefix("Attached PDF: spec.pdf"), true, "the stand-in text is not sent as the prompt")

        let unstored = MessagePdf(id: "p", name: "spec.pdf", pages: 2, bytes: nil, path: nil)
        XCTAssertNil(TranscriptMessage(id: "m", role: .user, text: "Read it", pdfs: [unstored]).resendText)
    }

    // MARK: - New session defaults

    func testLastUsedEngineWinsOverSettings() throws {
        let claude = try prefs(ClaudeStatus.Prefs.self, #"{"defaultEngine":"claude","model":"opus"}"#)
        let last = NewSessionDefaults(lastEngine: "omp", claude: claude, agy: nil, codex: nil)
        XCTAssertEqual(last.engine, "omp")
        XCTAssertNil(last.model)

        let first = NewSessionDefaults(lastEngine: "", claude: claude, agy: nil, codex: nil)
        XCTAssertEqual(first.engine, ClaudeCode.engine)
        XCTAssertEqual(first.model, "opus")
    }

    func testEngineModelFallsBackWhenSettingsNameNone() throws {
        let empty = try prefs(ClaudeStatus.Prefs.self, #"{"model":""}"#)
        XCTAssertEqual(NewSessionDefaults(lastEngine: ClaudeCode.engine, claude: empty, agy: nil, codex: nil).model, NewSessionDefaults.fallbackClaudeModel)
        XCTAssertEqual(NewSessionDefaults(lastEngine: AntigravityCLI.engine, claude: nil, agy: nil, codex: nil).model, NewSessionDefaults.fallbackAgyModel)
        XCTAssertNil(NewSessionDefaults(lastEngine: CodexCLI.engine, claude: nil, agy: nil, codex: nil).model)
        XCTAssertEqual(NewSessionDefaults(lastEngine: "", claude: nil, agy: nil, codex: nil).engine, "omp")
    }

    func testTypedLiveStartsACallOnlyOnOmp() {
        XCTAssertEqual(NewSessionMode.forTyped(" /LIVE ", engine: "omp"), .liveHere)
        XCTAssertEqual(NewSessionMode.forTyped("/live", engine: ClaudeCode.engine), .prompt)
        XCTAssertEqual(NewSessionMode.forTyped("/live", engine: "omp", hasAttachments: true), .prompt)
        XCTAssertEqual(NewSessionMode.forTyped("Fix the /live command", engine: "omp"), .prompt)
    }

    // MARK: - Fixtures

    private func singleQuestion(_ id: String = "q1") -> AskQuestion {
        AskQuestion(id: id, question: "Which database?", options: [AskOption(label: "Postgres"), AskOption(label: "SQLite")])
    }

    private func ask(_ question: AskQuestion) -> UIRequest {
        UIRequest(id: "r1", method: "ask", title: question.question, questions: [question])
    }

    private func singleChoice() -> UIRequest { ask(singleQuestion()) }

    private func session(asking requests: UIRequest...) -> SessionSummary {
        SessionSummary(id: "s1", title: "Fix login", cwd: "", status: .running, uiRequests: requests)
    }

    private func json(_ fields: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: fields, options: .sortedKeys), as: UTF8.self)
    }

    private func prefs<Prefs: Decodable>(_ type: Prefs.Type, _ body: String) throws -> Prefs {
        try JSONDecoder().decode(type, from: Data(body.utf8))
    }

    private func item(needsReview: Bool = false, status: SessionStatus = .running, session: SessionSummary? = nil) -> DashboardItem {
        DashboardItem(
            rowID: "s1",
            key: "s1",
            title: "Fix login",
            cwd: "C:\\atlas",
            normCwd: "c:\\atlas",
            folder: "Atlas API",
            color: "",
            hiddenWs: false,
            isPanel: true,
            isWorking: false,
            needsReview: needsReview,
            isReviewish: true,
            isUnseen: false,
            needsYou: true,
            isPinned: false,
            isArchived: false,
            updatedAt: "",
            sortTime: 0,
            status: status,
            taskText: nil,
            modelLabel: nil,
            branch: nil,
            isolated: false,
            forkTip: nil,
            overlaps: [],
            workDuration: nil,
            preview: nil,
            session: session,
            nativeSummary: nil
        )
    }
}
