import Foundation
import UserNotifications

struct NotificationGrant: Codable, Hashable, Sendable {
    let category: String
    let nonce: String
    let expires: Double
}

enum LockScreenAction: Equatable, Sendable {
    case approve
    case approvePlan
    case reply(String)

    static var categories: Set<UNNotificationCategory> {
        let options: UNNotificationActionOptions = [.authenticationRequired, .foreground]
        let approve = UNNotificationAction(identifier: "OMP_APPROVE", title: "Approve", options: options)
        let plan = UNNotificationAction(identifier: "OMP_APPROVE_PLAN", title: "Approve plan", options: options)
        let reply = UNTextInputNotificationAction(identifier: "OMP_ANSWER", title: "Reply", options: options,
                                                  textInputButtonTitle: "Send", textInputPlaceholder: "Your answer")
        return [
            UNNotificationCategory(identifier: "OMP_CONFIRM", actions: [approve], intentIdentifiers: []),
            UNNotificationCategory(identifier: "OMP_PLAN", actions: [plan], intentIdentifiers: []),
            UNNotificationCategory(identifier: "OMP_REPLY", actions: [reply], intentIdentifiers: [])
        ]
    }
}

extension NotificationTarget {
    /// Always re-read the live request. A runner may have reused its ID, even on the same host.
    func command(for session: SessionSummary, now: Date = Date()) -> [String: Any]? {
        guard !isTerminal, sessionID == session.id, let action, let requestID, let notificationNonce else { return nil }
        func valid(_ grant: NotificationGrant?, _ category: String) -> Bool {
            guard let grant else { return false }
            return grant.category == category && grant.nonce == notificationNonce &&
                grant.expires > now.timeIntervalSince1970 * 1000
        }
        if action == .approvePlan {
            guard let plan = session._planReview, plan.id == requestID, valid(plan._notification, "OMP_PLAN") else { return nil }
            return ["type": "plan_approve", "proposalId": requestID, "action": "preserve", "notificationNonce": notificationNonce]
        }
        guard let q = session.uiRequests?.first(where: { $0.id == requestID }), q.secret != true else { return nil }
        var payload: [String: Any] = ["type": "answer", "id": requestID, "notificationNonce": notificationNonce]
        switch action {
        case .approve:
            guard valid(q._notification, "OMP_CONFIRM") else { return nil }
            if q.method == "confirm" {
                payload["confirmed"] = true
            } else if q.method == "select", q.options == ["Approve", "Deny"], q.disabled?.contains(0) != true {
                payload["value"] = "Approve"
            } else { return nil }
        case .reply(let text):
            guard valid(q._notification, "OMP_REPLY"), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            if q.method == "input" {
                payload["value"] = text
            } else if q.method == "ask", let questions = q.questions, questions.count == 1,
                      let part = questions.first, part.noOther != true, part.text == nil || part.text?.type == "text" {
                let answer: [String: Any] = ["id": part.id, "selectedOptions": [String](), "customInput": text]
                payload["answers"] = [answer]
            } else { return nil }
        case .approvePlan:
            return nil
        }
        return payload
    }
}
