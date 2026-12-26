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
    private(set) var isDetached = false
    private(set) var hasNewer = false

    func visible(tail: [TranscriptMessage]) -> [TranscriptMessage] {
        isDetached ? earlier : earlier + tail
    }

    /// Reopen an old position with a bounded page, even thousands of messages from the end.
    /// The intervening gap stays explicit until paging forward reaches the current live window.
    mutating func restore(_ page: MessageWindow, around id: String, tail: [TranscriptMessage]) -> Bool {
        guard page.messages.contains(where: { $0.id == id }) else { return false }
        earlier = page.messages
        hasMore = page.hasMore
        incomplete = page.historyIncomplete == true
        isDetached = true
        hasNewer = page.hasNewer == true
        connect(to: tail)
        return true
    }

    mutating func append(_ page: MessageWindow, after id: String, tail: [TranscriptMessage]) {
        guard isDetached, earlier.last?.id == id else { return }
        var seen = Set(earlier.map(\.id))
        let added = page.messages.filter { seen.insert($0.id).inserted }
        earlier.append(contentsOf: added)
        hasNewer = page.hasNewer == true && !added.isEmpty
        connect(to: tail)
    }

    private mutating func connect(to tail: [TranscriptMessage]) {
        guard let boundary = tail.first, let offset = earlier.firstIndex(where: { $0.id == boundary.id }) else { return }
        let suffix = earlier[offset...].map(\.id)
        guard tail.prefix(suffix.count).map(\.id) == suffix else { return }
        earlier.removeSubrange(offset...)
        isDetached = false
        hasNewer = false
    }

    /// A migration can recover an older prefix without changing any live message ID.
    /// Ask the session for paging availability again and leave the visible rows in place.
    mutating func reconcileHistory(incomplete current: Bool?) {
        guard incomplete, current == false else { return }
        incomplete = false
        hasMore = nil
    }

    mutating func prepend(_ page: TranscriptPage, before: String, tail: [TranscriptMessage]) {
        guard (earlier.first ?? tail.first)?.id == before else { return }
        var seen = Set(visible(tail: tail).map(\.id))
        earlier.insert(contentsOf: page.messages.filter { seen.insert($0.id).inserted }, at: 0)
        hasMore = page.hasMore
        incomplete = page.historyIncomplete == true
    }

    /// Keep the rows displaced by new output while reading. A non-overlapping replacement (clear, rewind)
    /// invalidates the page boundary and starts again at the current live window.
    mutating func advance(from old: [TranscriptMessage], to new: [TranscriptMessage]) {
        if isDetached, !new.isEmpty {
            connect(to: new)
            return
        }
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
