import Foundation
import Testing
@testable import StreamHelper

// A viewer may ask for the Dock to stay shown. The person's own setting must come back however that
// ends. These run on a Dock of their own, never this Mac's.

private final class FakeDock: @unchecked Sendable {
  private let lock = NSLock()
  private var _hides: Bool
  private var _sets: [Bool] = []
  private var _fullScreen = false
  init(hides: Bool) { _hides = hides }
  var hides: Bool { lock.withLock { _hides } }
  var sets: [Bool] { lock.withLock { _sets } }
  /// A full screen app is in front: the real Dock ignores the call then, and answers as if it had not.
  var fullScreen: Bool { get { lock.withLock { _fullScreen } } set { lock.withLock { _fullScreen = newValue } } }
  var calls: DockAutoHide {
    DockAutoHide(get: { self.hides }, set: { on in
      self.lock.withLock { if !self._fullScreen { self._hides = on; self._sets.append(on) } }
    })
  }
}

private func file() -> String { NSTemporaryDirectory() + "dock-" + UUID().uuidString }

@Test func aHidingDockIsShownAndHidesAgainAfterwards() throws {
  let dock = FakeDock(hides: true), path = file()
  let loan = try #require(DockLoan(file: path, dock: dock.calls, wait: false))
  #expect(loan.begin())
  #expect(!dock.hides)
  loan.end()
  #expect(dock.hides)
  loan.end()
  #expect(dock.sets == [false, true])
}

@Test func aDockAlwaysShownIsLeftAlone() throws {
  let dock = FakeDock(hides: false)
  let loan = try #require(DockLoan(file: file(), dock: dock.calls, wait: false))
  #expect(!loan.begin())
  loan.end()
  #expect(dock.sets.isEmpty)
}

// Taking a lock just let go waits: a process another test is starting holds its copy until exec.
@Test func aLoanItsProcessNeverEndedIsSettledByTheNextOne() throws {
  let dock = FakeDock(hides: true), path = file()
  do { #expect(try #require(DockLoan(file: path, dock: dock.calls, wait: false)).begin()) } // killed here
  #expect(!dock.hides)
  try #require(DockLoan(file: path, dock: dock.calls, wait: true)).end()
  #expect(dock.hides)
}

@Test func aViewerBackAfterACrashStillGivesTheSettingBack() throws {
  let dock = FakeDock(hides: true), path = file()
  do { #expect(try #require(DockLoan(file: path, dock: dock.calls, wait: false)).begin()) }
  // The Dock is shown now, which is not the person's setting.
  let next = try #require(DockLoan(file: path, dock: dock.calls, wait: true))
  #expect(next.begin())
  next.end()
  #expect(dock.hides)
}

@Test func aLoanUnderWayIsNotSettledByAnotherProcess() throws {
  let dock = FakeDock(hides: true), path = file()
  let loan = try #require(DockLoan(file: path, dock: dock.calls, wait: false))
  #expect(loan.begin())
  #expect(DockLoan(file: path, dock: dock.calls, wait: false) == nil)
  #expect(!dock.hides)
}

@Test func hidingSwitchedBackOnMeanwhileStaysAsThePersonSetIt() throws {
  let dock = FakeDock(hides: true)
  let loan = try #require(DockLoan(file: file(), dock: dock.calls, wait: false))
  #expect(loan.begin())
  dock.calls.set(true)
  loan.end()
  #expect(dock.sets == [false, true])
}

@Test func aLoanEndingBehindAFullScreenAppIsOwedUntilTheDockListens() throws {
  let dock = FakeDock(hides: true), path = file()
  let loan = try #require(DockLoan(file: path, dock: dock.calls, wait: false))
  #expect(loan.begin())
  dock.fullScreen = true
  #expect(!loan.end())
  #expect(!dock.hides)
  dock.fullScreen = false
  #expect(loan.end())
  #expect(dock.hides)
  #expect(try Data(contentsOf: URL(fileURLWithPath: path)).isEmpty)
}

@Test func aLoanBegunBehindAFullScreenAppShowsTheDockOnceItListens() throws {
  let dock = FakeDock(hides: true)
  dock.fullScreen = true
  let loan = try #require(DockLoan(file: file(), dock: dock.calls, wait: false))
  #expect(loan.begin())
  #expect(!loan.show())
  dock.fullScreen = false
  #expect(loan.show())
  #expect(!dock.hides)
  #expect(loan.end())
  #expect(dock.hides)
}

@Test func theDockStaysShownUntilTheLastViewerLeaves() {
  final class Log: @unchecked Sendable { var lines: [String] = [] }
  let log = Log()
  let keeper = DockKeeper(hold: {
    log.lines.append("show")
    return { log.lines.append("back") }
  })
  let first = keeper.viewer(), second = keeper.viewer()
  first(true)
  second(true)
  first(false)
  #expect(log.lines == ["show"])
  second(false)
  #expect(log.lines == ["show", "back"])
  second(false)
  first(true)
  #expect(log.lines == ["show", "back", "show"])
}
