import CoreGraphics
import Testing
@testable import StreamPublisher

/// Windows that move where they are told, as accessibility would.
private final class Desk {
  var frames: [UInt32: CGRect]
  var refuses: Set<UInt32> = []
  /// Windows that move, but not where they are told (an app that keeps itself on the main screen).
  var strays: Set<UInt32> = []
  /// The window list reports a move this many looks late, as the window server does.
  var lag = 0
  private var stale: [UInt32: (CGRect, Int)] = [:]
  init(_ frames: [UInt32: CGRect]) { self.frames = frames }
  var mover: WindowPlacement.Mover {
    .init(frame: { [unowned self] id in
      if let (old, left) = stale[id], left > 0 { stale[id] = (old, left - 1); return old }
      return frames[id]
    }, setFrame: { [unowned self] id, frame in
      guard !refuses.contains(id), let old = frames[id] else { return false }
      if lag > 0 { stale[id] = (old, lag) }
      frames[id] = strays.contains(id) && frame.minX >= display.minX ? CGRect(origin: .zero, size: frame.size) : frame
      return true
    }, wait: {})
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

@Test func aWindowTheListReportsLateStillCountsAsMovedAndGoesBack() {
  let desk = Desk([1: CGRect(x: 80, y: 795, width: 480, height: 328)])
  desk.lag = 3
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  #expect(placement.adopt(1).map { display.contains($0) } == true)
  #expect(placement.mode == .virtual)
  placement.release(1)
  #expect(desk.frames[1] == CGRect(x: 80, y: 795, width: 480, height: 328))
}

@Test func aWindowThatWillNotGoToTheDisplayGoesBackWhereItWas() {
  let desk = Desk([1: CGRect(x: 80, y: 795, width: 480, height: 328)])
  desk.strays = [1]
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  #expect(placement.adopt(1) == nil)
  #expect(placement.mode == .inPlace)
  #expect(desk.frames[1] == CGRect(x: 80, y: 795, width: 480, height: 328))
}

@Test func aChildWindowThatCameAlongWithItsParentStaysOnTheDisplay() {
  // The parent moved first and took its child along; accessibility moves no child on its own.
  let desk = Desk([1: CGRect(x: 80, y: 795, width: 480, height: 328), 2: CGRect(x: 92, y: 799, width: 66, height: 20)])
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  let parent = placement.adopt(1)
  desk.frames[2] = CGRect(x: parent!.minX + 12, y: parent!.minY + 4, width: 66, height: 20)
  desk.refuses = [2]
  #expect(placement.adopt(2) == desk.frames[2])
  #expect(placement.mode == .virtual)
  placement.release(2)
  placement.release(1)
  #expect(desk.frames[1] == CGRect(x: 80, y: 795, width: 480, height: 328))
}

@Test func theViewerSeesAdoptedWindowsWhereTheyWereMovesIncluded() {
  let desk = Desk([1: CGRect(x: 80, y: 795, width: 480, height: 328), 2: CGRect(x: 92, y: 799, width: 66, height: 20)])
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  let parent = placement.adopt(1)!
  #expect(placement.reported(1, parent) == CGRect(x: 80, y: 795, width: 480, height: 328))
  // The app moves its own window 10 points right there: the viewer sees it move 10 points right.
  #expect(placement.reported(1, parent.offsetBy(dx: 10, dy: 0)) == CGRect(x: 90, y: 795, width: 480, height: 328))
  // A child that came along is where it was beside its parent.
  desk.frames[2] = CGRect(x: parent.minX + 12, y: parent.minY + 4, width: 66, height: 20)
  desk.refuses = [2]
  let child = placement.adopt(2)!
  #expect(placement.reported(2, child) == CGRect(x: 92, y: 799, width: 66, height: 20))
  // A window not adopted is reported as it is.
  #expect(placement.reported(9, CGRect(x: 5, y: 5, width: 10, height: 10)) == CGRect(x: 5, y: 5, width: 10, height: 10))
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

@Test func aNewWindowDoesNotCoverAnOlderWindowThatGrew() throws {
  let desk = Desk([1: CGRect(x: 40, y: 80, width: 500, height: 400),
                   2: CGRect(x: 50, y: 90, width: 700, height: 400)])
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  let first = try #require(placement.adopt(1))
  let enlarged = CGRect(origin: first.origin, size: CGSize(width: 1200, height: 600))
  desk.frames[1] = enlarged
  let second = try #require(placement.adopt(2))
  #expect(!second.intersects(enlarged))
}

@Test func popupOverAnotherWindowKeepsItsOwnParentsOffset() throws {
  let first = CGRect(x: 50, y: 120, width: 700, height: 500)
  let desk = Desk([1: first, 2: CGRect(x: 160, y: 40, width: 700, height: 500)])
  let placement = WindowPlacement(mover: desk.mover, makeDisplay: { display }, closeDisplay: {})
  let host = try #require(placement.adopt(1))
  let neighbour = try #require(placement.adopt(2))
  let menu = CGRect(x: neighbour.minX, y: neighbour.minY, width: 180, height: 170)
  desk.frames[3] = menu
  _ = placement.adopt(3, parent: 1)
  #expect(desk.frames[3] == menu)
  #expect(placement.reported(3, menu) == menu.offsetBy(dx: first.minX - host.minX, dy: first.minY - host.minY))
}
