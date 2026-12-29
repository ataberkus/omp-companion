import Foundation

public struct TranscriptSyncCursor: Hashable, Sendable {
    public var epochRev: String
    public var order: [String]
    public var messages: [TranscriptMessage]

    public init(epochRev: String, order: [String], messages: [TranscriptMessage]) {
        self.epochRev = epochRev
        self.order = order
        self.messages = messages
    }
}

public final class SyncDeltaReducer: @unchecked Sendable {
    public private(set) var storeToken: String?
    public private(set) var transcriptCursors: [String: TranscriptSyncCursor] = [:]

    // A direct HTTP reply carries no stream revision. Track only changes to its own row, so
    // unrelated sessions can continue streaming without forcing a refresh for every command.
    private(set) var generation: UInt64 = 0
    private var lastChange: [String: UInt64] = [:]

    public init() {}

    public func reset() {
        generation &+= 1
        lastChange.removeAll()
        storeToken = nil
        transcriptCursors.removeAll()
    }

    public func sinceToken(for sessionId: String?) -> String? {
        guard let sessionId, !sessionId.isEmpty else { return nil }
        return transcriptCursors[sessionId]?.epochRev
    }

    /// Applies `orderEdit` (`drop`, `at`, `del`, `add`, `n`) matching `companion/sessions/sync.mjs`.
    /// Returns `nil` if the local held order does not match preconditions so the caller can fall back to a full transcript fetch.
    public static func applyOrderEdit(currentOrder: [String], edit: OrderEdit) -> [String]? {
        guard edit.drop >= 0, edit.drop <= currentOrder.count else { return nil }
        var base = Array(currentOrder.dropFirst(edit.drop))
        guard edit.at >= 0, edit.del >= 0, edit.at + edit.del <= base.count else { return nil }
        base.replaceSubrange(edit.at..<(edit.at + edit.del), with: edit.add)
        guard base.count == edit.n else { return nil }
        return base
    }

