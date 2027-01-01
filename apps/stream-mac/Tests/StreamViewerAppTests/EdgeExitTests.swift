import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

// A quick move out of the window ends short of the picture's edge: a Dock hiding there never saw the
// pointer arrive. The other pointer goes on to where this one left.

private let bounds = CGRect(x: 0, y: 0, width: 160, height: 100)

@Test func aMoveOutGoesOnToWhereItCrossedTheEdge() {
  #expect(EdgeExit.crossing(from: .init(x: 80, y: 30), to: .init(x: 80, y: -20), bounds: bounds) == .init(x: 80, y: 0))
  #expect(EdgeExit.crossing(from: .init(x: 150, y: 50), to: .init(x: 170, y: 60), bounds: bounds) == .init(x: 160, y: 55))
}

@Test func aMovePastTwoSidesDoesNotEndInTheCorner() {
  // Down and a little right, far enough to be right of the view too: it left by the bottom.
  let edge = EdgeExit.crossing(from: .init(x: 140, y: 20), to: .init(x: 180, y: -60), bounds: bounds)
  #expect(edge == .init(x: 150, y: 0))
}

@Test func aPointerTakenByAViewOnTopCrossedNoEdge() {
  #expect(EdgeExit.crossing(from: .init(x: 80, y: 30), to: .init(x: 80, y: 40), bounds: bounds) == nil)
}

private func event(_ type: NSEvent.EventType, _ x: Double, _ y: Double) -> NSEvent {
  type == .mouseExited
    ? NSEvent.enterExitEvent(with: type, location: .init(x: x, y: y), modifierFlags: [], timestamp: 0, windowNumber: 0,
                             context: nil, eventNumber: 0, trackingNumber: 0, userData: nil)!
    : NSEvent.mouseEvent(with: type, location: .init(x: x, y: y), modifierFlags: [], timestamp: 0, windowNumber: 0,
                         context: nil, eventNumber: 0, clickCount: 0, pressure: 0)!
}

@MainActor private func moves(_ view: RemoteView, _ body: () -> Void) -> [CGPoint] {
  var out: [CGPoint] = []
  view.onInput = { if case let .mouseMove(m) = $0 { out.append(.init(x: m.x, y: m.y)) } }
  body()
  return out
}

@MainActor @Test func leavingByTheBottomTakesTheOtherPointerToTheBottomEdge() {
  let view = RemoteView(frame: bounds)
  let out = moves(view) {
    view.mouseMoved(with: event(.mouseMoved, 80, 30))
    view.mouseExited(with: event(.mouseExited, 80, -15))
  }
  #expect(out == [.init(x: 0.5, y: 0.7), .init(x: 0.5, y: 1)])
}

@MainActor @Test func aPhoneHasNoPointerToTakeToTheEdge() {
  let view = RemoteView(frame: bounds)
  view.touchMode = true
  let out = moves(view) {
    view.mouseMoved(with: event(.mouseMoved, 80, 30))
    view.mouseExited(with: event(.mouseExited, 80, -15))
  }
  #expect(out.isEmpty)
}
