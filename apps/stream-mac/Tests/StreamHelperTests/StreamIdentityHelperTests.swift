import CryptoKit
import Foundation
import StreamGateway
import StreamProtocol
import Testing
@testable import StreamHelper

/// The app's side of signing, with a real key: what HelperRuntime does over the socket.
final class FakeAuthority: StreamIdentityAuthority, @unchecked Sendable {
  let key = Curve25519.Signing.PrivateKey()
  private let lock = NSLock()
  private var present = true
  private var records: [String: String] = [:]
  private(set) var pinned: [String] = []
  let own: String
  init(own: String = "studio") { self.own = own }

  var ownDeviceId: String? { own }
  var signs: Bool { lock.withLock { present } }
  var appPresent: Bool { lock.withLock { present } }
  var publicKey: String { StreamIdentityFields.base64urlString(key.publicKey.rawRepresentation) }
  func leave() { lock.withLock { present = false } }
  func remember(_ peer: String, _ key: String) { lock.withLock { records[peer] = key } }
  var pins: [String] { lock.withLock { pinned } }

  func sign(_ fields: HelperSignFields) async -> StreamIdentity? {
    counted()
    guard signs else { return nil }
    let full = StreamIdentityFields(fingerprint: fields.fingerprint, ownDeviceId: own, peerDeviceId: fields.peerDeviceId,
                                    role: fields.role, sessionId: fields.sessionId)
    guard let message = full.message, let sig = try? key.signature(for: message) else { return nil }
    return StreamIdentity(publicKey: publicKey, sig: StreamIdentityFields.base64urlString(sig))
  }

  func check(peer: String, key: String?) -> PeerKeyCheck {
    guard let record = lock.withLock({ records[peer] }) else { return key == nil ? .unsigned : .new }
    guard let key else { return .downgrade }
    return record == key ? .match : .changed
  }

  func pin(peer: String, key: String) { lock.withLock { records[peer] = key; pinned.append(peer) } }

  private(set) var trustedAgain: [String] = []
  private(set) var signCount = 0
  func trustAgain(peer: String, key: String) { lock.withLock { records[peer] = key; trustedAgain.append(peer) } }
  var retrusts: [String] { lock.withLock { trustedAgain } }
  var signs_: Int { lock.withLock { signCount } }
  func counted() { lock.withLock { signCount += 1 } }
}

private let sdp = "v=0\r\na=fingerprint:sha-256 AB:CD:EF\r\n"

/// A description the peer (`from`) sends in session `session`, signed with `key` unless nil.
private func description(_ kind: String, session: String, from: String, to: String, role: StreamIdentityRole,
                         key: Curve25519.Signing.PrivateKey?, sdp: String = sdp, signedSdp: String = sdp) -> StreamSignalDelivery {
  var payload: [String: JSONValue] = ["sdp": .string(sdp), "type": .string(kind)]
  if let key {
    let fields = StreamIdentityFields(fingerprint: StreamIdentityFields.sdpFingerprint(signedSdp)!, ownDeviceId: from,
                                      peerDeviceId: to, role: role, sessionId: session)
    let sig = try! key.signature(for: fields.message!)
    payload["identity"] = .object([
      "publicKey": .string(StreamIdentityFields.base64urlString(key.publicKey.rawRepresentation)),
      "sig": .string(StreamIdentityFields.base64urlString(sig)), "v": .number(1),
    ])
  }
  let data = try! JSONEncoder().encode(JSONValue.object([
    "kind": .string(kind), "sessionId": .string(session), "fromDeviceId": .string(from), "payload": .object(payload),
  ]))
  return try! JSONDecoder().decode(StreamSignalDelivery.self, from: data)
}

private final class Sent: @unchecked Sendable {
  private let lock = NSLock()
  private var signals: [StreamSignal] = []
  func add(_ signal: StreamSignal) { lock.withLock { signals.append(signal) } }
  var all: [StreamSignal] { lock.withLock { signals } }
  func of(_ kind: String, _ session: String) -> [StreamSignal] { all.filter { $0.kind == kind && $0.sessionId == session } }
}

