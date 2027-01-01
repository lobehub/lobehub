import Foundation
import StreamLink
import Testing
@testable import StreamHelper

private final class Inbox: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [ViewerLinkMessage] = []
  func add(_ message: ViewerLinkMessage) { lock.withLock { items.append(message) } }
  var all: [ViewerLinkMessage] { lock.withLock { items } }
}

private final class FakeServer: @unchecked Sendable {
  private let lock = NSLock()
  private var _requests: [URLRequest] = []
  var answer: Data?
  var requests: [URLRequest] { lock.withLock { _requests } }
  func fetch(_ request: URLRequest, _ done: @escaping @Sendable (Data?) -> Void) {
    lock.withLock { _requests.append(request) }
    done(answer)
  }
}

private let config = HelperGatewayConfig(deviceId: "self", gatewayUrl: "wss://gw", serverUrl: "https://app.example.com", token: "t1", userId: "u")

private func answer(_ ids: [String]) -> Data {
  try! JSONSerialization.data(withJSONObject: ["result": ["data": ["json": ids.map {
    ["deviceId": $0, "hostname": $0, "online": true, "lastSeen": "2026-12-31T10:00:00.000Z", "scope": "personal", "platform": "darwin",
     "metadata": ["streaming": "1"], "channels": [["channel": "desktop"]]]
  }]]])
}

private func flush(_ feed: HomeFeed) { for _ in 0..<3 { feed.queue.sync {} } }

private final class Key {}

@Test func aSubscriberGetsTheComputers() {
  let server = FakeServer(); server.answer = answer(["pc", "self"])
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  let last = inbox.all.last
  #expect(last?.type == "devices")
  #expect(last?.signedIn == true)
  #expect(last?.devices?.map(\.id) == ["pc"])
  #expect(server.requests.first?.value(forHTTPHeaderField: "Oidc-Auth") == "t1")
}

@Test func beforeLobeHubHandsOverItsSignInNothingIsSaid() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(signInGrace: 60, fetch: server.fetch)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  #expect(server.requests.isEmpty)
  #expect(inbox.all.isEmpty)
}

@Test func noSignInAfterTheGraceIsSignedOut() async throws {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(signInGrace: 0.05, fetch: server.fetch)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  try await Task.sleep(for: .milliseconds(200))
  flush(feed)
  #expect(server.requests.isEmpty)
  #expect(inbox.all.last?.signedIn == false)
  #expect(inbox.all.last?.devices == [])
}

@Test func aSignInThatDropsBrieflyKeepsTheList() async throws {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(signInGrace: 0.2, fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  feed.setConfig(nil)
  flush(feed)
  feed.setConfig(config)
  try await Task.sleep(for: .milliseconds(400))
  flush(feed)
  #expect(!inbox.all.contains { $0.signedIn == false })
  #expect(inbox.all.last?.devices?.map(\.id) == ["pc"])
}

@Test func aNewTokenReadsAgainWhenNothingWasRead() {
  let server = FakeServer(); server.answer = nil
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  server.answer = answer(["pc"])
  var next = config; next.token = "t2"
  feed.setConfig(next)
  flush(feed)
  #expect(inbox.all.last?.devices?.map(\.id) == ["pc"])
  #expect(server.requests.last?.value(forHTTPHeaderField: "Oidc-Auth") == "t2")
}

@Test func aNewSignInIsPushed() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(signInGrace: 0, fetch: server.fetch)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  feed.setConfig(config)
  flush(feed)
  #expect(inbox.all.last?.signedIn == true)
  #expect(inbox.all.last?.devices?.map(\.id) == ["pc"])
  feed.setConfig(nil)
  flush(feed)
  for _ in 0..<20 where inbox.all.last?.signedIn != false { Thread.sleep(forTimeInterval: 0.01); flush(feed) }
  #expect(inbox.all.last?.signedIn == false)
}

@Test func aFailedAnswerKeepsTheListShown() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  server.answer = Data("{\"error\":{}}".utf8)
  feed.refresh()
  flush(feed)
  #expect(inbox.all.last?.devices?.map(\.id) == ["pc"])
}

@Test func aFailureWithNothingShownSaysSo() {
  let server = FakeServer(); server.answer = nil
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  #expect(inbox.all.last?.reason == "unavailable")
}

@Test func anUnsubscribedLinkHearsNoMore() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  let count = inbox.all.count
  feed.unsubscribe(ObjectIdentifier(key))
  feed.refresh()
  flush(feed)
  #expect(inbox.all.count == count)
  #expect(!feed.hasSubscribers)
}

@Test func aComputerThisDeviceHoldsACredentialForShowsPaired() {
  let server = FakeServer(); server.answer = answer(["air", "pc"])
  let feed = HomeFeed(fetch: server.fetch)
  feed.setConfig(config)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  #expect(inbox.all.last?.devices?.map(\.paired) == [false, false])
  // A pairing saved a credential: the pages hear it without waiting for the next read.
  let reads = server.requests.count
  feed.setPaired(["air"])
  flush(feed)
  #expect(inbox.all.last?.devices?.map(\.paired) == [true, false])
  #expect(server.requests.count == reads)
  // The same set again says nothing new.
  let said = inbox.all.count
  feed.setPaired(["air"])
  flush(feed)
  #expect(inbox.all.count == said)
}
