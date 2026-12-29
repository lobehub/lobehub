import Foundation
import StreamGateway
import StreamPublisher
import Testing
@testable import StreamHelper

private final class Sent: @unchecked Sendable {
  private let lock = NSLock()
  private var signals: [StreamSignal] = []
  func add(_ signal: StreamSignal) { lock.withLock { signals.append(signal) } }
  var all: [StreamSignal] { lock.withLock { signals } }
  func of(_ kind: String, _ session: String) -> [StreamSignal] { all.filter { $0.kind == kind && $0.sessionId == session } }
}

private func delivery(_ json: String) -> StreamSignalDelivery {
  try! JSONDecoder().decode(StreamSignalDelivery.self, from: Data(json.utf8))
}

private func open(_ session: String, from device: String = "air") -> StreamSignalDelivery {
  delivery(#"{"kind":"open","sessionId":"\#(session)","fromDeviceId":"\#(device)","iceServers":[{"urls":"stun:stun.example.com:3478"}]}"#)
}

private func make(timeout: TimeInterval = 30) -> (HelperSessions, Sent) {
  let sent = Sent()
  return (HelperSessions(send: { sent.add($0) }, timing: .init(connectTimeout: timeout, disconnectGrace: 10, localNetworkGrace: 0.2)), sent)
}

private final class Names: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [String] = []
  func add(_ item: String) { lock.withLock { items.append(item) } }
  var all: [String] { lock.withLock { items } }
}

@Test func endingEverythingClosesEachPublisherBeforeItReturns() async throws {
  // The helper exits right after: a publisher closed later never re-locks the Mac or lets go of keys.
  let (sessions, sent) = make()
  let closed = Names()
  sessions.onClosed = { closed.add($0) }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.endAll(reason: "app_quit")
  #expect(closed.all == ["s1"])
}

@Test func aSessionMacOSKeepsOffTheLocalNetworkIsRejectedSoTheViewerKnowsWhichMacToFix() async throws {
  let (sessions, sent) = make()
  let denied = Names()
  sessions.onLocalNetworkDenied = { denied.add("denied") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.libraryLogged("juice: Send failed, errno=65")
  try await eventually(3) { !sent.of("reject", "s1").isEmpty }
  #expect(sent.of("reject", "s1").first?.payload?["reason"]?.string == "peer_local_network_denied")
  #expect(denied.all == ["denied"])
  #expect(sent.of("close", "s1").isEmpty)
}

@Test func aRefusedLocalSendDoesNotEndASessionThatCanStillUseTheRelay() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(delivery(#"{"kind":"open","sessionId":"s1","fromDeviceId":"air","iceServers":[{"urls":"turn:turn.example.com:3478?transport=udp","username":"u","credential":"p"}]}"#))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.libraryLogged("juice: Send failed, errno=65")
  try await Task.sleep(for: .milliseconds(500))
  #expect(sent.of("reject", "s1").isEmpty)
}

@Test func anOpenAnswersWithAnOfferForThatViewer() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  let offer = try #require(sent.of("offer", "s1").first)
  #expect(offer.targetDeviceId == "air")
  #expect(offer.payload?["type"]?.string == "offer")
  #expect(offer.payload?["sdp"]?.string?.contains("m=video") == true)
  try await eventually { !sent.of("candidate", "s1").isEmpty }
}

@Test func aViewerReopeningReplacesItsSessionWithoutClosingTheNewOne() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.handle(open("s2"))
  try await eventually { !sent.of("offer", "s2").isEmpty }
  #expect(sent.of("close", "s1").isEmpty) // the viewer replaced it; it knows
  sessions.endAll(reason: "quit")
  #expect(sent.of("close", "s2").count == 1)
  #expect(sent.of("close", "s1").isEmpty)
}

@Test func thePeerClosingOrRejectingEndsItQuietly() async throws {
  let (sessions, sent) = make()
  sessions.handle(open("s1"))
  sessions.handle(open("s2", from: "ipad"))
  try await eventually { !sent.of("offer", "s2").isEmpty }
  sessions.handle(delivery(#"{"kind":"close","sessionId":"s1","fromDeviceId":"air"}"#))
  sessions.handle(delivery(#"{"kind":"reject","sessionId":"s2","fromDeviceId":"ipad","payload":{"reason":"busy"}}"#))
  // Gone: ending everything has nothing left to close.
  try await Task.sleep(for: .milliseconds(100))
  sessions.endAll(reason: "quit")
  #expect(sent.all.filter { $0.kind == "close" }.isEmpty)
}

@Test func aSignalFromAnotherDeviceDoesNotTouchTheSession() async throws {
  let (sessions, sent) = make()
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.handle(delivery(#"{"kind":"close","sessionId":"s1","fromDeviceId":"mallory"}"#))
  try await Task.sleep(for: .milliseconds(100))
  sessions.endAll(reason: "quit")
  #expect(sent.of("close", "s1").count == 1) // still there until now
}

@Test func aSessionThatNeverConnectsIsGivenUp() async throws {
  let (sessions, sent) = make(timeout: 0.3)
  sessions.handle(open("s1"))
  try await eventually(3) { !sent.of("close", "s1").isEmpty }
}

@Test func iceServersBecomeLibdatachannelsStructuredForm() {
  let servers = try! JSONDecoder().decode([IceServer].self, from: Data(#"""
    [{"urls":["stun:stun.cloudflare.com:3478","stun:stun.cloudflare.com:53"]},
     {"urls":["turn:turn.cloudflare.com:3478?transport=udp","turn:turn.cloudflare.com:3478?transport=tcp","turns:turn.cloudflare.com:5349?transport=tcp"],
      "username":"u","credential":"p/+="}]
    """#.utf8))
  #expect(RtcIceServers.from(servers) == [
    RtcIceServer(hostname: "stun.cloudflare.com", port: 3478, kind: .stun),
    RtcIceServer(hostname: "stun.cloudflare.com", port: 53, kind: .stun),
    RtcIceServer(hostname: "turn.cloudflare.com", port: 3478, kind: .turnUdp, username: "u", password: "p/+="),
    RtcIceServer(hostname: "turn.cloudflare.com", port: 3478, kind: .turnTcp, username: "u", password: "p/+="),
  ])
}
