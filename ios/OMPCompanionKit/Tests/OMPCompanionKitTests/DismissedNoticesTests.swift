import XCTest
@testable import OMPCompanionKit

final class DismissedNoticesTests: XCTestCase {
    private func notice(_ id: String, _ text: String, kind: String? = nil) -> SessionNotice {
        SessionNotice(id: id, level: "warning", text: text, at: nil, kind: kind)
    }

    func testClosedConfigWarningStaysClosedWhenAnnouncedAgainUntilItsTextChanges() throws {
        var dismissed = DismissedNotices()
        dismissed.insert(notice("a", "OMP config: role 'web'\nunresolved", kind: "omp-config"))
        let restored = try XCTUnwrap(DismissedNotices(rawValue: dismissed.rawValue))
        XCTAssertTrue(restored.contains(notice("b", "OMP config: role 'web'\nunresolved", kind: "omp-config")))
        XCTAssertFalse(restored.contains(notice("c", "OMP config: 2 warnings.", kind: "omp-config")))
    }

    func testOtherNoticesAreClosedOneByOne() {
        var dismissed = DismissedNotices()
        dismissed.insert(notice("a", "Advisor: failed"))
        XCTAssertTrue(dismissed.contains(notice("a", "Advisor: failed")))
        XCTAssertFalse(dismissed.contains(notice("b", "Advisor: failed")))
    }

    func testOldestEntriesDropPastTheLimit() {
        var dismissed = DismissedNotices()
        for i in 0...DismissedNotices.limit { dismissed.insert(notice("\(i)", "x")) }
        XCTAssertFalse(dismissed.contains(notice("0", "x")))
        XCTAssertTrue(dismissed.contains(notice("1", "x")))
        XCTAssertTrue(dismissed.contains(notice("\(DismissedNotices.limit)", "x")))
    }
}
