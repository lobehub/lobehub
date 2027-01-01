import StreamProtocol
import Testing
@testable import StreamHelper

// A Dock swipe as the session tap sees it (three or four fingers, as System Settings has it). In full
// screen the viewer takes it from this Mac and the other one does what it stands for.

private func ev(_ phase: DockSwipeEvent.Phase, motion: Int = DockSwipeEvent.horizontal, progress: Double = 0,
                vx: Double = 0, vy: Double = 0, hardware: Bool = true) -> DockSwipeEvent {
  DockSwipeEvent(phase: phase, motion: motion, progress: progress, velocityX: vx, velocityY: vy, fromHardware: hardware)
}

private func swipe(_ phase: InputMessage.Gesture.Phase, _ value: Double, velocity: Double? = nil) -> InputMessage.Gesture {
  InputMessage.Gesture(kind: .spaceSwipe, phase: phase, value: value, velocity: velocity, x: 0.5, y: 0.5)
}

@Test func aSwipeToTheSideFollowsTheFingersOnTheOtherMac() {
  // Natural scrolling off: the Dock's progress already counts toward the space on the right.
  var reader = DockSwipeReader(closesWithEnded: true, natural: false)
  #expect(reader.read(ev(.began, progress: 0.01)) == .init(.swallow, swipe(.began, 0.01)))
  #expect(reader.read(ev(.changed, progress: 0.2)) == .init(.swallow, swipe(.changed, 0.2)))
  // The Dock still hears the end, with nothing left to do, so it closes the gesture it began.
  #expect(reader.read(ev(.ended, progress: 0.4, vx: 3)) == .init(.passStill, swipe(.ended, 0.4, velocity: 3)))
  #expect(reader.companion() == .pass)
}

@Test func withNaturalScrollingTheFingersGoTheOtherWay() {
  var reader = DockSwipeReader(closesWithEnded: false, natural: true)
  _ = reader.read(ev(.began))
  #expect(reader.read(ev(.changed, progress: 0.2)) == .init(.swallow, swipe(.changed, -0.2)))
  #expect(reader.read(ev(.ended, progress: 0.3, vx: 2)) == .init(.swallow, swipe(.ended, -0.3, velocity: -2)))
}

@Test func aCancelledSwipeIsCancelledThereToo() {
  var reader = DockSwipeReader(closesWithEnded: false, natural: false)
  _ = reader.read(ev(.began))
  #expect(reader.companion() == .swallow)
  #expect(reader.read(ev(.cancelled, progress: 0.1)) == .init(.swallow, swipe(.cancelled, 0.1)))
  #expect(reader.read(ev(.changed, progress: 0.3)) == .init(.pass))
}

@Test func upAndDownAreMissionControlAndAppExpose() {
  func single(_ kind: InputMessage.Gesture.Kind) -> InputMessage.Gesture { .init(kind: kind, x: 0.5, y: 0.5) }
  var up = DockSwipeReader(closesWithEnded: false, natural: false)
  _ = up.read(ev(.began, motion: DockSwipeEvent.vertical))
  #expect(up.read(ev(.changed, motion: DockSwipeEvent.vertical, progress: -0.05)) == .init(.swallow, single(.missionControl)))
  // One a swipe, however far the fingers go.
  #expect(up.read(ev(.changed, motion: DockSwipeEvent.vertical, progress: -0.3)) == .init(.swallow))
  var down = DockSwipeReader(closesWithEnded: false, natural: false)
  _ = down.read(ev(.began, motion: DockSwipeEvent.vertical))
  #expect(down.read(ev(.changed, motion: DockSwipeEvent.vertical, progress: 0.05)) == .init(.swallow, single(.appExpose)))
}

@Test func aSwipeItDidNotBeginIsLeftToTheDock() {
  var reader = DockSwipeReader(closesWithEnded: false, natural: false)
  // Posted by an app (ours on the other Mac included), not the trackpad.
  #expect(reader.read(ev(.began, hardware: false)) == .init(.pass))
  #expect(reader.read(ev(.changed, progress: 0.3)) == .init(.pass))
  #expect(reader.read(ev(.ended)) == .init(.pass))
  #expect(reader.companion() == .pass)
  // A pinch the Dock reads (Launchpad, show Desktop) stays this Mac's.
  #expect(reader.read(ev(.began, motion: 3)) == .init(.pass))
}

@Test func theKeysAskForTheSwipesOnlyInFullScreen() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap, after: { _, _ in })
  _ = keys.want(owner: 1, pid: 42)
  _ = keys.want(owner: 1, pid: 42, gestures: true)
  #expect(tap.gestures == [false, true])
}

@Test func aSwipeGoesToTheWindowHoldingTheKeys() {
  let tap = FakeKeyTap()
  let keys = SystemKeys(tap: tap, after: { _, _ in })
  var heard: [(AnyHashable, InputMessage.Gesture.Kind)] = []
  keys.onGesture = { heard.append(($0, $1.kind)) }
  _ = keys.want(owner: 7, pid: 42, gestures: true)
  tap.onGesture?(.init(kind: .missionControl, x: 0.5, y: 0.5))
  keys.release(owner: 7)
  tap.onGesture?(.init(kind: .appExpose, x: 0.5, y: 0.5))
  #expect(heard.map(\.0) == [7])
  #expect(heard.map(\.1) == [.missionControl])
}

/// The helper's own SystemKeys, made in its initializer, tells the viewer windows: about a permission
/// allowed later and about the swipes.
@Test func theHelpersOwnKeysAreWiredToItsViewers() {
  let viewers = HelperViewers(send: { _ in })
  defer { viewers.endAll(reason: "test") }
  viewers.queue.sync {
    #expect(viewers.systemKeys.onGesture != nil)
    #expect(viewers.systemKeys.onChange != nil)
  }
}
