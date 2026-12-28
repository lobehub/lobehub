import CoreGraphics
import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

// The same data and answers as sources/__tests__/simulators.test.ts and deviceBody.test.ts.

@Test func theLaunchdSimOfThatDeviceOnly() {
  let ps = [
    "    1 /sbin/launchd",
    "34360 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/AAAA-1/data/var/run/launchd_bootstrap.plist",
    "86197 launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/BBBB-2/data/var/run/launchd_bootstrap.plist",
    "90001 /usr/bin/grep launchd_sim /Devices/CCCC-3/",
  ].joined(separator: "\n")
  #expect(Simulators.launchdSimPid(ps, udid: "BBBB-2") == 86197)
  #expect(Simulators.launchdSimPid(ps, udid: "AAAA-1") == 34360)
  // A udid that is a prefix of another must not match it.
  #expect(Simulators.launchdSimPid(ps, udid: "BBBB") == nil)
  // Another process naming the device is not its launchd_sim.
  #expect(Simulators.launchdSimPid(ps, udid: "CCCC-3") == nil)
}

@Test func availableIOSSimulatorsBootedFirstWithAReadableRuntime() {
  let listing = """
  {"devices": {
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
      {"isAvailable": true, "name": "iPhone 17 Pro", "state": "Booted", "udid": "A"},
      {"isAvailable": true, "name": "iPad Air", "state": "Shutdown", "udid": "B"},
      {"isAvailable": false, "name": "Broken", "state": "Shutdown", "udid": "C"}],
    "com.apple.CoreSimulator.SimRuntime.watchOS-27-2": [
      {"isAvailable": true, "name": "Apple Watch", "state": "Booted", "udid": "D"}],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      {"isAvailable": true, "name": "iPhone 16", "state": "Booting", "udid": "E"}],
    "com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4": [
      {"isAvailable": true, "name": "iPhone Duo", "state": "Booted", "udid": "F"}]
  }}
  """
  #expect(Simulators.parse(Data(listing.utf8)) == [
    SimulatorEntry(name: "iPhone 17 Pro", runtime: "iOS 27.2", state: .booted, udid: "A"),
    SimulatorEntry(name: "iPhone Duo", runtime: "iOS 27.2", state: .booted, udid: "F"),
    SimulatorEntry(name: "iPhone 16", runtime: "iOS 26.0", state: .booting, udid: "E"),
    SimulatorEntry(name: "iPad Air", runtime: "iOS 27.2", state: .shutdown, udid: "B"),
  ])
  #expect(Simulators.parse(Data("not json".utf8)).isEmpty)
  #expect(Simulators.parse(Data("{}".utf8)).isEmpty)
}

private func chrome(_ inputs: [(String, String, String, Double, Double)], border: (Double, Double, Double) = (18, 18, 18)) -> DeviceBodies.Chrome {
  let json: [String: Any] = [
    "images": ["sizing": ["bottomHeight": border.0, "leftWidth": border.1, "rightWidth": border.1, "topHeight": border.2]],
    "inputs": inputs.map { ["align": $0.2, "anchor": $0.1, "image": $0.0, "name": $0.0, "offsets": ["normal": ["x": $0.3, "y": $0.4]]] },
    "paths": ["simpleOutsideBorder": ["cornerRadiusX": 80]],
  ]
  return try! JSONDecoder().decode(DeviceBodies.Chrome.self, from: JSONSerialization.data(withJSONObject: json))
}

private func display(_ values: [String: Any]) -> DeviceBodies.Display { DeviceBodies.Display(values)! }

@Test func theBezelGoesAroundTheScreenAndTheSideButtonsOnItInPoints() {
  let body = DeviceBodies.layout(
    chrome: chrome([("volume-up", "left", "leading", 8, 221), ("power", "right", "leading", -8, 262)]),
    display: display(["cornerRadiusUL": 62, "height": 2622, "scale": 3, "width": 1206]),
    imageSizes: ["power": CGSize(width: 16, height: 101), "volume-up": CGSize(width: 16, height: 64)], inner: nil, model: "iPhone 17 Pro")
  #expect(body == DeviceBody(
    buttons: [.init(length: 64, offset: 221, side: .left), .init(length: 101, offset: 262, side: .right)], fold: nil, height: 910,
    homeButton: nil, model: "iPhone 17 Pro", radius: 80, screen: DeviceScreen(height: 874, radius: 62, width: 402, x: 18, y: 18), width: 438))
}

