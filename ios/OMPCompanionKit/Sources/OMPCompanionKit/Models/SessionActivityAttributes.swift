import ActivityKit
import Foundation

/// Compiled into both OMPCompanionKit and the widget. Keep private session details off the lock screen.
struct SessionActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var status: String
    }

    let hostID: UUID
    let sessionID: String
    let started: Date
}
