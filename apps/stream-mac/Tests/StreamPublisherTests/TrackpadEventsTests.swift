import AppKit
import MacMediaFacade
import StreamProtocol
import Testing
@testable import StreamPublisher

// What AppKit on the streamed Mac makes of the events the publisher posts: the same events a
// trackpad gives it, so a pinch zooms, a two-finger scroll bounces and a swipe goes back.

@Test func aPinchIsTheMagnifyEventATrackpadMakes() {
  let event = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.magnify, phase: .changed, value: 0.25, swipeX: 0, swipeY: 0))!
  #expect(event.type == .magnify)
  #expect(event.magnification == 0.25)
  #expect(event.phase == .changed)
  let began = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.magnify, phase: .began, value: 0, swipeX: 0, swipeY: 0))!
  #expect(began.phase == .began)
  let ended = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.magnify, phase: .ended, value: 0, swipeX: 0, swipeY: 0))!
  #expect(ended.phase == .ended)
}

@Test func aTwistIsTheRotateEventATrackpadMakes() {
  let event = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.rotate, phase: .changed, value: 12.5, swipeX: 0, swipeY: 0))!
  #expect(event.type == .rotate)
  #expect(event.rotation == 12.5)
  #expect(event.phase == .changed)
}

@Test func aTwoFingerDoubleTapIsSmartMagnify() {
  let event = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.smartMagnify, phase: .none, value: 0, swipeX: 0, swipeY: 0))!
  #expect(event.type == .smartMagnify)
}

@Test func aSwipeGoesTheWayTheFingersWent() {
  for (dx, dy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
    let event = NSEvent(cgEvent: LHDisplayInput.gestureEvent(.swipe, phase: .none, value: 0, swipeX: dx, swipeY: dy))!
    #expect(event.type == .swipe)
    #expect(event.deltaX == dx && event.deltaY == dy, "swipe \(dx),\(dy)")
  }
}

@Test func aTrackpadScrollKeepsItsPhasesAndMomentum() {
  let fingers = NSEvent(cgEvent: LHDisplayInput.scrollEvent(dx: 0, dy: 10, phase: .began, momentum: .none))!
  #expect(fingers.phase == .began)
  #expect(fingers.momentumPhase == [])
  #expect(fingers.hasPreciseScrollingDeltas)
  #expect(fingers.scrollingDeltaY == -10) // the browser's sign: positive dy scrolls down the page
  for (phase, expected) in [(LHInputPhase.changed, NSEvent.Phase.changed), (.ended, .ended), (.cancelled, .cancelled), (.mayBegin, .mayBegin)] {
    #expect(NSEvent(cgEvent: LHDisplayInput.scrollEvent(dx: 0, dy: 0, phase: phase, momentum: .none))!.phase == expected)
  }
  for (momentum, expected) in [(LHMomentumPhase.began, NSEvent.Phase.began), (.changed, .changed), (.ended, .ended)] {
    let coasting = NSEvent(cgEvent: LHDisplayInput.scrollEvent(dx: 0, dy: 4, phase: .none, momentum: momentum))!
    #expect(coasting.momentumPhase == expected)
    #expect(coasting.phase == [])
  }
  // A mouse wheel has neither.
  let wheel = NSEvent(cgEvent: LHDisplayInput.scrollEvent(dx: 0, dy: 16, phase: .none, momentum: .none))!
  #expect(wheel.phase == [] && wheel.momentumPhase == [])
}

private final class Recorder: PointerKeyboard, @unchecked Sendable {
  var seen: [String] = []
  func move(x: Double, y: Double) {}
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) {}
  func wheel(dx: Double, dy: Double, x: Double, y: Double, phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?) {
    seen.append("wheel \(dy) \(phase?.rawValue ?? "-") \(momentum?.rawValue ?? "-") at \(x),\(y)")
  }
  func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double) {
    seen.append("\(gesture.kind.rawValue) \(gesture.phase?.rawValue ?? "-") \(gesture.value ?? 0) at \(x),\(y)")
  }
  func key(_ keyCode: UInt16, down: Bool) {}
  func close() {}
}

@Test func gesturesAndScrollPhasesReachTheMacWhereThePointerIs() {
  let input = Recorder()
  let map: (Double, Double) -> (x: Double, y: Double)? = { (100 + $0 * 200, 50 + $1 * 100) }
  InputBridge.apply(.gesture(.init(kind: .magnify, phase: .changed, value: 0.1, x: 0.5, y: 0.5)), to: input, map: map)
  InputBridge.apply(.gesture(.init(kind: .smartMagnify, x: 0, y: 1)), to: input, map: map)
  InputBridge.apply(.wheel(.init(dx: 0, dy: 6, x: 0.5, y: 0.5, phase: .changed)), to: input, map: map)
  InputBridge.apply(.wheel(.init(dx: 0, dy: 2, x: 0.5, y: 0.5, momentum: .ended)), to: input, map: map)
  // Outside the streamed window: dropped, like a click there.
  InputBridge.apply(.gesture(.init(kind: .rotate, phase: .began, value: 0, x: 0.5, y: 0.5)), to: input, map: { _, _ in nil })
  #expect(input.seen == ["magnify changed 0.1 at 200.0,100.0", "smartMagnify - 0.0 at 100.0,150.0",
                         "wheel 6.0 changed - at 200.0,100.0", "wheel 2.0 - ended at 200.0,100.0"])
}
