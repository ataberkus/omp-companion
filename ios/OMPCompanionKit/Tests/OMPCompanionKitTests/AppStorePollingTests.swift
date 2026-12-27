import XCTest
@testable import OMPCompanionKit

private let stateBody = #"{"sx":{"epoch":"e1","rev":1,"order":["s1","s2"],"changed":[{"id":"s1","title":"First"},{"id":"s2","title":"Second"}]}}"#
private let notFoundBody = #"{"error":"Route not found."}"#
private let tailscaleBody = """
{"port":4545,"tailscale":{"name":"pc.tail1234.ts.net","ips":["100.64.0.1"]},\
"tailnetUrls":["http://100.64.0.2:4545"],"lanUrls":["http://192.168.1.5:4545"]}
"""

/// `AppStore.pollOnce` against `StubURLProtocol`: connection status, ETag reuse, offline fallback and fail-over to the
/// addresses the companion reported. Each test has its own UserDefaults suite, offline-cache folder and credential store.
final class AppStorePollingTests: XCTestCase {
    private var session: URLSession!
    private var suiteName: String!
    private var defaults: UserDefaults!
    private var cacheDirectory: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        StubURLProtocol.reset()
        session = StubURLProtocol.makeSession()
        suiteName = "omp.tests.\(UUID().uuidString)"
        defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        cacheDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("omp-tests-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        // Not invalidated: a store's background refresh (started by its first live reply) may still send on it.
        // Those requests only reach /api/tailscale and /api/omp-sessions on this class's hosts, which no
        // assertion here or in CompanionClientTests counts.
        session = nil
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        try? FileManager.default.removeItem(at: cacheDirectory)
        StubURLProtocol.reset()
        try super.tearDownWithError()
    }

    /// A store whose one saved host (active, token `tok_abc`) is `baseURL`. Seeding UserDefaults rather than calling
    /// `saveHost` keeps the store from starting its poll loop, so each test drives `pollOnce` itself.
    @MainActor
    private func makeStore(baseURL: String) throws -> (AppStore, HostProfile) {
        let host = HostProfile(name: "PC", baseURL: baseURL)
        defaults.set(try JSONEncoder().encode([host]), forKey: AppStore.hostsDefaultsKey)
        defaults.set(host.id.uuidString, forKey: AppStore.activeHostDefaultsKey)
        let store = AppStore(
            credentialStore: InMemoryCredentialStore(initial: [host.id: "tok_abc"]),
            offlineCache: OfflineCache(directory: cacheDirectory),
            urlSession: session,
            defaults: defaults,
            outboxDirectory: cacheDirectory.appendingPathComponent("outbox", isDirectory: true)
        )
        XCTAssertEqual(store.activeHost?.id, host.id)
        return (store, host)
    }

    /// `/api/state` requests only: a first live snapshot also starts background refreshes of other endpoints.
    private static func stateRequests(host: String? = nil) -> [URLRequest] {
        StubURLProtocol.requests.filter {
            $0.url?.path == "/api/state" && (host == nil || $0.url?.host == host)
        }
    }

    private static func queryValue(_ name: String, in request: URLRequest) -> String? {
        guard let url = request.url, let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        return comps.queryItems?.first(where: { $0.name == name })?.value
    }

    /// Answers `/api/state` with `stateBody` (ETag `"r1"`, or 304 when the request carries it) and 404 elsewhere.
    private static let liveCompanion: StubURLProtocol.Handler = { request in
        guard request.url?.path == "/api/state" else {
            return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
        }
        if request.value(forHTTPHeaderField: "If-None-Match") == "\"r1\"" {
            return StubURLProtocol.reply(request, status: 304, headers: ["ETag": "\"r1\""])
        }
        return StubURLProtocol.reply(request, headers: ["ETag": "\"r1\""], body: stateBody)
    }

    private static let unreachable: StubURLProtocol.Handler = { _ in
        throw URLError(.cannotConnectToHost)
    }

