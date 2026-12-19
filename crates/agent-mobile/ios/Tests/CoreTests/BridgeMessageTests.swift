import Foundation
import XCTest

@testable import LiveAgentCore

final class BridgeMessageTests: XCTestCase {
    func testTheme() {
        XCTAssertEqual(
            BridgeMessage(json: ##"{"type":"theme","color":"#ff0033","dark":true}"##),
            .theme(red: 1, green: 0, blue: 0.2, dark: true))
        XCTAssertNil(BridgeMessage(json: #"{"type":"theme","color":"red","dark":true}"#))
    }

    func testDownload() {
        XCTAssertEqual(
            BridgeMessage(json: #"{"type":"download","name":"图 1.txt","mime":"text/plain","data":"aGk="}"#),
            .download(name: "图 1.txt", data: Data("hi".utf8)))
        XCTAssertNil(BridgeMessage(json: #"{"type":"download","name":"a","data":"***"}"#))
    }

    func testDownloadNameCannotTraverse() {
        for (name, expected) in [("../../a.txt", ".._.._a.txt"), ("..", "download"), ("", "download")] {
            XCTAssertEqual(
                BridgeMessage(json: #"{"type":"download","name":"\#(name)","data":""}"#),
                .download(name: expected, data: Data()))
        }
    }

    func testFailuresAndUnknownMessages() {
        XCTAssertEqual(
            BridgeMessage(json: #"{"type":"download-failed","reason":"too-large"}"#), .downloadFailed(tooLarge: true))
        XCTAssertEqual(
            BridgeMessage(json: #"{"type":"download-failed","reason":"read"}"#), .downloadFailed(tooLarge: false))
        XCTAssertNil(BridgeMessage(json: #"{"type":"other"}"#))
        XCTAssertNil(BridgeMessage(json: "not json"))
    }
}
