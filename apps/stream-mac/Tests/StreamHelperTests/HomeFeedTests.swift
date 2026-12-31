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
    ["deviceId": $0, "hostname": $0, "online": true, "lastSeen": "2026-12-31T10:00:00.000Z", "scope": "personal", "platform": "darwin"]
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

@Test func signedOutAsksNothing() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(fetch: server.fetch)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  #expect(server.requests.isEmpty)
  #expect(inbox.all.last?.signedIn == false)
  #expect(inbox.all.last?.devices == [])
}

@Test func aNewSignInIsPushed() {
  let server = FakeServer(); server.answer = answer(["pc"])
  let feed = HomeFeed(fetch: server.fetch)
  let inbox = Inbox(), key = Key()
  feed.subscribe(ObjectIdentifier(key), send: inbox.add)
  flush(feed)
  feed.setConfig(config)
  flush(feed)
  #expect(inbox.all.last?.signedIn == true)
  #expect(inbox.all.last?.devices?.map(\.id) == ["pc"])
  feed.setConfig(nil)
  flush(feed)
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
