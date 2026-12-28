import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

@Test func aPoppedOutWindowStartsWhereItWasInTheViewer() {
  let screen = CGRect(x: 0, y: 0, width: 1728, height: 1080)
  let frame = FusionWindow.anchoredFrame(WindowFrame(x: 900, y: 300, width: 800, height: 600), at: CGPoint(x: 400, y: 900), screen: screen)
  #expect(frame == CGRect(x: 400, y: 300, width: 800, height: 600))
}

@Test func aPoppedOutWindowStaysOnTheScreen() {
  let screen = CGRect(x: 0, y: 0, width: 1728, height: 1080)
  let frame = FusionWindow.anchoredFrame(WindowFrame(x: 0, y: 0, width: 800, height: 600), at: CGPoint(x: 1500, y: 200), screen: screen)
  #expect(frame == CGRect(x: 928, y: 0, width: 800, height: 600))
}

@Test func theClipRadiusHidesTheBlackFringeOfAMeasuredCorner() {
  // 16-point corners read about 15.4 off an encoded picture.
  #expect(PictureProbe.clipRadius(15.36) == 17)
  #expect(PictureProbe.clipRadius(16) == 17)
}

@MainActor @Test func aRemoteDragIsTakenOverOnTheNextMove() throws {
  let view = RemoteView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
  view.windowId = 7
  var sent: [InputMessage] = []
  view.onInput = { sent.append($0) }
  var tookOver = false
  view.onLocalDrag = { tookOver = true }
  func mouse(_ type: NSEvent.EventType) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: NSPoint(x: 100, y: 100), modifierFlags: [], timestamp: 0, windowNumber: 0,
                       context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }
  view.mouseDown(with: mouse(.leftMouseDown))
  #expect(view.remoteLeftHeld)
  view.takeOverRemoteDrag()
  sent = []
  view.mouseDragged(with: mouse(.leftMouseDragged))
  #expect(tookOver)
  #expect(!view.remoteLeftHeld)
  // The other Mac gets the button back up, and no move.
  guard case let .mouse(up) = try #require(sent.first) else { Issue.record("not a mouse message: \(sent)"); return }
  #expect(up.phase == .up && up.button == .left)
  #expect(sent.count == 1)
}
