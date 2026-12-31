import Foundation
import StreamGateway
import StreamLink
import StreamProtocol
import StreamPublisher
import Testing
@testable import StreamHelper

private final class Sent: @unchecked Sendable {
  private let lock = NSLock()
  private var signals: [StreamSignal] = []
  func add(_ signal: StreamSignal) { lock.withLock { signals.append(signal) } }
  func of(_ kind: String, _ session: String) -> [StreamSignal] { lock.withLock { signals.filter { $0.kind == kind && $0.sessionId == session } } }
  func reason(_ session: String) -> String? { of("reject", session).first?.payload?["reason"]?.string }
}

private func make(refusedGrantsFile: URL? = nil) -> (HelperSessions, Sent) {
  let sent = Sent()
  return (HelperSessions(send: { sent.add($0) }, refusedGrantsFile: refusedGrantsFile), sent)
}

private func guestSignal(_ session: String, _ kind: String = "open", seconds: Double = 300, grant: String = "g1") -> StreamSignalDelivery {
  let expiresAt = (Date().timeIntervalSince1970 + seconds) * 1000
  let json = #"{"kind":"\#(kind)","sessionId":"\#(session)","fromDeviceId":"guest:\#(grant)","iceServers":[],"guest":{"userId":"u2","name":"Mia","grantId":"\#(grant)","access":"view","expiresAt":\#(expiresAt)}}"#
  return try! JSONDecoder().decode(StreamSignalDelivery.self, from: Data(json.utf8))
}

