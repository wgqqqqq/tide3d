// The runner has its own container. It only sends public XCUITest gestures to
// the signed simulator app. No link against the game or access to its state.
import XCTest

final class HarborTouch: XCTestCase {
    struct Contact: Decodable {
        let x: Double
        let y: Double
        let seconds: Double
    }

    func testOnScreen() throws {
        let app = XCUIApplication(bundleIdentifier: "dev.tide3d.game")
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        let files = FileManager.default
        let dir = files.temporaryDirectory.appendingPathComponent("harbor-SESSION")
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        let deadline = Date().addingTimeInterval(240)
        for i in 0..<120 {
            let request = dir.appendingPathComponent("\(i).json")
            while !files.fileExists(atPath: request.path) {
                if Date() > deadline { return XCTFail("No gesture from the test driver") }
                Thread.sleep(forTimeInterval: 0.04)
            }
            let data = try Data(contentsOf: request)
            if data.isEmpty { return }
            let contact = try JSONDecoder().decode(Contact.self, from: data)
            let point = app.coordinate(withNormalizedOffset: CGVector(dx: contact.x, dy: contact.y))
            if contact.seconds > 0 { point.press(forDuration: contact.seconds) }
            else { point.tap() }
            try Data().write(to: dir.appendingPathComponent("\(i).done"))
        }
        XCTFail("Too many gestures")
    }
}
