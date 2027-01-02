import CryptoKit
import Foundation
import Testing
@testable import StreamProtocol

// The same vectors the app (packages/electron-client-ipc/src/streaming/__tests__/identity.test.ts)
// and the Windows publisher test: all three must build the same bytes and accept the same signatures.
private let vectorsURL = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("packages/electron-client-ipc/src/streaming/__fixtures__/identity/vectors.json")

private struct Side: Decodable {
  var fingerprint: String
  var message: String
  var publicKey: String
  var sdp: String
  var seed: String
  var signature: String
}

private struct FingerprintCase: Decodable {
  var fingerprint: String?
  var sdp: String
}

private struct Vectors: Decodable {
  var fingerprintCases: [FingerprintCase]
  var nonCanonicalPublisherKey: String
  var pairingCode: String
  var publisher: Side
  var publisherDeviceId: String
  var sessionId: String
  var viewer: Side
  var viewerDeviceId: String
}

private let vectors = try! JSONDecoder().decode(Vectors.self, from: Data(contentsOf: vectorsURL))

private func fields(_ role: StreamIdentityRole) -> StreamIdentityFields {
  let side = role == .publisher ? vectors.publisher : vectors.viewer
  return StreamIdentityFields(
    fingerprint: side.fingerprint,
    ownDeviceId: role == .publisher ? vectors.publisherDeviceId : vectors.viewerDeviceId,
    peerDeviceId: role == .publisher ? vectors.viewerDeviceId : vectors.publisherDeviceId,
    role: role, sessionId: vectors.sessionId)
}

private func hex(_ text: String) -> Data {
  Data(stride(from: 0, to: text.count, by: 2).map { i in
    UInt8(text[text.index(text.startIndex, offsetBy: i)..<text.index(text.startIndex, offsetBy: i + 2)], radix: 16)!
  })
}

@Test(arguments: [StreamIdentityRole.publisher, .viewer])
func buildsTheSameBytesAndAcceptsTheSameSignatureAsTheApp(role: StreamIdentityRole) throws {
  let side = role == .publisher ? vectors.publisher : vectors.viewer
  #expect(StreamIdentityFields.sdpFingerprint(side.sdp) == side.fingerprint)
  #expect(fields(role).message == Data(side.message.utf8))
  #expect(fields(role).verify(StreamIdentity(publicKey: side.publicKey, sig: side.signature)))

  // Ed25519 is deterministic: this seed signs to exactly the vector's bytes.
  let key = try Curve25519.Signing.PrivateKey(rawRepresentation: hex(side.seed))
  #expect(StreamIdentityFields.base64urlString(key.publicKey.rawRepresentation) == side.publicKey)
}

@Test func refusesAnythingButTheSignedSession() {
  let identity = StreamIdentity(publicKey: vectors.publisher.publicKey, sig: vectors.publisher.signature)
  var changed = fields(.publisher)
  changed.fingerprint = vectors.viewer.fingerprint
  #expect(!changed.verify(identity))
  changed = fields(.publisher)
  changed.sessionId = "another"
  #expect(!changed.verify(identity))
  changed = fields(.publisher)
  changed.role = .viewer
  #expect(!changed.verify(identity))
  #expect(!fields(.publisher).verify(StreamIdentity(publicKey: vectors.viewer.publicKey, sig: vectors.publisher.signature)))
  #expect(!fields(.publisher).verify(StreamIdentity(publicKey: vectors.publisher.publicKey, sig: vectors.publisher.signature, v: 2)))
  #expect(!fields(.publisher).verify(StreamIdentity(publicKey: "short", sig: vectors.publisher.signature)))
}

@Test func takesNoFieldThatCouldPassForAnother() {
  var broken = fields(.viewer)
  broken.peerDeviceId = "a\nsha-256 AA:BB"
  #expect(broken.message == nil)
  broken = fields(.viewer)
  broken.sessionId = ""
  #expect(broken.message == nil)
}

@Test func readsOneStrongFingerprintFromAnSdp() {
  #expect(StreamIdentityFields.sdpFingerprint("v=0\r\na=fingerprint:SHA-256 ab:cd:ef\r\n") == "sha-256 AB:CD:EF")
  #expect(StreamIdentityFields.sdpFingerprint("v=0\r\n") == nil)
  #expect(StreamIdentityFields.sdpFingerprint("a=fingerprint:sha-1 AB:CD\r\n") == nil)
  #expect(StreamIdentityFields.sdpFingerprint("a=fingerprint:sha-256 AB:CD\r\na=fingerprint:sha-256 AB:CE\r\n") == nil)
  #expect(StreamIdentityFields.sdpFingerprint("a=fingerprint:sha-256 AB:CD\r\na=fingerprint:sha-256 ab:cd\r\n") == "sha-256 AB:CD")
}

@Test func showsTheSameSixDigitsAsTheApp() {
  #expect(StreamIdentityFields.pairingCode(publisherKey: vectors.publisher.publicKey, sessionId: vectors.sessionId,
                                           viewerKey: vectors.viewer.publicKey) == vectors.pairingCode)
}

@Test func readsUnusualFingerprintLinesAsEveryEngineDoes() {
  for (index, item) in vectors.fingerprintCases.enumerated() {
    #expect(StreamIdentityFields.sdpFingerprint(item.sdp) == item.fingerprint, "case \(index): \(item.sdp.debugDescription)")
  }
}

@Test func refusesAKeyWrittenWithItsSpareBitsSet() {
  #expect(StreamIdentityFields.base64url(vectors.nonCanonicalPublisherKey) == nil)
  #expect(!fields(.publisher).verify(StreamIdentity(publicKey: vectors.nonCanonicalPublisherKey, sig: vectors.publisher.signature)))
}