private func open(_ session: String, from device: String = "air") -> StreamSignalDelivery {
  try! JSONDecoder().decode(StreamSignalDelivery.self, from: Data(
    #"{"kind":"open","sessionId":"\#(session)","fromDeviceId":"\#(device)","iceServers":[{"urls":"stun:stun.example.com:3478"}]}"#.utf8))
}

private func publishing(_ authority: FakeAuthority) -> (HelperSessions, Sent) {
  let sent = Sent()
  let sessions = HelperSessions(send: { sent.add($0) }, timing: .init(connectTimeout: 30, disconnectGrace: 10))
  sessions.identity = authority
  return (sessions, sent)
}

@Test func signsItsOfferForTheViewerToCheckAndSendsItsCandidatesAfterIt() async throws {
  let authority = FakeAuthority()
  let (sessions, sent) = publishing(authority)
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty && !sent.of("candidate", "s1").isEmpty }
  let offer = try #require(sent.of("offer", "s1").first)
  let offerSdp = try #require(offer.payload?["sdp"]?.string)
  let identity = try #require(SessionIdentityGate.identity(in: offer.payload))
  let fields = StreamIdentityFields(fingerprint: try #require(StreamIdentityFields.sdpFingerprint(offerSdp)),
                                    ownDeviceId: "studio", peerDeviceId: "air", role: .publisher, sessionId: "s1")
  #expect(fields.verify(identity))
  #expect(identity.publicKey == authority.publicKey)
  let order = sent.all.filter { $0.sessionId == "s1" }.map(\.kind)
  #expect(order.firstIndex(of: "offer")! < order.firstIndex(of: "candidate")!)
}

@Test func refusesAnOpenWhileTheAppThatSignsIsAway() async throws {
  let authority = FakeAuthority()
  authority.leave()
  let (sessions, sent) = publishing(authority)
  sessions.handle(open("s1"))
  try await eventually { !sent.of("reject", "s1").isEmpty }
  #expect(sent.of("reject", "s1").first?.payload?["reason"]?.string == "publisher_app_away")
  #expect(sent.of("offer", "s1").isEmpty)
}

@Test func endsASessionWhoseAnswerItsSenderDidNotSign() async throws {
  let authority = FakeAuthority()
  let viewer = Curve25519.Signing.PrivateKey()
  let (sessions, sent) = publishing(authority)
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  // Signed over another fingerprint than the SDP carries: someone swapped the DTLS peer.
  sessions.handle(description("answer", session: "s1", from: "air", to: "studio", role: .viewer, key: viewer,
                              sdp: "v=0\r\na=fingerprint:sha-256 11:22:33\r\n"))
  try await eventually { !sent.of("close", "s1").isEmpty }
  #expect(authority.pins.isEmpty)
}

@Test func endsASessionWhoseViewerStoppedSigningAndPinsNoViewerBeforeItWasAllowed() async throws {
  let authority = FakeAuthority()
  let viewer = Curve25519.Signing.PrivateKey()
  let (sessions, sent) = publishing(authority)
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s1"))
  try await eventually { !sent.of("offer", "s1").isEmpty }
  sessions.handle(description("answer", session: "s1", from: "air", to: "studio", role: .viewer, key: viewer))
  try await Task.sleep(for: .milliseconds(200))
  // The app pins it once the person here allows it; a session nobody allowed leaves nothing behind.
  #expect(authority.pins.isEmpty)
  #expect(sent.of("close", "s1").isEmpty)

  // A later answer of the same session without the signature the first one had: stripped on the way.
  sessions.handle(description("answer", session: "s1", from: "air", to: "studio", role: .viewer, key: nil))
  try await eventually { !sent.of("close", "s1").isEmpty }
}

@Test func letsAPinnedViewerThatDoesNotSignGoOnForTheConsentDialogToWarnAbout() async throws {
  let authority = FakeAuthority()
  authority.remember("mini", StreamIdentityFields.base64urlString(Curve25519.Signing.PrivateKey().publicKey.rawRepresentation))
  let (sessions, sent) = publishing(authority)
  defer { sessions.endAll(reason: "test") }
  sessions.handle(open("s2", from: "mini"))
  try await eventually { !sent.of("offer", "s2").isEmpty }
  sessions.handle(description("answer", session: "s2", from: "mini", to: "studio", role: .viewer, key: nil))
  try await Task.sleep(for: .milliseconds(300))
  #expect(sent.of("close", "s2").isEmpty)
}

@Test func theConsentDialogGetsTheSixDigitsOnceBothEndsSigned() async throws {
  let authority = FakeAuthority()
  let viewer = Curve25519.Signing.PrivateKey()
  let queue = DispatchQueue(label: "test")
  let sent = Sent()
  let gate = SessionIdentityGate(sessionId: "s1", peer: "air", role: .publisher, authority: authority, queue: queue, send: { sent.add($0) })
  queue.sync { gate.sendDescription(sdp: sdp, type: "offer") }
  try await eventually { !sent.of("offer", "s1").isEmpty }
  let outcome = queue.sync { gate.check(description("answer", session: "s1", from: "air", to: "studio", role: .viewer, key: viewer).payload) }
  let viewerKey = StreamIdentityFields.base64urlString(viewer.publicKey.rawRepresentation)
  #expect(outcome == .accepted(.verified(peerKey: viewerKey)))
  let identity = queue.sync { gate.consentIdentity(confirmCode: true) }
  #expect(identity == ConsentIdentity(
    confirmCode: true,
    pairingCode: StreamIdentityFields.pairingCode(publisherKey: authority.publicKey, sessionId: "s1", viewerKey: viewerKey),
    peerKey: viewerKey, status: "verified"))
  #expect(queue.sync { gate.trusted })
}