    @MainActor
    func testSuccessfulPollConnectsAndAppliesSessions() async throws {
        let (store, host) = try makeStore(baseURL: "http://100.64.0.1:4545")
        StubURLProtocol.handler = Self.liveCompanion

        await store.pollOnce()

        XCTAssertEqual(store.connectionStatus, .connected)
        XCTAssertTrue(store.hasReceivedLiveSnapshotForHost)
        XCTAssertFalse(store.isInitialLoading)
        XCTAssertEqual(store.snapshot.sessions.map(\.id), ["s1", "s2"])
        XCTAssertEqual(store.snapshot.sessions.map(\.title), ["First", "Second"])
        XCTAssertEqual(store.reachabilityByHost[host.id], .reachable(latencyMs: 15))

        let polls = Self.stateRequests()
        XCTAssertEqual(polls.count, 1)
        XCTAssertEqual(polls.first?.url?.host, "100.64.0.1")
        XCTAssertEqual(polls.first?.value(forHTTPHeaderField: "Authorization"), "Bearer tok_abc")
        XCTAssertNil(polls.first?.value(forHTTPHeaderField: "If-None-Match"), "no ETag before a reply was applied")
    }

    @MainActor
    func testNotModifiedKeepsSnapshotAndStaysConnected() async throws {
        let (store, _) = try makeStore(baseURL: "http://100.64.0.1:4545")
        StubURLProtocol.handler = Self.liveCompanion

        await store.pollOnce()
        let applied = store.snapshot
        XCTAssertEqual(applied.sessions.map(\.id), ["s1", "s2"])

        await store.pollOnce()

        XCTAssertEqual(store.connectionStatus, .connected)
        XCTAssertEqual(store.snapshot, applied)
        let polls = Self.stateRequests()
        XCTAssertEqual(polls.count, 2)
        XCTAssertEqual(polls[1].value(forHTTPHeaderField: "If-None-Match"), "\"r1\"")
        XCTAssertEqual(Self.queryValue("store", in: polls[1]), "e1.1", "the store cursor of the applied reply")
    }

    @MainActor
    func testTransportFailureWithoutSnapshotIsAnError() async throws {
        let (store, host) = try makeStore(baseURL: "http://100.64.0.1:4545")
        StubURLProtocol.handler = Self.unreachable

        await store.pollOnce()

        guard case .error(_, let kind) = store.connectionStatus else {
            return XCTFail("expected .error, got \(store.connectionStatus)")
        }
        XCTAssertEqual(kind, .tailscaleInactiveOrUnreachable)
        XCTAssertFalse(store.hasReceivedLiveSnapshotForHost)
        XCTAssertTrue(store.snapshot.sessions.isEmpty)
        guard case .unreachable = store.reachabilityByHost[host.id] else {
            return XCTFail("expected .unreachable, got \(String(describing: store.reachabilityByHost[host.id]))")
        }
        XCTAssertEqual(Self.stateRequests().count, 1)
    }

    @MainActor
    func testTransportFailureAfterLiveSnapshotGoesOffline() async throws {
        let (store, _) = try makeStore(baseURL: "http://100.64.0.1:4545")
        StubURLProtocol.handler = Self.liveCompanion
        await store.pollOnce()
        XCTAssertEqual(store.connectionStatus, .connected)

        StubURLProtocol.handler = Self.unreachable
        await store.pollOnce()

        guard case .offline(let cachedAt, _, let kind) = store.connectionStatus else {
            return XCTFail("expected .offline, got \(store.connectionStatus)")
        }
        XCTAssertEqual(kind, .tailscaleInactiveOrUnreachable)
        XCTAssertNotNil(cachedAt, "the first live reply was written to the offline cache")
        XCTAssertTrue(store.isOfflineReadOnly)
        XCTAssertFalse(store.canPerformMutatingActions)
        XCTAssertEqual(store.snapshot.sessions.map(\.id), ["s1", "s2"], "the last live snapshot stays on screen")
    }

