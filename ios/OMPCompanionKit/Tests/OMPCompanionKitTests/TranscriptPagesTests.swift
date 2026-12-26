import XCTest
@testable import OMPCompanionKit

final class TranscriptPagesTests: XCTestCase {
    func testPagesSurviveTailSlideWithoutChangingTheDeltaCursor() throws {
        let poll = try JSONDecoder().decode(StatePollResponse.self, from: Data(#"""
        {"sx":{"epoch":"e","rev":1,"order":["s"],"top":{"migration":{"done":2,"total":3,"damaged":1}},"changed":[{"id":"s"}]},
         "tx":{"session":"s","epoch":"t","rev":1,"messages":[{"id":"c"},{"id":"d"}],"hasMore":true,"historyIncomplete":true}}
        """#.utf8))
        let reducer = SyncDeltaReducer()
        let snapshot = reducer.apply(poll: poll, viewedSessionId: "s", currentSnapshot: StoreSnapshot()).snapshot
        let session = try XCTUnwrap(snapshot.sessions.first)
        XCTAssertEqual(snapshot.migration?.damaged, 1)
        XCTAssertEqual(session.hasMore, true)
        XCTAssertEqual(session.historyIncomplete, true)
        let tail = try XCTUnwrap(session.messages)
        let page = try JSONDecoder().decode(TranscriptPage.self, from: Data(#"{"messages":[{"id":"a"},{"id":"b"},{"id":"c"}],"hasMore":false}"#.utf8))
        var pages = TranscriptPages()
        pages.prepend(page, before: "outdated", tail: tail)
        XCTAssertTrue(pages.earlier.isEmpty)
        pages.prepend(page, before: "c", tail: tail)
        let update = try JSONDecoder().decode(StatePollResponse.self, from: Data(#"""
        {"tx":{"session":"s","epoch":"t","rev":2,"changed":[{"id":"e"}],"orderEdit":{"drop":1,"at":1,"del":0,"add":["e"],"n":2},"hasMore":true}}
        """#.utf8))
        let next = reducer.apply(poll: update, viewedSessionId: "s", currentSnapshot: snapshot)
        let newTail = try XCTUnwrap(next.snapshot.sessions.first?.messages)
        pages.advance(from: tail, to: newTail)
        XCTAssertEqual((pages.earlier + newTail).map(\.id), ["a", "b", "c", "d", "e"])
        XCTAssertEqual(pages.hasMore, false)
        XCTAssertEqual(reducer.transcriptCursors["s"]?.order, ["d", "e"])
        pages.advance(from: newTail, to: [])
        XCTAssertTrue(pages.earlier.isEmpty)
    }
}

extension TranscriptPagesTests {
    func testLateCommandCannotReplaceAStreamedCompletionInEitherArrivalOrder() throws {
        for streamFirst in [true, false] {
            let reducer = SyncDeltaReducer()
            let initial = try JSONDecoder().decode(StatePollResponse.self, from: Data(#"""
            {"sx":{"epoch":"e","rev":1,"order":["s"],"changed":[{"id":"s","status":"paused"}]},
             "tx":{"session":"s","epoch":"t","rev":1,"messages":[{"id":"a"}]}}
            """#.utf8))
            var snapshot = reducer.apply(poll: initial, viewedSessionId: "s", currentSnapshot: StoreSnapshot()).snapshot
            let generation = reducer.generation
            let reply = SessionSummary(id: "s", title: "Sending", cwd: "", status: .running)
            let completion = try JSONDecoder().decode(StatePollResponse.self, from: Data(#"""
            {"sx":{"epoch":"e","rev":2,"changed":[{"id":"s","status":"review"}]},
             "tx":{"session":"s","epoch":"t","rev":2,"messages":[{"id":"a"},{"id":"b"}]}}
            """#.utf8))
            if streamFirst {
                snapshot = reducer.apply(poll: completion, viewedSessionId: "s", currentSnapshot: snapshot).snapshot
            }
            let accepted = reducer.integrateSessionReply(reply, into: &snapshot, since: generation)
            XCTAssertEqual(accepted, !streamFirst)
            if !streamFirst {
                XCTAssertEqual(snapshot.sessions.first?.status, .running)
                snapshot = reducer.apply(poll: completion, viewedSessionId: "s", currentSnapshot: snapshot).snapshot
            }
            XCTAssertEqual(snapshot.sessions.first?.status, .review)
            XCTAssertEqual(snapshot.sessions.first?.messages?.map(\.id), ["a", "b"])
            XCTAssertEqual(reducer.storeToken, "e.2")
            XCTAssertEqual(reducer.sinceToken(for: "s"), "t.2")
        }
    }

    func testAnOldReadingPositionStaysSeparateFromTheMovingTailUntilItOverlaps() {
        func messages(_ range: ClosedRange<Int>) -> [TranscriptMessage] {
            range.map { TranscriptMessage(id: String($0), role: .assistant, text: String($0)) }
        }
        let old = messages(1...80)
        let tail = messages(521...600)
        let window = MessageWindow(messages: old, hasMore: false, hasNewer: true, historyIncomplete: nil)
        var pages = TranscriptPages()
        XCTAssertFalse(pages.restore(window, around: "absent", tail: tail))
        XCTAssertTrue(pages.restore(window, around: "60", tail: tail))
        XCTAssertTrue(pages.isDetached)
        let moved = messages(522...601)
        pages.advance(from: tail, to: moved)
        XCTAssertEqual(pages.visible(tail: moved).map(\.id), old.map(\.id))
        let more = MessageWindow(messages: messages(81...545), hasMore: true, hasNewer: true, historyIncomplete: nil)
        pages.append(more, after: "80", tail: moved)
        XCTAssertFalse(pages.isDetached)
        XCTAssertEqual(pages.visible(tail: moved).map(\.id), messages(1...601).map(\.id))
        XCTAssertEqual(pages.hasMore, false)
    }
}

extension TranscriptPagesTests {
    func testRecoveredPrefixReopensPagingWithoutReplacingTheVisibleTail() {
        let tail = [TranscriptMessage(id: "last", role: .assistant, text: "Last")]
        let first = TranscriptMessage(id: "old", role: .user, text: "First in the old tail")
        var pages = TranscriptPages()
        pages.prepend(TranscriptPage(messages: [first], hasMore: false, historyIncomplete: true),
                      before: "last", tail: tail)
        XCTAssertEqual(pages.hasMore, false)
        pages.reconcileHistory(incomplete: nil)
        XCTAssertTrue(pages.incomplete)
        pages.reconcileHistory(incomplete: false)
        XCTAssertFalse(pages.incomplete)
        XCTAssertNil(pages.hasMore)
        XCTAssertEqual(pages.visible(tail: tail).map(\.id), ["old", "last"])
        let restored = TranscriptMessage(id: "restored", role: .user, text: "Earlier")
        pages.prepend(TranscriptPage(messages: [restored], hasMore: false, historyIncomplete: false),
                      before: "old", tail: tail)
        pages.reconcileHistory(incomplete: false)
        XCTAssertEqual(pages.hasMore, false)
        XCTAssertEqual(pages.visible(tail: tail).map(\.id), ["restored", "old", "last"])
    }
}
