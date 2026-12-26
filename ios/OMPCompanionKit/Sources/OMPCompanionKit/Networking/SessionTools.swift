import Foundation

struct TurnSnapshot: Decodable, Identifiable, Sendable {
    struct File: Decodable, Sendable {
        let path: String
        let undone: Bool
        let conflict: Bool
    }

    let id: String
    let at: String
    let files: [File]
    let excluded: [String]
    let warning: String?

    func paths(undo: Bool) -> [String] {
        files.filter { $0.undone != undo }.map(\.path)
    }
}

struct TurnChange: Identifiable, Sendable {
    let id = UUID()
    let turn: String
    let undo: Bool
    let paths: [String]
    var conflicts: [String] = []
    var confirmation: String?

    func payload(sessionID: String) -> [String: Any] {
        var body: [String: Any] = ["id": sessionID, "turn": turn, "action": undo ? "undo" : "redo", "paths": paths]
        if let confirmation, !conflicts.isEmpty {
            body["force"] = true
            body["confirmation"] = confirmation
        }
        return body
    }
}

struct TurnResult: Decodable, Sendable {
    let ok: Bool
    let conflicts: [String]?
    let confirmation: String?
}

struct SetupConfig: Decodable, Sendable {
    var command = ""
    var files: [String] = []
    var portStart = 0
    var portEnd = 0
    var ports = 0
    var source: String?
    var warning: String?

    func approvedPayload(path: String) -> [String: Any] {
        ["path": path, "approved": true, "command": command, "files": files,
         "portStart": portStart, "portEnd": portEnd, "ports": ports]
    }
}

struct SetupStatus: Codable, Hashable, Sendable {
    let status: String
    let portStart: Int?
    let portEnd: Int?
    let error: String?
    let output: String?
}

struct PullRequest: Codable, Hashable, Sendable {
    struct Target: Codable, Hashable, Sendable {
        let base: String
        let remote: String
        let repo: String
        let branch: String
        let head: String

        var payload: [String: String] {
            ["base": base, "remote": remote, "repo": repo, "branch": branch, "head": head]
        }
    }

    let target: Target?

    struct Check: Codable, Hashable, Sendable {
        let name: String
        let status: String
    }

    let number: Int?
    let url: String?
    let title: String?
    let state: String?
    let reviewDecision: String?
    let checks: [Check]
    let sent: Bool?

    var summary: String {
        ([state, reviewDecision].compactMap { $0 }.filter { !$0.isEmpty } +
         Dictionary(grouping: checks, by: \.status).map { "\($0.value.count) \($0.key)" }.sorted())
            .joined(separator: " · ")
    }
}

extension CompanionClient {
    func turnSnapshots(for id: String) async throws -> [TurnSnapshot] {
        struct Response: Decodable { let turns: [TurnSnapshot] }
        let response: Response = try await get("/api/turns", query: [URLQueryItem(name: "id", value: id)])
        return response.turns
    }

    func changeTurn(_ change: TurnChange, sessionID: String) async throws -> TurnResult {
        try await post("/api/turns", jsonObject: change.payload(sessionID: sessionID), timeout: 120)
    }

    func setupConfig(path: String) async throws -> SetupConfig {
        try await post("/api/worktree/setup", jsonObject: ["path": path])
    }

    func approveSetup(_ config: SetupConfig, path: String) async throws {
        _ = try await postRaw("/api/worktree/setup", jsonObject: config.approvedPayload(path: path))
    }

    func worktreeSetup(id: String, action: String) async throws -> SetupStatus {
        try await post("/api/worktree/session", jsonObject: ["id": id, "action": action], timeout: 120)
    }

    func pullRequest(id: String, action: String, title: String = "", body: String = "", commit: Bool = false, target: PullRequest.Target? = nil) async throws -> PullRequest {
        var payload: [String: Any] = ["id": id, "action": action]
        if action == "create" {
            payload["title"] = title
            payload["body"] = body
            payload["commit"] = commit
            payload["target"] = target?.payload
        }
        return try await post("/api/worktree/pr", jsonObject: payload, timeout: 120)
    }
}