    @MainActor
    func testFailOverMovesToTailnetAlternateAndNeverTriesPlainHTTPLAN() async throws {
        let (store, host) = try makeStore(baseURL: "http://100.64.0.1:4545")

        // The companion, reachable on its paired address, reports where else it answers.
        StubURLProtocol.handler = { request in
            if request.url?.host == "100.64.0.1", request.url?.path == "/api/tailscale" {
                return StubURLProtocol.reply(request, body: tailscaleBody)
            }
            return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
        }
        await store.refreshModelsAndActivity()
        XCTAssertEqual(store.activeHost?.alternateURLs, ["http://100.64.0.2:4545", "http://192.168.1.5:4545"])
        XCTAssertEqual(store.lastTailscaleInfo?.lanUrls, ["http://192.168.1.5:4545"])

        // Then the paired address stops answering; the tailnet alternate (and the LAN one) still would.
        StubURLProtocol.handler = { request in
            switch (request.url?.host, request.url?.path) {
            case ("100.64.0.1"?, _):
                throw URLError(.cannotConnectToHost)
            case (_, "/api/tailscale"?):
                return StubURLProtocol.reply(request, body: tailscaleBody)
            case (_, "/api/state"?):
                return StubURLProtocol.reply(request, headers: ["ETag": "\"r1\""], body: stateBody)
            default:
                return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
            }
        }
        await store.pollOnce()

        XCTAssertEqual(store.activeHost?.id, host.id)
        XCTAssertEqual(store.activeHost?.baseURL, "http://100.64.0.2:4545")
        XCTAssertEqual(store.connectionStatus, .connected)
        XCTAssertEqual(store.snapshot.sessions.map(\.id), ["s1", "s2"])

        let saved = try JSONDecoder().decode(
            [HostProfile].self,
            from: try XCTUnwrap(defaults.data(forKey: AppStore.hostsDefaultsKey))
        )
        XCTAssertEqual(saved.first?.baseURL, "http://100.64.0.2:4545", "the move is persisted")

        let requests = StubURLProtocol.requests
        XCTAssertEqual(Self.stateRequests(host: "100.64.0.1").count, 1, "the paired address was polled first")
        XCTAssertTrue(
            requests.contains { $0.url?.host == "100.64.0.2" && $0.url?.path == "/api/tailscale" },
            "the tailnet alternate was probed"
        )
        XCTAssertEqual(Self.stateRequests(host: "100.64.0.2").count, 1, "the poll was retried on the new address")
        XCTAssertFalse(
            requests.contains { $0.url?.host == "192.168.1.5" },
            "the credential must never be sent over plain HTTP to the LAN address"
        )
    }
}

