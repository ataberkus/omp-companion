import XCTest
@testable import OMPCompanionKit

final class SessionToolsTests: XCTestCase {
    func testTurnSelectionAndExplicitConflictConfirmation() throws {
        let turn = try JSONDecoder().decode(TurnSnapshot.self, from: Data(#"""
        {"id":"turn","at":"2026-01-01T00:00:00Z","files":[
            {"path":"a","conflict":true,"undone":false},
            {"path":"b","conflict":false,"undone":true},
            {"path":"c","conflict":false,"undone":false}],"excluded":[".env"]}
        """#.utf8))
        XCTAssertEqual(turn.paths(undo: true), ["a", "c"])
        XCTAssertEqual(turn.paths(undo: false), ["b"])
        var request = TurnChange(turn: turn.id, undo: true, paths: ["a"])
        XCTAssertNil(request.payload(sessionID: "s")["force"])
        request.conflicts = ["a"]
        XCTAssertNil(request.payload(sessionID: "s")["force"])
        request.confirmation = "fresh"
        let payload = request.payload(sessionID: "s")
        XCTAssertEqual(payload["confirmation"] as? String, "fresh")
        XCTAssertEqual(payload["force"] as? Bool, true)
        XCTAssertEqual(payload["paths"] as? [String], ["a"])
    }

    func testSetupAndPullRequestStatus() throws {
        let session = try JSONDecoder().decode(SessionSummary.self, from: Data(#"""
        {"id":"session","setup":{"status":"failed","portStart":6100,"portEnd":6102,"error":"Setup failed"},
         "pr":{"number":22,"state":"OPEN","reviewDecision":"APPROVED","checks":[{"name":"build","status":"FAILURE"}]}}
        """#.utf8))
        XCTAssertEqual(session.setup?.portStart, 6100)
        XCTAssertEqual(session.setup?.status, "failed")
        XCTAssertEqual(session.pr?.summary, "OPEN · APPROVED · 1 FAILURE")
        let recipe = try JSONDecoder().decode(SetupConfig.self, from: Data(#"""
        {"source":"repository","command":"npm ci","files":[".env"],"portStart":6100,"portEnd":6200,"ports":3}
        """#.utf8))
        XCTAssertEqual(recipe.source, "repository")
        XCTAssertEqual(recipe.approvedPayload(path: "/project")["approved"] as? Bool, true)
    }

    func testSearchTargetsAndWindowPagination() throws {
        let search = try JSONDecoder().decode(MessageMatches.self, from: Data(#"""
        {"progress":{"done":4,"total":7,"damaged":0},"hasMore":false,"results":[
          {"sessionId":"s","title":"Panel","messageId":"m","index":8,"role":"assistant","snippet":"text"},
          {"file":"agy:a","title":"Terminal","messageId":"t","index":1,"role":"user","snippet":"text"}]}
        """#.utf8))
        XCTAssertEqual(search.progress.total, 7)
        XCTAssertEqual(search.results.first?.sessionId, "s")
        let history = try XCTUnwrap(search.results.last)
        XCTAssertEqual(history.pageQuery(direction: "around", anchor: history.messageId).last?.value, "agy:a")
        func page(_ ids: [String]) -> MessageWindow {
            MessageWindow(messages: ids.map { TranscriptMessage(id: $0, role: .assistant, text: $0) },
                          hasMore: false, hasNewer: false, historyIncomplete: false)
        }
        let previous = try JSONDecoder().decode(MessageWindow.self, from: Data(#"{"messages":[{"id":"a"},{"id":"b"}],"hasMore":false}"#.utf8))
        XCTAssertNil(previous.hasNewer)
        var window = page(["b", "c"])
        window.insert(previous, before: true)
        window.insert(page(["c", "d"]), before: false)
        XCTAssertEqual(window.messages.map(\.id), ["a", "b", "c", "d"])
    }
}
