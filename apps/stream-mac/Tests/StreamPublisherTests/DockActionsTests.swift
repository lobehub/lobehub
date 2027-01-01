import CoreGraphics
import Testing
@testable import StreamPublisher

// The viewer's swipe arrives as how far toward the space on the right the fingers have gone; this
// Mac's Dock gets the same swipe, and slides with it.

private func field(_ event: CGEvent, _ raw: UInt32) -> Int64 { event.getIntegerValueField(CGEventField(rawValue: raw)!) }
private func double(_ event: CGEvent, _ raw: UInt32) -> Double { event.getDoubleValueField(CGEventField(rawValue: raw)!) }

@Test func eachStepOfASwipeIsADockControlEventWithTheGestureEventBesideIt() throws {
  let events = try #require(DockActions.events(phase: 2, progress: 0.25, velocity: 0, modern: true))
  #expect(events.count == 2)
  #expect(field(events[0], 55) == 30)
  #expect(field(events[0], 110) == 23)
  #expect(field(events[0], 132) == 2)
  #expect(double(events[0], 124) == 0.25)
  #expect(field(events[1], 55) == 29)
  // An older Mac's Dock reads the fields alone.
  let older = try #require(DockActions.events(phase: 4, progress: -0.5, velocity: -3, modern: false))
  #expect(older.count == 1)
  #expect(double(older[0], 129) == -3)
}

@Test func theDockCountsInTheFingersDirection() {
  // Toward the space on the right is the fingers going left with natural scrolling.
  #expect(DockActions.raw(0.3, natural: true) == -0.3)
  #expect(DockActions.raw(0.3, natural: false) == 0.3)
}

@Test func theMenusSwitchIsOneWholeSwipeThatSlides() {
  let steps = DockActions.ramp(toTheRight: true)
  #expect(steps.first?.phase == 1)
  #expect(steps.last?.phase == 4)
  let progress = steps.map(\.progress)
  #expect(progress == progress.sorted())
  #expect((progress.last ?? 0) >= 0.5)
  #expect((steps.last?.velocity ?? 0) > 0)
  #expect(DockActions.ramp(toTheRight: false).last.map { $0.velocity < 0 && $0.progress < 0 } == true)
}
