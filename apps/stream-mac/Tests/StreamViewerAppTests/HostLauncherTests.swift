import Foundation
import Testing
@testable import StreamViewerApp

@Test func aViewerOpenedWithoutLobeHubStartsItOnceAndWaitsForTheHelper() {
  var tries = 0, launches = 0, waited = 0.0
  let link: Int? = HostLauncher.connect({ tries += 1; return tries >= 4 ? 42 : nil }, launch: { launches += 1 },
                                        attempts: 10, wait: { waited += $0 })
  #expect(link == 42)
  #expect(launches == 1)
  #expect(waited > 0)
}

@Test func aViewerWhoseHelperIsUpConnectsWithoutStartingAnything() {
  var launches = 0
  let link: Int? = HostLauncher.connect({ 7 }, launch: { launches += 1 }, attempts: 10, wait: { _ in })
  #expect(link == 7 && launches == 0)
}

@Test func aHelperThatNeverComesUpIsGivenUpOn() {
  var tries = 0
  let link: Int? = HostLauncher.connect({ tries += 1; return nil }, launch: {}, attempts: 5, wait: { _ in })
  #expect(link == nil)
  #expect(tries == 6)
}