@Test func aTrailingTopButtonIsMeasuredFromTheRightAndTheHomeButtonFound() {
  let body = DeviceBodies.layout(
    chrome: chrome([("power", "top", "trailing", -65, 8), ("home", "bottom", "center", 0, -65)], border: (83, 47, 83)),
    display: display(["cornerRadiusUL": 0, "height": 2048, "scale": 2, "width": 1536]),
    imageSizes: ["home": CGSize(width: 50, height: 50), "power": CGSize(width: 60, height: 16)], inner: nil, model: "iPad (9th generation)")
  #expect(body.width == 862)
  #expect(body.buttons == [.init(length: 60, offset: 737, side: .top)])
  #expect(body.homeButton == .init(diameter: 50, y: 1190 - 65 + 25))
}

@Test func aFoldableIsLaidOutClosedAndOpenedOnItsSide() {
  let outer = try! JSONDecoder().decode(DeviceBodies.Chrome.self, from: JSONSerialization.data(withJSONObject: [
    "images": ["sizing": ["bottomHeight": 14, "leftWidth": 26, "rightWidth": 22, "topHeight": 14]], "inputs": [] as [Any],
    "paths": ["simpleOutsideBorder": ["cornerRadiusX": 80]],
  ]))
  let body = DeviceBodies.layout(
    chrome: outer, display: display(["cornerRadiusUL": 8, "cornerRadiusUR": 59, "height": 2034, "scale": 3, "width": 1398]),
    imageSizes: [:],
    inner: (chrome([], border: (17, 17, 17)), display(["cornerRadiusUL": 55, "cornerRadiusUR": 55, "height": 2853, "scale": 3, "width": 2007])),
    model: "iPhone Duo")
  #expect(body.height == 706 && body.width == 514 && body.screen.radius == 59 && body.screen.x == 26 && body.screen.y == 14)
  #expect(body.fold == .init(height: 703, hingeRadius: 8, screen: DeviceScreen(height: 669, radius: 55, width: 951, x: 17, y: 17), width: 985))
}

@Test func theMediaBoxIsThePageSize() {
  #expect(DeviceBodies.pdfPageSize("/Type /Page /MediaBox [0 0 16 101] >>") == CGSize(width: 16, height: 101))
  #expect(DeviceBodies.pdfPageSize("not a pdf") == nil)
}

@Test func aRenamedSimulatorLeadsToItsDeviceType() {
  let json = #"{"devices": {"iOS-27-2": [{"deviceTypeIdentifier": "type.A", "name": "Mine", "udid": "U1"}]}, "devicetypes": [{"bundlePath": "/Types/A.simdevicetype", "identifier": "type.A", "name": "iPhone 17"}]}"#
  #expect(DeviceBodies.deviceType(Data(json.utf8), udid: "U1")?.name == "iPhone 17")
  #expect(DeviceBodies.deviceType(Data(json.utf8), udid: "U2") == nil)
}

@Test func viewerInputBecomesSimulatorHIDCommands() {
  let touch = InputMessage.touch(.init(phase: .down, points: [.init(x: 0.25, y: 0.5)]))
  #expect(SimulatorCommands.commands(for: touch, panel: .init()) == [.touch(phase: 0, points: [CGPoint(x: 0.25, y: 0.5)], screenId: 0)])
  // A foldable's inner display is held upright but shown on its side.
  #expect(SimulatorCommands.commands(for: touch, panel: .init(screenId: 2, sideways: true))
    == [.touch(phase: 0, points: [CGPoint(x: 0.5, y: 0.75)], screenId: 2)])
  #expect(SimulatorCommands.commands(for: .button(.init(name: .home, phase: .down)), panel: .init()) == [.button(usage: 0x40, down: true)])
  #expect(SimulatorCommands.commands(for: .button(.init(name: .back, phase: .down)), panel: .init()).isEmpty)
  #expect(SimulatorCommands.commands(for: .key(.init(code: "KeyA", phase: .up)), panel: .init()) == [.key(usage: 0x04, down: false)])
  #expect(SimulatorCommands.commands(for: .key(.init(code: "Digit0", phase: .down)), panel: .init()) == [.key(usage: 0x27, down: true)])
  #expect(SimulatorCommands.commands(for: .key(.init(code: "F12", phase: .down)), panel: .init()) == [.key(usage: 0x45, down: true)])
  #expect(SimulatorCommands.commands(for: .mouseMove(.init(x: 0.1, y: 0.1)), panel: .init()).isEmpty)
}
