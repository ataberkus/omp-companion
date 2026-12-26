import ActivityKit
import Foundation
import os

/// Follow sessions opened on this phone. An optional per-activity token lets the host end the
/// display while iOS has suspended the app. Without APNs the stale date marks unverified status.
@MainActor
final class SessionActivities {
    private typealias Live = Activity<SessionActivityAttributes>
    private var listeners: [String: Task<Void, Never>] = [:]
    private var ending = Set<String>()
    private var followedRuns: [UUID: [String: String]] = [:]
    private let logger = Logger(subsystem: "dev.omp.companion", category: "activity")

    func reconcile(host: UUID, sessions: [SessionSummary], selected: SessionSummary?, client: CompanionClient?) {
        if let old = followedRuns[host], !old.isEmpty {
            followedRuns[host] = old.filter { id, _ in
                sessions.contains { $0.id == id && $0.isWorking && $0.uiRequests?.isEmpty != false }
            }
        }
        var followed = false
        let activities = Live.activities
        let activeIDs = Set(activities.map(\.id))
        for id in Array(listeners.keys) where !activeIDs.contains(id) {
            listeners.removeValue(forKey: id)?.cancel()
        }
        ending.formIntersection(activeIDs)
        for activity in activities where activity.attributes.hostID == host {
            if ending.contains(activity.id) { continue }
            guard let row = sessions.first(where: { $0.id == activity.attributes.sessionID }),
                  row.isWorking, row.uiRequests?.isEmpty != false, row.hidden != true,
                  activity.attributes.workStartedAt == row.workStartedAt else {
                let status = sessions.first(where: { $0.id == activity.attributes.sessionID })?.status
                end(activity, status: status == .error ? "Failed" : status == .review ? "Finished" : "Stopped")
                continue
            }
            if row.id == selected?.id { followed = true }
            if let client { listen(activity, client: client) }
            if (activity.content.staleDate?.timeIntervalSinceNow ?? 0) < 90 {
                let update = content()
                Task { await activity.update(update) }
            }
        }
        guard !followed, let selected, selected.isWorking, selected.hidden != true,
              selected.uiRequests?.isEmpty != false, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        // A swipe to dismiss stays dismissed for the rest of this run.
        guard let run = selected.workStartedAt, selected.workFinishedAt == nil else { return }
        guard followedRuns[host]?[selected.id] != run else { return }
        followedRuns[host, default: [:]][selected.id] = run
        let start = SidebarLayoutHelper.parseISODate(selected.workStartedAt) ?? Date()
        let attrs = SessionActivityAttributes(hostID: host, sessionID: selected.id, started: min(start, Date()), workStartedAt: run)
        if let client, let activity = try? Live.request(attributes: attrs, content: content(), pushType: .token) {
            listen(activity, client: client)
            return
        }
        do {
            _ = try Live.request(attributes: attrs, content: content(), pushType: nil)
        } catch {
            logger.notice("Live Activity unavailable: \(error.localizedDescription, privacy: .public)")
        }
    }

    func remove(host: UUID) {
        followedRuns[host] = nil
        for activity in Live.activities where activity.attributes.hostID == host { end(activity, status: "Stopped") }
    }

    private func content() -> ActivityContent<SessionActivityAttributes.ContentState> {
        ActivityContent(state: .init(status: "Running"), staleDate: Date().addingTimeInterval(300))
    }

    private func end(_ activity: Live, status: String) {
        guard ending.insert(activity.id).inserted else { return }
        listeners.removeValue(forKey: activity.id)?.cancel()
        Task {
            await activity.end(ActivityContent(state: .init(status: status), staleDate: nil), dismissalPolicy: .immediate)
        }
    }

    private func listen(_ activity: Live, client: CompanionClient) {
        guard listeners[activity.id] == nil else { return }
        let logger = self.logger
        listeners[activity.id] = Task {
            var registered: Data?
            func register(_ token: Data) async {
                guard !Task.isCancelled, token != registered else { return }
                #if DEBUG
                let environment = "development"
                #else
                let environment = "production"
                #endif
                let hex = token.map { String(format: "%02x", $0) }.joined()
                do {
                    try await client.registerPush(token: hex, environment: environment,
                                                 hostRef: activity.attributes.hostID.uuidString, redact: true, name: nil,
                                                 activitySessionId: activity.attributes.sessionID,
                                                 activityStartedAt: activity.attributes.workStartedAt)
                    registered = token
                } catch {
                    logger.notice("Activity registration failed: \(error.localizedDescription, privacy: .public)")
                }
            }
            if let initial = activity.pushToken { await register(initial) }
            for await token in activity.pushTokenUpdates {
                guard !Task.isCancelled else { return }
                await register(token)
            }
        }
    }
}
