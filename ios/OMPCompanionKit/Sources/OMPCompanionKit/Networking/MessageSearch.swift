import Foundation

struct MessageHit: Decodable, Hashable, Sendable {
    let sessionId: String?
    let file: String?
    let engine: String?
    let title: String?
    let messageId: String
    let index: Int
    let snippet: String
    let role: String

    func pageQuery(direction: String, anchor: String) -> [URLQueryItem] {
        var query = [URLQueryItem(name: direction, value: anchor), URLQueryItem(name: "limit", value: "60")]
        if let file { query.append(URLQueryItem(name: "file", value: file)) }
        return query
    }
}

struct MessageMatches: Decodable, Sendable {
    let results: [MessageHit]
    let hasMore: Bool
    struct Progress: Decodable, Sendable {
        let done: Int
        let total: Int
        let damaged: Int
        let running: Bool?

        var isRunning: Bool { running ?? (done < total) }
    }
    let progress: Progress
}

struct MessageWindow: Decodable, Sendable {
    var messages: [TranscriptMessage]
    var hasMore: Bool
    var hasNewer: Bool?
    let historyIncomplete: Bool?

    mutating func insert(_ page: MessageWindow, before: Bool) {
        var known = Set(messages.map(\.id))
        let extra = page.messages.filter { known.insert($0.id).inserted }
        if before {
            messages.insert(contentsOf: extra, at: 0)
            hasMore = page.hasMore && !extra.isEmpty
        } else {
            messages.append(contentsOf: extra)
            hasNewer = page.hasNewer == true && !extra.isEmpty
        }
    }
}

extension CompanionClient {
    func messageSearch(_ query: String, offset: Int) async throws -> MessageMatches {
        try await get("/api/search/messages", query: [
            URLQueryItem(name: "q", value: query), URLQueryItem(name: "limit", value: "40"),
            URLQueryItem(name: "offset", value: String(offset))
        ])
    }

    func transcriptWindow(sessionID: String, direction: String, anchor: String) async throws -> MessageWindow {
        try await get("/api/sessions/\(sessionID)/messages", query: [
            URLQueryItem(name: direction, value: anchor), URLQueryItem(name: "limit", value: "80")
        ])
    }

    func messageWindow(_ hit: MessageHit, direction: String, anchor: String) async throws -> MessageWindow {
        let path = hit.sessionId.map { "/api/sessions/\($0)/messages" } ?? "/api/search/history"
        return try await get(path, query: hit.pageQuery(direction: direction, anchor: anchor))
    }
}