private func ownOpen(_ session: String) -> StreamSignalDelivery {
  try! JSONDecoder().decode(StreamSignalDelivery.self, from: Data(#"{"kind":"open","sessionId":"\#(session)","fromDeviceId":"phone","iceServers":[]}"#.utf8))
}

@Test func aGuestEndsWhenItsGrantRunsOutEvenIfTheGatewaySaysNothing() async throws {
  let (sessions, sent) = make()
  sessions.handle(guestSignal("s1", seconds: 1))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  try await eventually(4) { sent.reason("s1") == "grant_expired" }
}

@Test func aRenewedGrantKeepsTheGuest() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(guestSignal("s1", seconds: 1))
  sessions.handle(guestSignal("s1", "guest_renewed", seconds: 300))
  try await Task.sleep(for: .milliseconds(1600))
  #expect(!sent.of("offer", "s1").isEmpty)
  #expect(sent.reason("s1") == nil)
}

@Test func aGrantAlreadyOverOrMissingLetsNobodyIn() async throws {
  let (sessions, sent) = make()
  sessions.handle(guestSignal("s1", seconds: -1))
  try await eventually { sent.reason("s1") == "grant_expired" }
  sessions.handle(try JSONDecoder().decode(StreamSignalDelivery.self, from: Data(#"{"kind":"open","sessionId":"s2","fromDeviceId":"guest:g1","iceServers":[]}"#.utf8)))
  try await eventually { sent.reason("s2") == "not_granted" }
  #expect(sent.of("offer", "s1").isEmpty && sent.of("offer", "s2").isEmpty)
}

@Test func aGuestDisconnectedAtThisMacDoesNotComeBackOnTheSameGrant() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(guestSignal("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.end(sessionId: "s1")
  try await eventually { sent.reason("s1") == "disconnected_on_host" }
  sessions.handle(guestSignal("s2"))
  try await eventually { sent.reason("s2") == "disconnected_on_host" }
  #expect(sent.of("offer", "s2").isEmpty)
  // The owner agreed again: another grant.
  sessions.handle(guestSignal("s3", grant: "g2"))
  try await eventually { !sent.of("offer", "s3").isEmpty }
}

@Test func aGrantRefusedHereStaysRefusedInTheNextHelper() async throws {
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("lh-refused-\(UUID().uuidString).json")
  defer { try? FileManager.default.removeItem(at: file) }
  // Started before the first one refused anything, as a helper that takes over from it is.
  let (next, nextSent) = make(refusedGrantsFile: file)
  defer { next.endAll(reason: "test") }
  let (sessions, sent) = make(refusedGrantsFile: file)
  sessions.handle(guestSignal("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.end(sessionId: "s1")
  try await eventually { sent.reason("s1") == "disconnected_on_host" }
  next.handle(guestSignal("s2"))
  try await eventually { nextSent.reason("s2") == "disconnected_on_host" }
  next.handle(guestSignal("s3", grant: "g2"))
  try await eventually { !nextSent.of("offer", "s3").isEmpty }
}

@Test func refusedGrantsAreForgottenOnceNoGrantCanBeThatOldAndSurviveABrokenFile() throws {
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("lh-refused-\(UUID().uuidString).json")
  defer { try? FileManager.default.removeItem(at: file) }
  try Data("not json".utf8).write(to: file)
  let first = RefusedGrants(file: file)
  #expect(first.add("old", now: 0))
  #expect(first.add("new", now: RefusedGrants.keptMilliseconds))
  let second = RefusedGrants(file: file)
  #expect(second.contains("old", now: RefusedGrants.keptMilliseconds))
  #expect(!second.contains("old", now: RefusedGrants.keptMilliseconds + 1))
  #expect(second.contains("new", now: RefusedGrants.keptMilliseconds + 1))
  // Not saved, and refused all the same.
  let unsaved = RefusedGrants(file: URL(fileURLWithPath: "/nowhere/refused.json"))
  #expect(!unsaved.add("g", now: 0))
  #expect(unsaved.contains("g", now: 0))
}

@Test func aNewGatewayConnectionEndsGuestsButNotTheOwnersDevices() async throws {
  let (sessions, sent) = make()
  defer { sessions.endAll(reason: "test") }
  sessions.handle(ownOpen("own"))
  sessions.handle(guestSignal("s1"))
  try await eventually { !sent.of("offer", "own").isEmpty && !sent.of("offer", "s1").isEmpty }
  sessions.gatewayConnected()
  try await eventually { sent.reason("s1") == "host_reconnected" }
  #expect(sent.of("close", "own").isEmpty && sent.of("reject", "own").isEmpty)
}

@Test func onlyAGrantThatSaysControlGivesControl() throws {
  for (access, allowed) in [("view", GuestAccess.view), ("control", .control), ("admin", .view)] {
    let guest = try JSONDecoder().decode(StreamGuest.self, from: Data(#"{"access":"\#(access)","expiresAt":0,"grantId":"g","userId":"u"}"#.utf8))
    #expect(guest.allowed == allowed)
  }
}

private final class Opened: @unchecked Sendable {
  private let lock = NSLock()
  private var inputs = 0, asked = 0
  func input() { lock.withLock { inputs += 1 } }
  func ask() { lock.withLock { asked += 1 } }
  var counts: [Int] { lock.withLock { [inputs, asked] } }
}

@Test(arguments: ["view", "control"]) func aGuestGetsTheDesktopWithNobodyAtTheMacAndNothingElse(access: String) async throws {
  let relay = FakeRelay()
  relay.guestAccess = access
  let opened = Opened()
  let viewers = HelperViewers(send: { relay.fromViewer($0) })
  viewers.bindAddress = "127.0.0.1"
  let sessions = HelperSessions(send: { relay.fromPublisher($0) }, makeOptions: {
    DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in opened.input(); return nil })
  })
  sessions.bindAddress = "127.0.0.1"
  sessions.requestConsent = { _, _, _ in opened.ask(); return ConsentResult(granted: false, credential: nil) }
  relay.viewers = viewers
  relay.sessions = sessions
  defer { sessions.endAll(reason: "test"); viewers.endAll(reason: "test") }
  let path = NSTemporaryDirectory() + "lh-g-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "guest.app")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()
  defer { app.close() }
  func control() -> [ControlMessage] {
    received.messages.compactMap { $0.type == "control" ? $0.message.flatMap { StreamProtocol.parseControl($0.data) } : nil }
  }
  func send(_ json: String) { app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame()) }

  app.send(ViewerLinkMessage(type: "open", deviceId: "air").frame())
  try await eventually(15) { received.messages.contains { $0.type == "control-open" } }
  send(#"{"type":"hello","protocol":1,"viewerName":"The owner's iPhone","windows":true,"decoders":{"h264":true,"hevc":true}}"#)
  send(#"{"type":"select","source":{"kind":"simulator","udid":"A"}}"#)
  try await eventually(5) { control().contains { if case let .error(e) = $0 { e.code == "source_unavailable" } else { false } } }
  send(#"{"type":"select","source":{"kind":"display"}}"#)
  try await eventually(15) { received.keyframes > 0 }
  try await eventually(5) { control().contains { if case let .audio(a) = $0 { !a.enabled } else { false } } }
  #expect(!control().contains { if case let .audio(a) = $0 { a.enabled } else { false } })
  for case let .sources(sources) in control() { #expect(sources.simulators.isEmpty && sources.windows != true) }
  #expect(opened.counts == [access == "control" ? 1 : 0, 0])
  // Listed under the account's name, whatever its app calls itself.
  try await eventually(5) { sessions.publishing.first?.source != nil }
  #expect(sessions.publishing.map(\.viewerName) == ["Mia"])
  #expect(sessions.publishing.first?.guest?.rawValue == access)
}