@Test func onlyAPublisherThatProvedItsPinnedKeyIsTrustedWithACredential() {
  let authority = FakeAuthority()
  let publisher = Curve25519.Signing.PrivateKey()
  let other = Curve25519.Signing.PrivateKey()
  let queue = DispatchQueue(label: "test")
  authority.remember("mini", StreamIdentityFields.base64urlString(publisher.publicKey.rawRepresentation))
  let gate = SessionIdentityGate(sessionId: "s1", peer: "mini", role: .viewer, authority: authority, queue: queue, send: { _ in })
  #expect(!gate.trusted)
  let changed = gate.check(description("offer", session: "s1", from: "mini", to: "studio", role: .publisher, key: other).payload)
  #expect(changed == .accepted(.changed(peerKey: StreamIdentityFields.base64urlString(other.publicKey.rawRepresentation))))
  #expect(!gate.trusted)

  let fresh = SessionIdentityGate(sessionId: "s2", peer: "mini", role: .viewer, authority: authority, queue: queue, send: { _ in })
  #expect(fresh.check(description("offer", session: "s2", from: "mini", to: "studio", role: .publisher, key: publisher).payload)
    == .accepted(.verified(peerKey: StreamIdentityFields.base64urlString(publisher.publicKey.rawRepresentation))))
  #expect(fresh.trusted)
  // Without identities at all, as before them.
  #expect(SessionIdentityGate(sessionId: "s3", peer: "mini", role: .viewer, authority: nil, queue: queue, send: { _ in }).trusted)
}

@Test func signsARenegotiatedOfferWithoutAskingTheAppAgain() async throws {
  let authority = FakeAuthority()
  let queue = DispatchQueue(label: "test")
  let sent = Sent()
  let gate = SessionIdentityGate(sessionId: "s1", peer: "air", role: .publisher, authority: authority, queue: queue, send: { sent.add($0) })
  queue.sync { gate.sendDescription(sdp: sdp, type: "offer") }
  try await eventually { sent.of("offer", "s1").count == 1 }
  // The app went away meanwhile: the same DTLS fingerprint is signed as before, so the offer still is.
  authority.leave()
  queue.sync { gate.sendDescription(sdp: sdp + "a=mid:1\r\n", type: "offer") }
  try await eventually { sent.of("offer", "s1").count == 2 }
  #expect(authority.signs_ == 1)
  #expect(SessionIdentityGate.identity(in: sent.of("offer", "s1")[1].payload) == SessionIdentityGate.identity(in: sent.of("offer", "s1")[0].payload))
}

@Test func aViewerTrustsAChangedKeyAgainOnlyInASessionOpenedForIt() {
  let authority = FakeAuthority()
  let old = Curve25519.Signing.PrivateKey(), new = Curve25519.Signing.PrivateKey()
  let newKey = StreamIdentityFields.base64urlString(new.publicKey.rawRepresentation)
  authority.remember("mini", StreamIdentityFields.base64urlString(old.publicKey.rawRepresentation))
  let gate = SessionIdentityGate(sessionId: "s1", peer: "mini", role: .viewer, authority: authority, queue: DispatchQueue(label: "t"), send: { _ in })
  _ = gate.check(description("offer", session: "s1", from: "mini", to: "studio", role: .publisher, key: new).payload)
  #expect(gate.trustAgain() == newKey)
  #expect(gate.trusted)
  #expect(gate.trustAgain() == nil)
}
