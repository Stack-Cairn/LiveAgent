import Foundation
import XCTest

@testable import LiveAgentCore

/// Runs the cases in `test/gateway-address-cases.json`.
final class GatewayAddressTests: XCTestCase {
    private struct Cases: Decodable {
        struct Parse: Decodable {
            let input: String
            let origin: String?
            let publicCleartext: Bool?
        }
        struct Navigate: Decodable {
            let gateway: String
            let url: String
            let action: String
        }
        let parse: [Parse]
        let navigate: [Navigate]
    }

    private func loadCases() throws -> Cases {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // CoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // agent-mobile
            .appendingPathComponent("test/gateway-address-cases.json")
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
    }

    func testParsesAddresses() throws {
        let cases = try loadCases().parse
        XCTAssertFalse(cases.isEmpty)
        for item in cases {
            let address = GatewayAddress.parse(item.input)
            XCTAssertEqual(address?.origin, item.origin, "origin of <\(item.input)>")
            XCTAssertEqual(
                address?.isPublicCleartext ?? false, item.publicCleartext ?? false, "cleartext of <\(item.input)>")
            if let address { XCTAssertEqual(GatewayAddress.parse(address.origin), address) }
        }
    }

    func testDecidesNavigation() throws {
        let cases = try loadCases().navigate
        XCTAssertFalse(cases.isEmpty)
        for item in cases {
            let gateway = try XCTUnwrap(GatewayAddress.parse(item.gateway))
            XCTAssertEqual(
                decideNavigation(gateway: gateway, url: item.url).rawValue, item.action,
                "<\(item.url)> from \(gateway.origin)")
        }
    }
}
