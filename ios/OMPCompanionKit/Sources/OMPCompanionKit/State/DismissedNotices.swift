import Foundation

/// The session notices closed on this device, oldest first, stored through `@AppStorage` as a JSON array of keys.
struct DismissedNotices: RawRepresentable, Equatable {
    /// A session keeps at most 20 notices, so this covers many sessions without growing forever.
    static let limit = 200

    private var keys: [String]

    init() { keys = [] }

    init?(rawValue: String) {
        guard let keys = try? JSONDecoder().decode([String].self, from: Data(rawValue.utf8)) else { return nil }
        self.keys = keys
    }

    var rawValue: String {
        guard let data = try? JSONEncoder().encode(keys) else { return "[]" }
        return String(decoding: data, as: UTF8.self)
    }

    func contains(_ notice: SessionNotice) -> Bool { keys.contains(Self.key(notice)) }

    mutating func insert(_ notice: SessionNotice) {
        let key = Self.key(notice)
        guard !keys.contains(key) else { return }
        keys = Array((keys + [key]).suffix(Self.limit))
    }

    /// OMP's config warnings are announced again, under a new id, in every session and after every companion restart:
    /// they are known by their text, so a closed one returns only when the problems change. Other notices are one-off events.
    private static func key(_ notice: SessionNotice) -> String {
        notice.kind == "omp-config" ? "omp-config:\(notice.text)" : notice.id
    }
}
