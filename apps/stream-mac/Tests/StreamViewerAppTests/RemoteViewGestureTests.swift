import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

// The trackpad's gestures over the picture go to the streamed Mac as they are.

private func gestureEvent(_ hidType: Int64, phase: Int64 = 0, _ fields: [(UInt32, Double)] = [], at point: CGPoint) -> NSEvent {
  let event = CGEvent(source: nil)!
  event.type = CGEventType(rawValue: 29)!
  event.location = point
  event.setIntegerValueField(CGEventField(rawValue: 110)!, value: hidType)
  event.setIntegerValueField(CGEventField(rawValue: 132)!, value: phase)
  for (field, value) in fields { event.setDoubleValueField(CGEventField(rawValue: field)!, value: value) }
  return NSEvent(cgEvent: event)!
}

/// The view's middle as a global point: a windowless event's location is the view's.
private var middle: CGPoint { CGPoint(x: 80, y: NSScreen.screens[0].frame.height - 50) }

@MainActor
private func sent(_ view: RemoteView, _ body: () -> Void) -> [String] {
  var out: [String] = []
  view.onInput = {
    switch $0 {
    case let .gesture(g): out.append("\(g.kind.rawValue) \(g.phase?.rawValue ?? "-") \(g.value ?? 0) \(g.dx ?? 0),\(g.dy ?? 0)")
    case let .wheel(w): out.append("wheel \(w.dy == 0 ? 0 : w.dy) \(w.phase?.rawValue ?? "-") \(w.momentum?.rawValue ?? "-")")
    default: break
    }
  }
  body()
  return out
}

@MainActor
@Test func pinchTwistTapAndSwipeGoToTheStreamedMac() {
  // 16:10, the picture's shape before any arrives, so the middle of the view is the middle of it.
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 160, height: 100))
  let out = sent(view) {
    view.magnify(with: gestureEvent(8, phase: 1, [(113, 0)], at: middle))
    view.magnify(with: gestureEvent(8, phase: 2, [(113, 0.25)], at: middle))
    view.magnify(with: gestureEvent(8, phase: 4, [(113, 0)], at: middle))
    view.rotate(with: gestureEvent(5, phase: 2, [(114, 12.5)], at: middle))
    view.smartMagnify(with: gestureEvent(22, at: middle))
    view.swipe(with: gestureEvent(16, [(115, 8)], at: middle))
  }
  #expect(out == ["magnify began 0.0 0.0,0.0", "magnify changed 0.25 0.0,0.0", "magnify ended 0.0 0.0,0.0",
                  "rotate changed 12.5 0.0,0.0", "smartMagnify - 0.0 0.0,0.0", "swipe - 0.0 -1.0,0.0"])
}

@MainActor
@Test func aTrackpadScrollSaysWhenTheFingersAreDownAndWhenItCoasts() {
  // 16:10, the picture's shape before any arrives, so the middle of the view is the middle of it.
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 160, height: 100))
  func scroll(_ dy: Int32, phase: Int64, momentum: Int64) -> NSEvent {
    let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0)!
    event.location = middle
    event.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
    event.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentum)
    return NSEvent(cgEvent: event)!
  }
  let out = sent(view) {
    view.scrollWheel(with: scroll(0, phase: 128, momentum: 0))
    view.scrollWheel(with: scroll(-6, phase: 1, momentum: 0))
    view.scrollWheel(with: scroll(-9, phase: 2, momentum: 0))
    view.scrollWheel(with: scroll(0, phase: 4, momentum: 0))
    view.scrollWheel(with: scroll(-5, phase: 0, momentum: 1))
    view.scrollWheel(with: scroll(-2, phase: 0, momentum: 2))
    view.scrollWheel(with: scroll(0, phase: 0, momentum: 3))
  }
  #expect(out == ["wheel 0.0 mayBegin -", "wheel 6.0 began -", "wheel 9.0 changed -", "wheel 0.0 ended -",
                  "wheel 5.0 - began", "wheel 2.0 - changed", "wheel 0.0 - ended"])
}
