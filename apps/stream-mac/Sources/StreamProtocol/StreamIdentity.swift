import CryptoKit
import Foundation

/// Device identity on a streaming session, as packages/electron-client-ipc/src/streaming/identity.ts
/// defines it (the design: document/stream-identity-binding). Each end signs which session this is,
/// its role, both device ids and the DTLS fingerprint of the SDP it sends; the peer checks the
/// signature and the key it pinned for that device. Both sides test __fixtures__/identity.
public enum StreamIdentityRole: String, Codable, Sendable { case publisher, viewer }

/// What an offer or answer carries next to `sdp` and `type`.
public struct StreamIdentity: Codable, Equatable, Sendable {
  /// Raw Ed25519 public key, base64url.
  public var publicKey: String
  /// Ed25519 signature of `StreamIdentityFields.message`, base64url.
  public var sig: String
  public var v: Int
  public init(publicKey: String, sig: String, v: Int = StreamIdentityFields.version) {
    self.publicKey = publicKey; self.sig = sig; self.v = v
  }

  /// Well formed: a 32-byte key, a 64-byte signature, this version.
  public var isWellFormed: Bool {
    v == StreamIdentityFields.version && publicKey.count == 43 && sig.count == 86
      && StreamIdentityFields.base64url(publicKey)?.count == 32 && StreamIdentityFields.base64url(sig)?.count == 64
  }
}

public struct StreamIdentityFields: Equatable, Sendable {
  public static let version = 1
  public static let context = "lobehub/stream-identity/v1"
  public static let pairingContext = "lobehub/stream-identity/pairing/v1"

  /// This end's DTLS fingerprint, as `sdpFingerprint` reads it from the SDP it sends.
  public var fingerprint: String
  public var ownDeviceId: String
  public var peerDeviceId: String
  public var role: StreamIdentityRole
  public var sessionId: String

  public init(fingerprint: String, ownDeviceId: String, peerDeviceId: String, role: StreamIdentityRole, sessionId: String) {
    self.fingerprint = fingerprint; self.ownDeviceId = ownDeviceId; self.peerDeviceId = peerDeviceId
    self.role = role; self.sessionId = sessionId
  }

  /// One field per line: a value that held a line break could pass itself off as the next field.
  private static func line(_ value: String) -> String? {
    value.isEmpty || value.contains(where: { $0 == "\n" || $0 == "\r" }) ? nil : value
  }

  /// The UTF-8 bytes each end signs; nil when a field is empty or holds a line break.
  public var message: Data? {
    guard let sessionId = Self.line(sessionId), let own = Self.line(ownDeviceId), let peer = Self.line(peerDeviceId),
          let fingerprint = Self.line(fingerprint) else { return nil }
    return Data([Self.context, sessionId, role.rawValue, own, peer, fingerprint].joined(separator: "\n").utf8)
  }

  /// Whether `identity` signs these fields (the peer's view of the session). Never throws.
  public func verify(_ identity: StreamIdentity) -> Bool {
    guard identity.isWellFormed, let message, let raw = Self.base64url(identity.publicKey),
          let signature = Self.base64url(identity.sig),
          let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
    return key.isValidSignature(signature, for: message)
  }

  /// The DTLS fingerprint an SDP announces, as `<hash> <HEX:PAIRS>` with the hash name in lower case
  /// and the value in upper case; nil when there is none, when two lines disagree, or when the hash
  /// is weaker than SHA-256.
  /// A line reads as a fingerprint only in exactly the app's shape (identity.ts FINGERPRINT_LINE); any
  /// other line is skipped, as the app and the Windows publisher skip it (vectors.json fingerprintCases).
  public static func sdpFingerprint(_ sdp: String) -> String? {
    var found: String?
    for raw in sdp.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" || $0 == "\r\n" }) {
      let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      guard let match = line.wholeMatch(of: /a=fingerprint:(\S+) (\S+)\s*/.ignoresCase()) else { continue }
      let hash = match.1.lowercased(), value = match.2.uppercased()
      guard ["sha-256", "sha-384", "sha-512"].contains(hash), value.wholeMatch(of: /[0-9A-F]{2}(:[0-9A-F]{2})+/) != nil else { return nil }
      let fingerprint = "\(hash) \(value)"
      if let found, found != fingerprint { return nil }
      found = fingerprint
    }
    return found
  }

  /// The six digits both ends show when a viewer is allowed from now on: SHA-256 of the session and
  /// both keys (the publisher's first), its first three bytes modulo a million.
  public static func pairingCode(publisherKey: String, sessionId: String, viewerKey: String) -> String? {
    guard let sessionId = line(sessionId), let publisherKey = line(publisherKey), let viewerKey = line(viewerKey) else { return nil }
    let input = [pairingContext, sessionId, publisherKey, viewerKey].joined(separator: "\n")
    let digest = Array(SHA256.hash(data: Data(input.utf8)))
    let number = (Int(digest[0]) << 16 | Int(digest[1]) << 8 | Int(digest[2])) % 1_000_000
    return String(format: "%06d", number)
  }

  /// The bytes of base64url text written the one way an encoder writes them: keys are compared as
  /// text, so one written with its spare bits set must not pass for the same key.
  static func base64url(_ text: String) -> Data? {
    guard text.wholeMatch(of: /[A-Za-z0-9_-]*/) != nil else { return nil }
    var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 { base64 += "=" }
    guard let data = Data(base64Encoded: base64), base64urlString(data) == text else { return nil }
    return data
  }

  public static func base64urlString(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
