import Foundation

struct HostProtocol: Codable, Equatable, Sendable {
    var version = 1
    var capabilities: [String] = []
    var readOnly = false

    init(response: HTTPURLResponse? = nil) {
        guard let response else { return }
        version = response.value(forHTTPHeaderField: "X-OMP-Protocol").flatMap(Int.init) ?? 1
        let values = response.value(forHTTPHeaderField: "X-OMP-Capabilities") ?? ""
        capabilities = values.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        readOnly = response.value(forHTTPHeaderField: "X-OMP-Role") == "read"
    }
}

struct StreamSubscription: Encodable {
    let session: String
    let store: String
    let since: String
    let limit = 80
    let od = 1

    init(sessionID: String?, reducer: SyncDeltaReducer) {
        session = sessionID ?? ""
        store = reducer.storeToken ?? ""
        since = reducer.sinceToken(for: sessionID) ?? ""
    }
}

struct StateStream: Sendable {
    let socket: URLSessionWebSocketTask

    func subscribe(_ subscription: StreamSubscription) async throws {
        let data = try JSONEncoder().encode(subscription)
        socket.resume()
        try await socket.send(.string(String(decoding: data, as: UTF8.self)))
    }

    func next() async throws -> StatePollResponse {
        let data: Data
        switch try await socket.receive() {
        case .data(let bytes): data = bytes
        case .string(let text): data = Data(text.utf8)
        @unknown default: throw CompanionAPIError(kind: .decodingFailed)
        }
        let state = try JSONDecoder().decode(StatePollResponse.self, from: data)
        guard state.sx != nil || state.sessions != nil else { throw CompanionAPIError(kind: .decodingFailed) }
        return state
    }

    func close() { socket.cancel(with: .goingAway, reason: nil) }
}
