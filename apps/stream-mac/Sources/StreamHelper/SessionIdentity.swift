import Foundation
import StreamGateway
import StreamProtocol

/// How the key a device signed with compares with the one pinned for it (identity/peerIdentities.ts).
/// A device that signed before and stops is a `downgrade`, never an old client.
public enum PeerKeyCheck: Equatable, Sendable { case new, unsigned, match, changed, downgrade }

/// What the peer's signed descriptions showed in one session (sessions/sessionIdentity.ts).
public enum SessionIdentity: Equatable, Sendable {
  /// It signed with its pinned key, or the first key met (now pinned).
  case verified(peerKey: String)
  /// It never signed: an older LobeHub.
  case unsigned
  /// It signed with another key than the pinned one, or stopped signing.
  case changed(peerKey: String?)

  public var status: String {
    switch self {
    case .verified: "verified"
    case .unsigned: "unsigned"
    case .changed: "changed"
    }
  }

  public var peerKey: String? {
    switch self {
    case let .verified(key): key
    case .unsigned: nil
    case let .changed(key): key
    }
  }
}

/// What signs this device's descriptions and keeps the peers' keys: the app, through the helper.
public protocol StreamIdentityAuthority: AnyObject, Sendable {
  /// This device's id at the gateway; nil before it signed in.
  var ownDeviceId: String? { get }
  /// The app is there and signs for the helper (its hello said `stream-identity`).
  var signs: Bool { get }
  /// The app is there at all. While it is away nobody can sign, so no new session starts.
  var appPresent: Bool { get }
  /// This end's identity for `fields`; nil when the app is away or has no identity.
  func sign(_ fields: HelperSignFields) async -> StreamIdentity?
  func check(peer: String, key: String?) -> PeerKeyCheck
  /// Pins the key a device signed with the first time; the app keeps it too.
  func pin(peer: String, key: String)
  /// A viewer trusted a Mac's changed key again once the person there compared the digits and
  /// allowed it: this key replaces the pinned one, as compared, and the app keeps it too.
  func trustAgain(peer: String, key: String)
}

/// The outcome of checking a description the peer sent.
public enum DescriptionCheck: Equatable, Sendable {
  case accepted(SessionIdentity)
  /// The signature does not verify, or the key changed within the session: `identity_invalid`.
  case invalid
  /// The session stopped signing: `identity_changed`.
  case stoppedSigning
}

/// One session's identity: signs this end's descriptions (holding its candidates until the signed
/// description went out, so the peer never hears of a candidate first), checks the peer's, and keeps
/// what they showed. Runs on its owner's queue.
final class SessionIdentityGate: @unchecked Sendable {
  let sessionId: String
  let peer: String
  /// This end's role.
  let role: StreamIdentityRole
  private weak var authority: (any StreamIdentityAuthority)?
  private let queue: DispatchQueue
  private let send: @Sendable (StreamSignal) -> Void
  private(set) var identity: SessionIdentity?
  /// The key this end signed with, for the six digits.
  private(set) var ownKey: String?
  private var signing = false
  private var held: [StreamSignal] = []
  /// This end's identity for the fingerprint it signed: a renegotiated description with the same
  /// DTLS fingerprint signs the same fields, so it goes out signed without asking the app again.
  private var signed: (fingerprint: String, identity: StreamIdentity)?
  /// This end's description went out signed (its key is known now).
  var onSigned: (() -> Void)?

  init(sessionId: String, peer: String, role: StreamIdentityRole, authority: (any StreamIdentityAuthority)?,
       queue: DispatchQueue, send: @escaping @Sendable (StreamSignal) -> Void) {
    self.sessionId = sessionId; self.peer = peer; self.role = role; self.authority = authority
    self.queue = queue; self.send = send
  }

  /// Whether this session checks identities at all (the helper runs with an app that signs).
  var active: Bool { authority != nil }

  /// Whether an unattended credential may go to or come from this peer: it proved it holds the key
  /// pinned for it. Without identities at all, as before them.
  var trusted: Bool {
    guard active else { return true }
    if case .verified = identity { return true }
    return false
  }

