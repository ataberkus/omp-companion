import Foundation

public struct StorageMigration: Codable, Hashable, Sendable {
    public var done: Int
    public var total: Int
    public var damaged: Int
}

struct TranscriptPage: Decodable, Sendable {
    let messages: [TranscriptMessage]
    let hasMore: Bool
    let historyIncomplete: Bool?
}

/// Older rows belong to the reader. The sync reducer's order must still describe exactly the server's live window.
struct TranscriptPages {
    private(set) var earlier: [TranscriptMessage] = []
    private(set) var hasMore: Bool?
    private(set) var incomplete = false

    mutating func prepend(_ page: TranscriptPage, before: String, tail: [TranscriptMessage]) {
        guard (earlier.first ?? tail.first)?.id == before else { return }
        var seen = Set((earlier + tail).map(\.id))
        earlier.insert(contentsOf: page.messages.filter { seen.insert($0.id).inserted }, at: 0)
        hasMore = page.hasMore
        incomplete = page.historyIncomplete == true
    }

    /// Keep the rows displaced by new output while reading. A non-overlapping replacement (clear, rewind)
    /// invalidates the page boundary and starts again at the current live window.
    mutating func advance(from old: [TranscriptMessage], to new: [TranscriptMessage]) {
        guard let boundary = new.first, let shift = old.firstIndex(where: { $0.id == boundary.id }) else {
            self = TranscriptPages()
            return
        }
        if shift > 0 {
            let ids = Set(new.map(\.id))
            earlier.append(contentsOf: old.prefix(shift).filter { !ids.contains($0.id) })
        }
    }
}
