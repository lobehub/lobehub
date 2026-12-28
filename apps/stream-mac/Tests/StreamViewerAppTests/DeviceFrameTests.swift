import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

// iPhone 17 Pro as DeviceBodies lays it out: 438 × 910 points, its screen 402 × 874 at (18, 18).
private let phone = DeviceBody(
  buttons: [.init(length: 64, offset: 221, side: .left), .init(length: 101, offset: 262, side: .right)], fold: nil, height: 910,
  homeButton: nil, model: "iPhone 17 Pro", radius: 80, screen: DeviceScreen(height: 874, radius: 62, width: 402, x: 18, y: 18), width: 438)
private let duo = DeviceBody(
  buttons: [], fold: .init(height: 703, hingeRadius: 8, screen: DeviceScreen(height: 669, radius: 55, width: 951, x: 17, y: 17), width: 985),
  height: 706, homeButton: nil, model: "iPhone Duo", radius: 80, screen: DeviceScreen(height: 678, radius: 59, width: 466, x: 26, y: 14), width: 514)

@Test func theScreenSitsInTheBodyAndTheButtonsStandOutOfItsSides() {
  // Exactly the body's size plus the buttons' room: one point per point.
  let bounds = CGRect(x: 0, y: 0, width: 438 + 12, height: 910 + 12)
  let layout = DeviceFrameLayout.fit(phone, unfolded: false, in: bounds)
  #expect(layout.body == CGRect(x: 6, y: 6, width: 438, height: 910))
  // 18 points in from the top left, AppKit's y up.
  #expect(layout.screen == CGRect(x: 24, y: 6 + 910 - 18 - 874, width: 402, height: 874))
  #expect(layout.screenRadius == 62 && layout.bodyRadius == 80)
  #expect(layout.buttons == [CGRect(x: 3, y: 6 + 910 - 221 - 64, width: 3, height: 64), CGRect(x: 444, y: 6 + 910 - 262 - 101, width: 3, height: 101)])
}

@Test func aScreenNearerTheTopIsDrawnNearerTheTop() {
  var tall = phone
  tall.screen = DeviceScreen(height: 800, radius: 40, width: 402, x: 18, y: 40)
  let layout = DeviceFrameLayout.fit(tall, unfolded: false, in: CGRect(x: 0, y: 0, width: 438 + 12, height: 910 + 12))
  // 40 points below the body's top edge, 70 above its bottom one.
  #expect(layout.screen.maxY == layout.body.maxY - 40 && layout.screen.minY == layout.body.minY + 70)
}

@Test func aFoldableIsShownOpenWhenThePictureIsItsInnerDisplay() {
  #expect(!DeviceFrameLayout.unfolded(duo, picture: CGSize(width: 1398, height: 2034)))
  #expect(DeviceFrameLayout.unfolded(duo, picture: CGSize(width: 2853, height: 2007)))
  #expect(!DeviceFrameLayout.unfolded(phone, picture: CGSize(width: 2853, height: 2007)))
  let open = DeviceFrameLayout.fit(duo, unfolded: true, in: CGRect(x: 0, y: 0, width: 985 + 12, height: 703 + 12))
  #expect(open.screen.size == CGSize(width: 951, height: 669) && open.buttons.isEmpty)
}

private func mouse(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) -> NSEvent {
  NSEvent.mouseEvent(with: type, location: CGPoint(x: x, y: y), modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                     eventNumber: 0, clickCount: 1, pressure: 1)!
}

@MainActor @Test func onADevicesScreenTheMouseIsOneFinger() {
  let view = RemoteView(frame: CGRect(x: 0, y: 0, width: 438 + 36, height: 910 + 36))
  view.deviceBody = phone
  view.touchMode = true
  view.layoutSubtreeIfNeeded()
  var sent: [InputMessage] = []
  view.onInput = { sent.append($0) }
  // On the bezel, outside the screen: nothing.
  view.mouseDown(with: mouse(.leftMouseDown, 10, 10))
  view.mouseUp(with: mouse(.leftMouseUp, 10, 10))
  #expect(sent.isEmpty)
  // Hovering touches nothing; a press, a drag and a release are a finger.
  view.mouseMoved(with: mouse(.mouseMoved, 237, 473))
  view.mouseDown(with: mouse(.leftMouseDown, 237, 473))
  view.mouseDragged(with: mouse(.leftMouseDragged, 237, 400))
  view.mouseUp(with: mouse(.leftMouseUp, 237, 400))
  #expect(sent.map { if case let .touch(t) = $0 { t.phase.rawValue } else { "other" } } == ["down", "move", "up"])
  if case let .touch(down) = sent[0] { #expect(abs(down.points[0].x - 0.5) < 0.01 && abs(down.points[0].y - 0.5) < 0.01) }
  // A Simulator has no wheel; a phone scrolls with it.
  view.scrollWheel(with: mouse(.leftMouseDown, 237, 473))
  #expect(sent.count == 3)
}

@Test func theWindowTakesTheDevicesShapeAtItsHeight() {
  #expect(RemoteWindow.fitted(NSSize(width: 1280, height: 800), aspect: NSSize(width: 1060, height: 790), narrowest: 500) == NSSize(width: 1073, height: 800))
  // A phone: as narrow as the title bar allows, the body in the middle.
  #expect(RemoteWindow.fitted(NSSize(width: 1280, height: 800), aspect: NSSize(width: 468, height: 940), narrowest: 500) == NSSize(width: 500, height: 800))
}

@Test func aPhoneHasBackAndRecentAppsASimulatorDoesNot() {
  #expect(RemoteControls.buttons(for: .android(serial: "x")).map(\.1) == [.back, .home, .appSwitch, .lock, .volumeUp, .volumeDown])
  #expect(RemoteControls.buttons(for: .simulator(udid: "x")).map(\.1) == [.home, .lock, .volumeUp, .volumeDown])
  #expect(RemoteControls.buttons(for: .display).isEmpty)
}
