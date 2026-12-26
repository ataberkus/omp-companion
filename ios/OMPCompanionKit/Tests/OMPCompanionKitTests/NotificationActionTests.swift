import XCTest
import UserNotifications
@testable import OMPCompanionKit

final class NotificationActionTests: XCTestCase {
    private func target(_ action: LockScreenAction) throws -> NotificationTarget {
        try XCTUnwrap(NotificationTarget(["hostID": UUID().uuidString, "sessionID": "s",
                                          "requestID": "q", "notificationNonce": "grant"], action: action))
    }

    func testReusedOrExpiredQuestionCannotBeApproved() throws {
        let action = try target(.approve)
        let session = try JSONDecoder().decode(SessionSummary.self, from: Data(#"""
        {"id":"s","uiRequests":[{"id":"q","method":"confirm","_notification":{"category":"OMP_CONFIRM","nonce":"grant","expires":120000}}]}
        """#.utf8))
        let time = Date(timeIntervalSince1970: 30)
        XCTAssertEqual(action.command(for: session, now: time)?["confirmed"] as? Bool, true)
        XCTAssertNil(action.command(for: session, now: Date(timeIntervalSince1970: 121)))
        var replacement = session
        replacement.uiRequests?[0]._notification = NotificationGrant(category: "OMP_CONFIRM", nonce: "new", expires: 120000)
        XCTAssertNil(action.command(for: replacement, now: time))
        replacement.uiRequests = []
        XCTAssertNil(action.command(for: replacement, now: time))
    }

    func testRepliesNeedTheCurrentNonSecretInput() throws {
        let action = try target(.reply("My answer"))
        var session = try JSONDecoder().decode(SessionSummary.self, from: Data(#"""
        {"id":"s","uiRequests":[{"id":"q","method":"input","_notification":{"category":"OMP_REPLY","nonce":"grant","expires":120000}}]}
        """#.utf8))
        let time = Date(timeIntervalSince1970: 30)
        XCTAssertEqual(action.command(for: session, now: time)?["value"] as? String, "My answer")
        session.uiRequests?[0].secret = true
        XCTAssertNil(action.command(for: session, now: time))
    }

    func testEveryActionRequiresAuthenticationAndOpensTheForegroundApp() {
        let categories = LockScreenAction.categories
        XCTAssertEqual(categories.count, 3)
        for category in categories {
            XCTAssertEqual(category.actions.count, 1)
            for action in category.actions {
                XCTAssertTrue(action.options.contains(.authenticationRequired))
                XCTAssertTrue(action.options.contains(.foreground))
            }
        }
    }

    func testPlanApprovalIsBoundToTheProposal() throws {
        let action = try target(.approvePlan)
        var session = try JSONDecoder().decode(SessionSummary.self, from: Data(#"""
        {"id":"s","_planReview":{"id":"q","_notification":{"category":"OMP_PLAN","nonce":"grant","expires":120000}}}
        """#.utf8))
        let time = Date(timeIntervalSince1970: 30)
        XCTAssertEqual(action.command(for: session, now: time)?["proposalId"] as? String, "q")
        session._planReview?.id = "other"
        XCTAssertNil(action.command(for: session, now: time))
    }
}
