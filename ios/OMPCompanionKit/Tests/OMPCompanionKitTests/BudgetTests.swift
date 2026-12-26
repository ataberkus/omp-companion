import XCTest
@testable import OMPCompanionKit

final class BudgetTests: XCTestCase {
    func testOnlyExplicitBudgetRefusalsOfferOneConfirmedSend() async throws {
        let session = StubURLProtocol.makeSession()
        defer { session.invalidateAndCancel(); StubURLProtocol.reset() }
        StubURLProtocol.reset()
        var client = CompanionClient(host: HostProfile(name: "Budget", baseURL: "http://stub.invalid:12978"),
                                     token: "example", session: session)
        client.confirmBudget = { _, _ in true }
        StubURLProtocol.handler = { req in
            StubURLProtocol.reply(req, status: 402, body: #"{"code":"BUDGET_LIMIT","error":"Limit reached"}"#)
        }
        do {
            _ = try await client.sendSessionPrompt(sessionId: "s", type: "prompt", message: "hello")
            XCTFail("A second refusal stops delivery.")
        } catch {
            XCTAssertEqual((error as? CompanionAPIError)?.code, "BUDGET_LIMIT")
        }
        let requests = StubURLProtocol.requests.filter { $0.url?.host == "stub.invalid" }
        XCTAssertEqual(requests.count, 2)
        XCTAssertNil(requests.first?.value(forHTTPHeaderField: "X-OMP-Budget"))
        XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "X-OMP-Budget"), "confirm")

        StubURLProtocol.reset()
        StubURLProtocol.handler = { _ in throw URLError(.timedOut) }
        do {
            _ = try await client.sendSessionPrompt(sessionId: "s", type: "prompt", message: "hello")
            XCTFail("A timeout must be reported.")
        } catch {}
        XCTAssertEqual(StubURLProtocol.requests.filter { $0.url?.host == "stub.invalid" }.count, 1)
    }
}
