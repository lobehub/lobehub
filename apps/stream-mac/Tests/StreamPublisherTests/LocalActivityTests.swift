import Foundation
import Testing
@testable import StreamPublisher

@Test func recentHardwareInputMeansSomeoneIsThere() {
  #expect(LocalActivity.isActive(hidIdle: 0.4, sinceOurs: []))
  #expect(!LocalActivity.isActive(hidIdle: 4, sinceOurs: []))
}

@Test func inputPostedForTheViewerIsNotSomeoneThere() {
  // The newest input is the one posted here a moment ago.
  #expect(!LocalActivity.isActive(hidIdle: 0.2, sinceOurs: [0.21]))
  // Something newer than ours: a person.
  #expect(LocalActivity.isActive(hidIdle: 0.2, sinceOurs: [1.5]))
}

@Test func theLiveCheckSeesOurOwnInputAsOurs() {
  let activity = LocalActivity(idle: { 0.0 })
  activity.markOurs()
  #expect(!activity.active)
  #expect(LocalActivity(idle: { 0.0 }).active)
}

/// Not every input posted for the viewer reaches the hardware state (a move onto the same point, a
/// key handed to one app): the newest hardware event may be an older post of ours, not a person.
@Test func anOlderPostOfOursIsNotSomeoneAtTheMac() {
  #expect(!LocalActivity.isActive(hidIdle: 1.0, sinceOurs: [0.2, 1.02]))
  #expect(LocalActivity.isActive(hidIdle: 0.6, sinceOurs: [0.2, 1.02]))
}

@Test func theMacRemembersItsRecentPostsOnly() {
  var now: UInt64 = 0
  let activity = LocalActivity(idle: { 1.0 }, clock: { now })
  activity.markOurs()
  now = 800_000_000
  activity.markOurs()
  now = 1_000_000_000
  // The newest hardware event is the first post, a second ago.
  #expect(!activity.active)
}
