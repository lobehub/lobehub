import Foundation
import StreamGateway
import StreamLink
import StreamProtocol
import StreamPublisher
import Testing
@testable import StreamHelper

/// A native viewer ("studio") and a native publisher ("air") on loopback, each signing with its own
/// key through a fake app, over a relay standing in for the gateway.
private struct Pair {
  let relay = FakeRelay()
  let viewers: HelperViewers
  let sessions: HelperSessions
  let viewing = FakeAuthority(own: "studio")
  let publishing = FakeAuthority(own: "air")
  let server: FrameServer
  let app: FrameSocket
  let received = Received()

  init() throws {
    let relay = relay
    viewers = HelperViewers(send: { relay.fromViewer($0) })
    viewers.bindAddress = "127.0.0.1"
    viewers.identity = viewing
    sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
      DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
    })
    sessions.bindAddress = "127.0.0.1"
    sessions.identity = publishing
    sessions.requestConsent = { _, _, _, _, _ in ConsentResult(granted: true, credential: nil) }
    relay.viewers = viewers
    relay.sessions = sessions
    let path = NSTemporaryDirectory() + "lh-id-\(UUID().uuidString.prefix(6)).sock"
    let viewers = viewers
    server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
    app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.app")))
    let received = received
    app.onFrame = { received.add($0) }
    app.start()
  }

  func close() {
    sessions.endAll(reason: "test")
    viewers.endAll(reason: "test")
    server.close()
  }
}

@Test func twoMacsThatSignConnectAndShowTheSameDigits() async throws {
  let pair = try Pair()
  defer { pair.close() }
  pair.app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { pair.received.messages.contains { $0.type == "control-open" } }
  #expect(pair.viewing.pins == ["air"])
  // The viewer's key is pinned by the app once the person at the Mac allowed it, not by its answer.
  #expect(pair.publishing.pins.isEmpty)
  try await eventually { pair.received.messages.contains { $0.type == "identity" && $0.pairingCode != nil } }
  let identity = try #require(pair.received.messages.last { $0.type == "identity" })
  #expect(identity.state == "verified")
  #expect(identity.pairingCode == StreamIdentityFields.pairingCode(
    publisherKey: pair.publishing.publicKey, sessionId: try #require(identity.sessionId), viewerKey: pair.viewing.publicKey))
}

@Test func aViewerEndsTheSessionWhenTheMacSignsWithAnotherKeyThanItPinned() async throws {
  let pair = try Pair()
  defer { pair.close() }
  pair.viewing.remember("air", FakeAuthority().publicKey)
  pair.app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(10) { pair.received.messages.contains { $0.state == "ended" } }
  #expect(pair.received.messages.contains { $0.state == "ended" && $0.reason == "identity_changed" })
  #expect(!pair.received.messages.contains { $0.type == "control-open" })
}

@Test func aViewerTrustingTheMacAgainGoesOnAndAsksForTheDigits() async throws {
  let pair = try Pair()
  defer { pair.close() }
  pair.viewing.remember("air", FakeAuthority().publicKey)
  pair.app.send(ViewerLinkMessage(type: "open", deviceId: "air", retrust: true).frame())
  try await eventually(15) { pair.received.messages.contains { $0.type == "control-open" } }
  try await eventually { pair.received.messages.contains { $0.type == "identity" && $0.state == "changed" && $0.pairingCode != nil } }
}

@Test func aViewerOpensAgainWhileTheMacsAppIsAway() async throws {
  let pair = try Pair()
  defer { pair.close() }
  pair.publishing.leave()
  pair.app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(5) { pair.relay.kinds.filter { $0 == "v:open" }.count >= 2 }
  #expect(pair.relay.kinds.contains("p:reject"))
  #expect(!pair.received.messages.contains { $0.state == "ended" })
}
