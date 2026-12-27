import Foundation
import Testing
@testable import StreamPublisher

@Test func recentHardwareInputMeansSomeoneIsThere() {
  #expect(LocalActivity.isActive(hidIdle: 0.4, sinceOurs: nil))
  #expect(!LocalActivity.isActive(hidIdle: 4, sinceOurs: nil))
}

@Test func inputPostedForTheViewerIsNotSomeoneThere() {
  // The newest input is the one posted here a moment ago.
  #expect(!LocalActivity.isActive(hidIdle: 0.2, sinceOurs: 0.21))
  // Something newer than ours: a person.
  #expect(LocalActivity.isActive(hidIdle: 0.2, sinceOurs: 1.5))
}

@Test func theLiveCheckSeesOurOwnInputAsOurs() {
  let activity = LocalActivity(idle: { 0.0 })
  activity.markOurs()
  #expect(!activity.active)
  #expect(LocalActivity(idle: { 0.0 }).active)
}
