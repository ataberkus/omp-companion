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