    /// Elements by id; a repeated id keeps the later element instead of trapping like `uniqueKeysWithValues`.
    static func keyedByID<T: Identifiable>(_ items: [T]) -> [T.ID: T] {
        Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { _, later in later })
    }

    public func apply(
        poll: StatePollResponse,
        viewedSessionId: String?,
        currentSnapshot: StoreSnapshot
    ) -> (snapshot: StoreSnapshot, needsFullTranscriptRetry: Bool) {
        generation &+= 1
        var next = currentSnapshot
        var retryTranscript = false

        // 1. Merge store summary & top fields
        if let sx = poll.sx {
            if let top = sx.top {
                next.projects = top.projects
                next.archived = top.archived
                next.pinned = top.pinned
                next.ui = top.ui
                // The companion always sends the whole map; nil means it failed to decode, and keeping the last
                // one stops ComposerView from reading every draft as deleted on another device.
                if let drafts = top.drafts { next.drafts = drafts }
                next.editor = top.editor
                next.enhanceMode = top.enhanceMode
                next.enhanceTests = top.enhanceTests
                next.enhanceSmoke = top.enhanceSmoke
                next.enhanceVideoReview = top.enhanceVideoReview
                next.accountChoices = top.accountChoices
                next.instance = top.instance
                next.canRestart = top.canRestart
                next.canAppUpdate = top.canAppUpdate
                next.appVersion = top.appVersion
                next.autoShutdown = top.autoShutdown
                next.autoRestart = top.autoRestart
                next.migration = top.migration
                next.budget = top.budget
            }

            var byId = Self.keyedByID(next.sessions)
            for incoming in sx.changed ?? [] {
                lastChange[incoming.id] = generation
                var merged = incoming
                if merged.messages == nil, let existing = byId[incoming.id] {
                    merged.messages = existing.messages
                    merged.hasMore = existing.hasMore
                    merged.historyIncomplete = existing.historyIncomplete
                }
                if merged._btw == nil, let existing = byId[incoming.id] {
                    merged._btw = existing._btw
                }
                byId[merged.id] = merged
            }

            if let order = sx.order {
                let ids = Set(order)
                lastChange = lastChange.filter { ids.contains($0.key) }
                var seen = Set<String>()
                next.sessions = order.compactMap { id in seen.insert(id).inserted ? byId[id] : nil }
            } else {
                var updated: [SessionSummary] = []
                var seen = Set<String>()
                for old in next.sessions {
                    if let cur = byId[old.id] {
                        updated.append(cur)
                        seen.insert(old.id)
                    }
                }
                for incoming in sx.changed ?? [] where !seen.contains(incoming.id) {
                    updated.append(byId[incoming.id] ?? incoming)
                    seen.insert(incoming.id)
                }
                next.sessions = updated
            }

            storeToken = "\(sx.epoch).\(sx.rev)"
        } else if let fullSessions = poll.sessions {
            let oldById = Self.keyedByID(next.sessions)
            if let projects = poll.projects { next.projects = projects }
            if let archived = poll.archived { next.archived = archived }
            if let pinned = poll.pinned { next.pinned = pinned }
            if let ui = poll.ui { next.ui = ui }
            if let drafts = poll.drafts { next.drafts = drafts }
            if let editor = poll.editor { next.editor = editor }
            if let enhanceMode = poll.enhanceMode { next.enhanceMode = enhanceMode }
            if let enhanceTests = poll.enhanceTests { next.enhanceTests = enhanceTests }
            if let enhanceSmoke = poll.enhanceSmoke { next.enhanceSmoke = enhanceSmoke }
            if let enhanceVideoReview = poll.enhanceVideoReview { next.enhanceVideoReview = enhanceVideoReview }
            if let accountChoices = poll.accountChoices { next.accountChoices = accountChoices }
            if let activity = poll.activity { next.activity = activity }
            if let instance = poll.instance { next.instance = instance }
            if let canRestart = poll.canRestart { next.canRestart = canRestart }
            if let canAppUpdate = poll.canAppUpdate { next.canAppUpdate = canAppUpdate }
            if let appVersion = poll.appVersion { next.appVersion = appVersion }
            if let autoShutdown = poll.autoShutdown { next.autoShutdown = autoShutdown }
            next.migration = poll.migration
            next.budget = poll.budget
            if let autoRestart = poll.autoRestart { next.autoRestart = autoRestart }

            lastChange.removeAll(keepingCapacity: true)
            next.sessions = fullSessions.map { incoming in
                lastChange[incoming.id] = generation
                var item = incoming
                if item.messages == nil, let existing = oldById[incoming.id] {
                    item.messages = existing.messages
                }
                if item._btw == nil, let existing = oldById[incoming.id] {
                    item._btw = existing._btw
                }
                return item
            }
        }

        // 2. Merge viewed session transcript delta
        if let tx = poll.tx {
            let sid = tx.session
            if tx.messages != nil || tx.order != nil || tx.orderEdit != nil || tx.changed?.isEmpty == false {
                lastChange[sid] = generation
            }
            if let idx = next.sessions.firstIndex(where: { $0.id == sid }) {
                next.sessions[idx].hasMore = tx.hasMore
                next.sessions[idx].historyIncomplete = tx.historyIncomplete
            }
            if let whole = tx.messages {
                let order = whole.map(\.id)
                if let epoch = tx.epoch, let rev = tx.rev {
                    transcriptCursors[sid] = TranscriptSyncCursor(epochRev: "\(epoch).\(rev)", order: order, messages: whole)
                }
                if let idx = next.sessions.firstIndex(where: { $0.id == sid }) {
                    next.sessions[idx].messages = whole
                }
            } else {
                let prior = transcriptCursors[sid]
                var msgMap = Self.keyedByID(prior?.messages ?? next.sessions.first(where: { $0.id == sid })?.messages ?? [])
                for msg in tx.changed ?? [] {
                    msgMap[msg.id] = msg
                }

                let targetOrder: [String]?
                if let explicitOrder = tx.order {
                    targetOrder = explicitOrder
                } else if let edit = tx.orderEdit {
                    let baseOrder = prior?.order ?? next.sessions.first(where: { $0.id == sid })?.messages?.map(\.id) ?? []
                    targetOrder = Self.applyOrderEdit(currentOrder: baseOrder, edit: edit)
                    if targetOrder == nil {
                        transcriptCursors.removeValue(forKey: sid)
                        retryTranscript = true
                    }
                } else {
                    targetOrder = prior?.order ?? next.sessions.first(where: { $0.id == sid })?.messages?.map(\.id)
                }

                if let order = targetOrder {
                    let resolved = order.compactMap { msgMap[$0] }
                    if let epoch = tx.epoch, let rev = tx.rev {
                        transcriptCursors[sid] = TranscriptSyncCursor(epochRev: "\(epoch).\(rev)", order: order, messages: resolved)
                    }
                    if let idx = next.sessions.firstIndex(where: { $0.id == sid }) {
                        next.sessions[idx].messages = resolved
                    }
                }
            }
        }

        // 3. Merge /btw records on the viewed session
        if let btw = poll.btw, let sid = viewedSessionId,
           let idx = next.sessions.firstIndex(where: { $0.id == sid }) {
            next.sessions[idx]._btw = btw
        }

        // 4. Trim transcript cache to 16 recent sessions to keep memory lean on mobile
        if transcriptCursors.count > 16 {
            let activeIds = Set(next.sessions.prefix(16).map(\.id))
            for key in transcriptCursors.keys where key != viewedSessionId && !activeIds.contains(key) {
                transcriptCursors.removeValue(forKey: key)
                if transcriptCursors.count <= 16 { break }
            }
        }

        return (next, retryTranscript)
    }

    /// A concurrent frame may already contain a newer result. Reject an ambiguous reply and
    /// let the store fetch canonical state. Never retry the original command to repair the view.
    @discardableResult
    public func integrateSessionReply(_ session: SessionSummary, into snapshot: inout StoreSnapshot,
                                      since issued: UInt64? = nil) -> Bool {
        if let issued, issued < (lastChange[session.id] ?? generation) { return false }
        generation &+= 1
        lastChange[session.id] = generation
        if let idx = snapshot.sessions.firstIndex(where: { $0.id == session.id }) {
            var merged = session
            if merged.messages == nil {
                merged.messages = snapshot.sessions[idx].messages
                merged.hasMore = snapshot.sessions[idx].hasMore
                merged.historyIncomplete = snapshot.sessions[idx].historyIncomplete
            }
            if merged._btw == nil {
                merged._btw = snapshot.sessions[idx]._btw
            }
            snapshot.sessions[idx] = merged
        } else {
            snapshot.sessions.insert(session, at: 0)
        }
        // A full command reply can include rows outside the live tail. Keep the exact wire
        // order as the base for the next orderEdit until an actual revision replaces it.
        return true
    }
}
