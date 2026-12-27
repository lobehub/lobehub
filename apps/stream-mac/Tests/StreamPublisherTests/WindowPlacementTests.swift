import CoreGraphics
import Testing
@testable import StreamPublisher

/// Windows that move where they are told, as accessibility would.
private final class Desk {
  var frames: [UInt32: CGRect]
  var refuses: Set<UInt32> = []
  init(_ frames: [UInt32: CGRect]) { self.frames = frames }
  var mover: WindowPlacement.Mover {
    .init(frame: { [unowned self] in frames[$0] }, setFrame: { [unowned self] id, frame in
      guard !refuses.contains(id), frames[id] != nil else { return false }
      frames[id] = frame
      return true
    })
  }
}

private let display = CGRect(x: 3000, y: 0, width: 2560, height: 1600)

@Test func windowsLandOnTheVirtualDisplaySideBySideAndGoBackWhenReleased() {
  let desk = Desk([1: CGRect(x: 10, y: 40, width: 1200, height: 800), 2: CGRect(x: 300, y: 300, width: 900, height: 700),
                   3: CGRect(x: 50, y: 60, width: 1400, height: 600)])
  var made = 0, closed = 0
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { made += 1; return display }, closeDisplay: { closed += 1 })
  let a = placement.adopt(1), b = placement.adopt(2), c = placement.adopt(3)
  #expect(made == 1 && placement.mode == .virtual)
  for frame in [a, b, c] { #expect(frame.map { display.contains($0) } == true) }
  #expect(!a!.intersects(b!) && !a!.intersects(c!) && !b!.intersects(c!))

  placement.release(2)
  #expect(desk.frames[2] == CGRect(x: 300, y: 300, width: 900, height: 700))
  #expect(closed == 0)
  placement.release(1)
  placement.release(3)
  #expect(desk.frames[1] == CGRect(x: 10, y: 40, width: 1200, height: 800) && desk.frames[3] == CGRect(x: 50, y: 60, width: 1400, height: 600))
  #expect(closed == 1) // the display goes with the last window
}

@Test func withoutAVirtualDisplayWindowsStayPut() {
  let desk = Desk([1: CGRect(x: 10, y: 40, width: 600, height: 400)])
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { nil }, closeDisplay: {})
  #expect(placement.adopt(1) == nil)
  #expect(placement.mode == .inPlace)
  #expect(desk.frames[1] == CGRect(x: 10, y: 40, width: 600, height: 400))
}

@Test func aWindowAccessibilityCannotMoveStreamsInPlace() {
  let desk = Desk([1: CGRect(x: 10, y: 40, width: 600, height: 400)])
  desk.refuses = [1]
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  #expect(placement.adopt(1) == nil)
  #expect(placement.mode == .inPlace)
  placement.release(1)
  #expect(desk.frames[1] == CGRect(x: 10, y: 40, width: 600, height: 400))
}

@Test func freeSpotsNeverOverlapAndStayInside() {
  var taken: [CGRect] = []
  for size in [CGSize(width: 700, height: 500), CGSize(width: 900, height: 400), CGSize(width: 500, height: 500), CGSize(width: 1000, height: 600)] {
    let spot = CGRect(origin: WindowPlacement.freeSpot(for: size, in: display, taken: taken), size: size)
    #expect(display.contains(spot))
    #expect(!taken.contains { $0.intersects(spot) })
    taken.append(spot)
  }
}