  /// Sends this end's offer or answer, signed when the app can sign it.
  func sendDescription(sdp: String, type: String) {
    let kind = type == "offer" ? "offer" : "answer"
    let plain: [String: JSONValue] = ["sdp": .string(sdp), "type": .string(type)]
    let fingerprint = StreamIdentityFields.sdpFingerprint(sdp)
    if let signed, signed.fingerprint == fingerprint {
      send(StreamSignal(kind: kind, payload: .object(Self.payload(plain, signed.identity)), sessionId: sessionId, targetDeviceId: peer))
      return
    }
    guard let authority, authority.signs, let fingerprint else {
      send(StreamSignal(kind: kind, payload: .object(plain), sessionId: sessionId, targetDeviceId: peer))
      return
    }
    signing = true
    let fields = HelperSignFields(fingerprint: fingerprint, peerDeviceId: peer, role: role, sessionId: sessionId)
    Task { [weak self] in
      let signed = await authority.sign(fields)
      guard let self else { return }
      self.queue.async {
        var payload = plain
        if let signed {
          self.ownKey = signed.publicKey
          self.signed = (fingerprint, signed)
          payload = Self.payload(plain, signed)
        }
        self.send(StreamSignal(kind: kind, payload: .object(payload), sessionId: self.sessionId, targetDeviceId: self.peer))
        self.signing = false
        for signal in self.held { self.send(signal) }
        self.held = []
        if signed != nil { self.onSigned?() }
      }
    }
  }

  private static func payload(_ plain: [String: JSONValue], _ identity: StreamIdentity) -> [String: JSONValue] {
    var payload = plain
    payload["identity"] = .object([
      "publicKey": .string(identity.publicKey), "sig": .string(identity.sig), "v": .number(Double(identity.v)),
    ])
    return payload
  }

  /// Viewer role: the publisher allowed a session opened to trust its changed key again. Its key
  /// counts as verified from now on; the key, for the authority to keep, or nil when nothing changed.
  func trustAgain() -> String? {
    guard role == .viewer, case let .changed(key?) = identity else { return nil }
    identity = .verified(peerKey: key)
    return key
  }

  /// Sends one of this end's candidates, after the description it belongs to.
  func sendCandidate(_ signal: StreamSignal) {
    if signing { held.append(signal) } else { send(signal) }
  }

  /// Checks a description the peer sent, as sessions/sessionIdentity.ts checkDescription does: a
  /// signature that does not verify, a key that changes within the session and a session that stops
  /// signing never pass; a key met for the first time is pinned.
  func check(_ payload: JSONValue?) -> DescriptionCheck {
    guard let authority else { return .accepted(.unsigned) }
    let identity = Self.identity(in: payload)
    if let identity {
      guard let sdp = payload?["sdp"]?.string, let fingerprint = StreamIdentityFields.sdpFingerprint(sdp),
            let own = authority.ownDeviceId else { return .invalid }
      let fields = StreamIdentityFields(fingerprint: fingerprint, ownDeviceId: peer, peerDeviceId: own,
                                        role: role == .publisher ? .viewer : .publisher, sessionId: sessionId)
      guard fields.verify(identity) else { return .invalid }
      if let previous = self.identity?.peerKey, previous != identity.publicKey { return .invalid }
    } else if let previous = self.identity, previous != .unsigned {
      return .stoppedSigning
    }
    let next: SessionIdentity
    switch authority.check(peer: peer, key: identity?.publicKey) {
    case .new:
      // A viewer pins a publisher met for the first time; a publisher leaves a viewer's key to the
      // app, which pins it once the person here allowed it.
      if role == .viewer { authority.pin(peer: peer, key: identity!.publicKey) }
      next = .verified(peerKey: identity!.publicKey)
    case .match: next = .verified(peerKey: identity!.publicKey)
    case .unsigned: next = .unsigned
    case .changed, .downgrade: next = .changed(peerKey: identity?.publicKey)
    }
    self.identity = next
    return .accepted(next)
  }

  /// The six digits both screens show, once both ends signed.
  var pairingCode: String? {
    guard let ownKey, let peerKey = identity?.peerKey else { return nil }
    return role == .publisher
      ? StreamIdentityFields.pairingCode(publisherKey: ownKey, sessionId: sessionId, viewerKey: peerKey)
      : StreamIdentityFields.pairingCode(publisherKey: peerKey, sessionId: sessionId, viewerKey: ownKey)
  }

  /// What the consent dialog needs of the viewer's identity in this session.
  func consentIdentity(confirmCode: Bool) -> ConsentIdentity {
    let identity = identity ?? .unsigned
    return ConsentIdentity(confirmCode: confirmCode ? true : nil, pairingCode: pairingCode,
                           peerKey: identity.peerKey, status: identity.status)
  }

  static func identity(in payload: JSONValue?) -> StreamIdentity? {
    guard let value = payload?["identity"], let publicKey = value["publicKey"]?.string, let sig = value["sig"]?.string,
          case let .number(version)? = value["v"] else { return nil }
    let identity = StreamIdentity(publicKey: publicKey, sig: sig, v: Int(version))
    return identity.isWellFormed ? identity : nil
  }
}
