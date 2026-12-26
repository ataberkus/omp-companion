import Foundation

/// The terminal also sends its own id as sessionID when no panel session exists.
struct NotificationTarget: Equatable, Sendable {
    let hostID: UUID
    let sessionID: String?
    let file: String?
    let engine: String?
    let nativeID: String?
    let action: LockScreenAction?
    let requestID: String?
    let notificationNonce: String?

    var isTerminal: Bool { file != nil || nativeID != nil }

    init?(_ info: [AnyHashable: Any], action: LockScreenAction? = nil) {
        func string(_ key: String) -> String? {
            guard let value = info[key] as? String, !value.isEmpty else { return nil }
            return value
        }
        guard let raw = string("hostID"), let host = UUID(uuidString: raw) else { return nil }
        hostID = host
        sessionID = string("sessionID")
        self.action = action
        requestID = string("requestID")
        notificationNonce = string("notificationNonce")
        file = string("file")
        if let id = string("claudeSessionId") {
            engine = "claude"
            nativeID = id
        } else if let id = string("codexThreadId") {
            engine = "codex"
            nativeID = id
        } else if let id = string("agySessionId") {
            engine = "agy"
            nativeID = id
        } else {
            engine = string("engine")
            nativeID = nil
        }
        guard sessionID != nil || isTerminal else { return nil }
    }

    func historyItem(in sessions: [NativeSessionSummary]) -> NativeSessionSummary? {
        if let file, let item = sessions.first(where: { $0.file == file }) { return item }
        guard let nativeID, let engine else { return nil }
        return sessions.first { $0.engine == engine && $0.sessionUUID?.lowercased() == nativeID.lowercased() }
    }
}