extension AppStorePollingTests {
    @MainActor
    func testColdTerminalTapWaitsForBootstrapAndOpensNativeHistory() async throws {
        let (store, host) = try makeStore(baseURL: "https://test.invalid")
        defer { store.stopPolling() }
        StubURLProtocol.handler = { request in
            if request.url?.path == "/api/omp-sessions" {
                return StubURLProtocol.reply(request, body: #"{"sessions":[{"id":"tid","engine":"claude","file":"other"},{"id":"tid","engine":"codex","file":"right"}]}"#)
            }
            return try Self.liveCompanion(request)
        }
        let target = try XCTUnwrap(NotificationTarget([
            "hostID": host.id.uuidString, "sessionID": "tid", "codexThreadId": "TID", "file": ""
        ]))
        store.notificationManager.onRoute?(target)
        XCTAssertNil(store.selectedSessionID)
        XCTAssertNil(store.selectedNativeSessionFile)
        await store.bootstrap()
        for _ in 0..<100 {
            if store.selectedNativeSessionFile != nil { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(store.selectedNativeSessionFile, "right")
        XCTAssertEqual(store.section, .history)
        XCTAssertNil(store.selectedSessionID)
    }

    func testNotificationUsesOnlyKnownFilesAndScopedEngineIds() throws {
        let id = UUID().uuidString
        let data = Data(#"[{"file":"a","id":"same","engine":"claude"},{"file":"b","id":"same","engine":"codex"},{"file":"c"}]"#.utf8)
        let rows = try JSONDecoder().decode([NativeSessionSummary].self, from: data)
        XCTAssertNil(NotificationTarget(["sessionID": "orphan"]))
        XCTAssertNil(NotificationTarget(["hostID": id]))
        XCTAssertEqual(NotificationTarget(["hostID": id, "claudeSessionId": "same"])?.historyItem(in: rows)?.file, "a")
        XCTAssertEqual(NotificationTarget(["hostID": id, "file": "c"])?.historyItem(in: rows)?.file, "c")
        XCTAssertNil(NotificationTarget(["hostID": id, "file": "/unlisted"])?.historyItem(in: rows))
    }
}

extension AppStorePollingTests {
    @MainActor
    func testReadOnlyDeviceCannotComposeOrFlushOutbox() async throws {
        let (store, _) = try makeStore(baseURL: "https://readonly.invalid")
        StubURLProtocol.handler = { request in
            StubURLProtocol.reply(request, headers: ["X-OMP-Role": "read"], body: ProtocolSchema.stateExample)
        }
        await store.pollOnce()
        XCTAssertFalse(store.canComposePrompts)
        XCTAssertFalse(store.canPerformMutatingActions)
        await store.flushOutbox()
        XCTAssertFalse(StubURLProtocol.requests.contains { $0.httpMethod == "POST" })
    }
}

extension AppStorePollingTests {
    @MainActor
    func testOutboxRetriesOnlyUndeliveredItemsWithoutAnyFurtherPoll() async throws {
        let (store, host) = try makeStore(baseURL: "https://outbox.invalid")
        defer { store.stopPolling() }
        StubURLProtocol.handler = { request in
            if request.url?.path.hasSuffix("/command") == true {
                let attempts = StubURLProtocol.requests.filter { $0.url?.path.hasSuffix("/command") == true }.count
                if attempts == 1 { throw URLError(.cannotConnectToHost) }
                return StubURLProtocol.reply(request, body: #"{"id":"s1","status":"running"}"#)
            }
            return try Self.liveCompanion(request)
        }
        await store.loadOutbox()
        await store.pollOnce()
        let row = try XCTUnwrap(store.snapshot.sessions.first)
        try await store.queuePrompt(session: row, text: "Do not resend", images: [], pdfs: [], state: .failed)
        try await store.queuePrompt(session: row, text: "Still pending", images: [], pdfs: [])
        await store.flushOutbox()
        for _ in 0..<80 {
            if store.promptOutbox.items(hostID: host.id).count == 1 { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        let remaining = store.promptOutbox.items(hostID: host.id)
        XCTAssertEqual(remaining.map(\.text), ["Do not resend"])
        XCTAssertEqual(remaining.first?.state, .failed)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path.hasSuffix("/command") == true }.count, 2)
        XCTAssertEqual(Self.stateRequests(host: "outbox.invalid").count, 1)
    }

    @MainActor
    func testUncertainTransportFailureIsNeverRetriedWhileIdle() async throws {
        let (store, host) = try makeStore(baseURL: "https://outbox.invalid")
        defer { store.stopPolling() }
        StubURLProtocol.handler = { request in
            if request.url?.path.hasSuffix("/command") == true { throw URLError(.networkConnectionLost) }
            return try Self.liveCompanion(request)
        }
        await store.loadOutbox()
        await store.pollOnce()
        let row = try XCTUnwrap(store.snapshot.sessions.first)
        try await store.queuePrompt(session: row, text: "Uncertain", images: [], pdfs: [])
        await store.flushOutbox()
        try await Task.sleep(for: .milliseconds(1500))
        XCTAssertEqual(store.promptOutbox.items(hostID: host.id).first?.state, .failed)
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.path.hasSuffix("/command") == true }.count, 1)
    }
}

extension AppStorePollingTests {
    @MainActor
    func testAmbiguousReplyRequestsCanonicalStateWithoutResendingCommand() async throws {
        let (store, _) = try makeStore(baseURL: "https://sync-order.invalid")
        StubURLProtocol.handler = Self.liveCompanion
        await store.pollOnce()
        let client = try XCTUnwrap(store.activeClient)
        StubURLProtocol.handler = { request in
            guard request.url?.path == "/api/state" else {
                return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
            }
            return StubURLProtocol.reply(request, body: #"{"sx":{"epoch":"e1","rev":2,"order":["s1"],"changed":[{"id":"s1","status":"review"}]}}"#)
        }
        await store.pollOnce()
        let late = SessionSummary(id: "s1", title: "Old", cwd: "", status: .running)
        store.integrateSession(late, from: client)
        XCTAssertEqual(store.snapshot.sessions.first?.status, .review)
        for _ in 0..<80 {
            if Self.stateRequests(host: "sync-order.invalid").count >= 3 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let requests = Self.stateRequests(host: "sync-order.invalid")
        XCTAssertEqual(requests.count, 3)
        let canonical = try XCTUnwrap(requests.last)
        XCTAssertEqual(Self.queryValue("store", in: canonical), "")
        XCTAssertNil(canonical.value(forHTTPHeaderField: "If-None-Match"))
        XCTAssertFalse(StubURLProtocol.requests.contains { $0.httpMethod == "POST" })
    }

    @MainActor
    func testReopenTranscriptFetchesBoundedWindowAroundOpaqueMessageID() async throws {
        let (store, _) = try makeStore(baseURL: "https://paging.invalid")
        let client = try XCTUnwrap(store.activeClient)
        StubURLProtocol.handler = { request in
            StubURLProtocol.reply(request, body: #"{"messages":[{"id":"part&60"}],"hasMore":true,"hasNewer":true}"#)
        }
        let page = try await client.transcriptWindow(sessionID: "s", direction: "around", anchor: "part&60")
        let request = try XCTUnwrap(StubURLProtocol.requests.first { $0.url?.host == "paging.invalid" })
        XCTAssertEqual(request.url?.path, "/api/sessions/s/messages")
        XCTAssertEqual(Self.queryValue("around", in: request), "part&60")
        XCTAssertEqual(Self.queryValue("limit", in: request), "80")
        XCTAssertEqual(page.messages.first?.id, "part&60")
        XCTAssertEqual(page.hasNewer, true)
    }
}

extension AppStorePollingTests {
    /// Paths of the requests a retry of session `s1` makes, polls of the whole store left out.
    private static func sessionPaths() -> [String] {
        StubURLProtocol.requests.compactMap { $0.url?.path }.filter { $0.hasPrefix("/api/sessions/s1/") }
    }

    /// A long failed turn fills the newest page, so the prompt to send again is on the page before it.
    @MainActor
    func testTryAgainFindsThePromptOnAnEarlierPage() async throws {
        let (store, _) = try makeStore(baseURL: "https://retry.invalid")
        StubURLProtocol.handler = { request in
            switch request.url?.path {
            case "/api/state":
                return StubURLProtocol.reply(request, body: #"{"tx":{"session":"s1","epoch":"t","rev":1,"messages":[{"id":"a2","role":"assistant","text":"Failed"}],"hasMore":true}}"#)
            case "/api/sessions/s1/messages":
                return StubURLProtocol.reply(request, body: #"{"messages":[{"id":"u1","role":"user","text":"Fix the login"},{"id":"a1","role":"assistant","text":"On it"}],"hasMore":false}"#)
            case "/api/sessions/s1/command":
                return StubURLProtocol.reply(request, body: #"{"id":"s1","title":"First","status":"running"}"#)
            default:
                return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
            }
        }

        await store.retryLastPrompt(in: SessionSummary(id: "s1", title: "First", cwd: "", status: .error))

        XCTAssertEqual(Self.sessionPaths(), ["/api/sessions/s1/messages", "/api/sessions/s1/command"])
        let page = try XCTUnwrap(StubURLProtocol.requests.first { $0.url?.path == "/api/sessions/s1/messages" })
        XCTAssertEqual(Self.queryValue("before", in: page), "a2")
        XCTAssertNil(store.toast)
    }

    /// The phone does not hold a sent picture, so the prompt must not go out again without it.
    @MainActor
    func testTryAgainDoesNotResendAPromptWithoutItsImage() async throws {
        let (store, _) = try makeStore(baseURL: "https://retry-image.invalid")
        StubURLProtocol.handler = { request in
            guard request.url?.path == "/api/state" else {
                return StubURLProtocol.reply(request, status: 404, body: notFoundBody)
            }
            // The store lists the session too, as it does for any inbox row: a poll closes one it does not list.
            return StubURLProtocol.reply(request, body: #"{"sx":{"epoch":"e1","rev":1,"order":["s1"],"changed":[{"id":"s1","title":"First","status":"error"}]},"tx":{"session":"s1","epoch":"t","rev":1,"messages":[{"id":"u1","role":"user","text":"What is this?","hasImage":true}],"hasMore":false}}"#)
        }

        await store.retryLastPrompt(in: SessionSummary(id: "s1", title: "First", cwd: "", status: .error))

        XCTAssertEqual(store.toast?.isError, true)
        XCTAssertEqual(Self.stateRequests(host: "retry-image.invalid").count, 1, "the row is free again before the session loads")

        for _ in 0..<80 where store.selectedSession?.messages == nil {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(store.selectedSession?.messages?.map(\.id), ["u1"], "the session opens so the image can be attached again")
        XCTAssertTrue(store.isDetailActiveOnCompact)
        XCTAssertFalse(Self.sessionPaths().contains("/api/sessions/s1/command"))
    }
}
