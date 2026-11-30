import XCTest
@testable import OMPCompanionKit

final class ActivitySummaryTests: XCTestCase {
    private func tool(_ id: String, _ name: String, args: String = "{}", status: String = "done", files: [ToolFileDiff]? = nil) -> TranscriptMessage {
        TranscriptMessage(id: id, role: .tool, text: "", tool: ToolRecord(name: name, args: args, status: status, files: files))
    }

    func testGroupPhraseCountsStepsLikeTheWeb() {
        let messages = [
            TranscriptMessage(id: "t", role: .thinking, text: "**Plan** the change"),
            tool("r1", "read", args: #"{"path":"C:/repo/src/App.swift:10-40"}"#),
            tool("r2", "read", args: #"{"path":"C:/repo/src/App.swift"}"#),
            tool("r3", "read", args: #"{"path":"/repo/README.md"}"#),
            tool("b1", "bash", args: #"{"command":"git status\nls"}"#),
            tool("b2", "bash", args: #"{"command":"npm test"}"#, status: "error"),
            tool("e1", "edit", args: #"{"path":"/repo/src/App.swift"}"#, files: [
                ToolFileDiff(path: "/repo/src/App.swift", op: "modify", diff: "- 3|old\n+ 3|new\n+ 4|more\n  5|same"),
            ]),
        ]
        let lines = messages.map(ActivityStepLine.init(message:))
        let summary = ActivityGroupSummary(messages: messages, lines: lines, live: false)

        XCTAssertEqual(summary.phrase, "Thought, read 2 files, ran 2 commands, edited 1 file")
        XCTAssertTrue(summary.hasChanges)
        XCTAssertEqual(summary.adds, 2)
        XCTAssertEqual(summary.dels, 1)
        XCTAssertEqual(summary.failed, 1)
        XCTAssertNil(summary.current)

        XCTAssertEqual(lines[0].detail, "Plan the change")
        XCTAssertEqual(lines[1].bold, "App.swift")
        XCTAssertEqual(lines[4].code, "git status")
        XCTAssertEqual(lines[6].bucket, .edit)
        XCTAssertEqual(lines[6].bold, "App.swift")
    }

    func testLiveGroupNamesItsCurrentStep() {
        let messages = [tool("b1", "bash", args: #"{"command":"swift build"}"#, status: "running")]
        let summary = ActivityGroupSummary(messages: messages, lines: messages.map(ActivityStepLine.init(message:)), live: true)
        XCTAssertEqual(summary.phrase, "Ran a command")
        XCTAssertEqual(summary.current, "swift build")
    }

    func testOtherToolsAreNamedOnce() {
        let messages = [tool("a", "mcp_lookup"), tool("b", "mcp_lookup"), tool("c", "todo")]
        let summary = ActivityGroupSummary(messages: messages, lines: messages.map(ActivityStepLine.init(message:)), live: false)
        XCTAssertEqual(summary.phrase, "Used mcp_lookup, todo")
        XCTAssertFalse(summary.hasChanges)
    }

    func testReadRangeIsStrippedButDriveIsKept() {
        XCTAssertEqual(ActivityStepLine.stripRange("C:/repo/a.swift:10-20"), "C:/repo/a.swift")
        XCTAssertEqual(ActivityStepLine.stripRange("src/a.ts:40"), "src/a.ts")
        XCTAssertEqual(ActivityStepLine.stripRange("C:/repo/a.swift"), "C:/repo/a.swift")
    }
}
