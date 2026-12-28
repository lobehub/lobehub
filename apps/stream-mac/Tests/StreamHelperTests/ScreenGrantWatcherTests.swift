import Foundation
import Testing
@testable import StreamHelper

@Test func aScreenGrantGivenWhileTheHelperRunsIsNoticedWithoutARestart() {
  let clock = ManualClock()
  var allowed = false
  var checks = 0
  let watcher = ScreenGrantWatcher(check: { checks += 1; return allowed }, every: 2, giveUpAfter: 10, after: clock.after)
  var granted = 0
  watcher.onGranted = { granted += 1 }
  watcher.refused()
  // A second refusal while watching starts no second watch.
  watcher.refused()
  clock.tick()
  clock.tick()
  #expect(checks == 2)
  #expect(granted == 0)
  allowed = true
  clock.tick()
  #expect(granted == 1)
  clock.tick()
  #expect(checks == 3)
}

@Test func watchingForTheGrantStopsAfterAWhile() {
  let clock = ManualClock()
  var checks = 0
  let watcher = ScreenGrantWatcher(check: { checks += 1; return false }, every: 2, giveUpAfter: 6, after: clock.after)
  watcher.refused()
  for _ in 0..<10 { clock.tick() }
  #expect(checks == 3)
}

@Test func aHelperMakingWayTellsTheViewerWhy() {
  #expect(HelperSessions.reasonsTold.contains("host_restarting"))
}
