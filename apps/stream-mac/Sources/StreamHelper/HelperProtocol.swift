import Foundation
import StreamProtocol

/// The local link to LobeHub's main process; the TypeScript side is
/// apps/desktop/src/main/modules/streaming/native/protocol.ts and both test the shared fixtures.
public enum HelperProtocol {
  /// Bumped whenever a message changes shape; an app and a helper that disagree do not talk.
  public static let version = 1
  /// One newline-delimited JSON line may not exceed this; a peer sending more is cut off.
  public static let maxLineBytes = 1024 * 1024
  /// What this helper does on top of the protocol, said in its welcome (protocol.ts HELPER_FEATURES).
  /// `stream-identity`: it asks the app to sign each description and checks the peer's.
  /// `consent-panel`: it draws LobeHub's consent panel natively (consent-show) and answers with the choice.
  /// `remote-pair`: LobeHub Remote pairs through the app (pair-start, pair-cancel) and follows it (pair-state).
  public static let features = ["stream-identity", "consent-panel", "remote-pair"]
}

/// The fields of one end of a stream session that the helper asks the app to sign; the app adds its
/// own device id and builds the message itself.
public struct HelperSignFields: Codable, Equatable, Sendable {
  public var fingerprint: String
  public var peerDeviceId: String
  public var role: StreamIdentityRole
  public var sessionId: String
  public init(fingerprint: String, peerDeviceId: String, role: StreamIdentityRole, sessionId: String) {
    self.fingerprint = fingerprint; self.peerDeviceId = peerDeviceId; self.role = role; self.sessionId = sessionId
  }
}

/// A device's pinned identity key, as the app keeps it (identity/peerIdentities.ts).
public struct PeerIdentityRecord: Codable, Equatable, Sendable {
  public var pinnedAt: Double
  public var publicKey: String
  /// Publisher side: Simulators may be streamed to this viewer without asking.
  public var simulatorAllowed: Bool?
  /// `tofu`: remembered the first time it signed; `code`: both screens showed the same digits.
  public var verified: String
  public init(pinnedAt: Double, publicKey: String, simulatorAllowed: Bool? = nil, verified: String) {
    self.pinnedAt = pinnedAt; self.publicKey = publicKey; self.simulatorAllowed = simulatorAllowed; self.verified = verified
  }
}

/// What a viewer's signed descriptions showed, for the consent dialog (desktopConsent.ts ConsentIdentity).
public struct ConsentIdentity: Codable, Equatable, Sendable {
  public var confirmCode: Bool?
  public var pairingCode: String?
  public var peerKey: String?
  /// `verified`, `unsigned` or `changed`.
  public var status: String
  public init(confirmCode: Bool? = nil, pairingCode: String? = nil, peerKey: String? = nil, status: String) {
    self.confirmCode = confirmCode; self.pairingCode = pairingCode; self.peerKey = peerKey; self.status = status
  }
}

public struct HelperGatewayConfig: Codable, Equatable, Sendable {
  public var deviceId: String
  public var gatewayUrl: String
  public var serverUrl: String
  public var token: String
  public var userId: String
  public init(deviceId: String, gatewayUrl: String, serverUrl: String, token: String, userId: String) {
    self.deviceId = deviceId; self.gatewayUrl = gatewayUrl; self.serverUrl = serverUrl; self.token = token; self.userId = userId
  }
}

public struct UnattendedViewer: Codable, Equatable, Sendable {
  public var grantedAt: Double
  /// SHA-256 of the credential, hex; the credential itself lives only on the viewer.
  public var hash: String
  public var name: String
  /// The identity key the viewer was allowed with: its credential works only in a session it signs.
  /// An app from before identities sends none, and no credential works.
  public var publicKey: String?
}

public struct PublishingSession: Codable, Equatable, Sendable {
  public struct Source: Codable, Equatable, Sendable {
    public var kind: String
    public var name: String?
    public init(kind: String, name: String? = nil) { self.kind = kind; self.name = name }
  }
  public var id: String
  public var source: Source?
  public var startedAt: Double
  public var viewerName: String
  /// The windows it streams on their own (fusion windows), by title.
  public var windows: [String]?
  public init(id: String, source: Source?, startedAt: Double, viewerName: String, windows: [String]? = nil) {
    self.id = id; self.source = source; self.startedAt = startedAt; self.viewerName = viewerName; self.windows = windows
  }
}

public enum AppToHelper: Codable, Equatable, Sendable {
  case hello(appVersion: String, protocol: Int, features: [String]? = nil)
  case gateway(HelperGatewayConfig?)
  case viewers([String: UnattendedViewer])
  /// The credentials other Macs issued this device for unattended access, by Mac.
  case viewerCredentials([String: String])
  case consentResult(requestId: Int, granted: Bool, credential: String?)
  case endSession(String)
  /// The person at this Mac compares the six digits: the viewer shows its own.
  case consentProgress(requestId: Int, state: String)
  /// The keys of the devices this one streamed with, for checking descriptions while the app is away.
  case peerIdentities([String: PeerIdentityRecord])
  /// The app's answer to a sign-request: the identity to attach, or why there is none.
  case signResult(requestId: Int, identity: StreamIdentity?, error: String?)
  /// Make (or refresh) the viewer app of another Mac and open it; `retrust`: trust its changed key
  /// again once both screens showed the same digits.
  case openViewer(deviceId: String, name: String, relayOnly: Bool?, udid: String? = nil, retrust: Bool? = nil)
  /// Show the permissions window, in LobeHub's language.
  case showPermissions(locale: String?)
  /// Show LobeHub's consent panel; answered with consent-answer.
  case consentShow(requestId: Int, content: ConsentPanelContent)
  /// Close a consent panel: no answer follows.
  case consentDismiss(requestId: Int)
  /// How a pairing of this device goes: `stage` connecting, code (with the six digits), paired or failed (why).
  case pairState(deviceId: String, sessionId: String, stage: String, code: String?, reason: String?)
  case keep
  case stop
  case retire

  private enum Keys: String, CodingKey {
    case type, appVersion, `protocol`, config, viewers, requestId, granted, credential, sessionId, deviceId, name, relayOnly, udid, credentials, locale
    case features, state, identities, identity, error, retrust, content, stage, code, reason
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "hello":
      self = .hello(appVersion: try c.decode(String.self, forKey: .appVersion), protocol: try c.decode(Int.self, forKey: .protocol),
                    features: try c.decodeIfPresent([String].self, forKey: .features))
    case "gateway": self = .gateway(try c.decodeIfPresent(HelperGatewayConfig.self, forKey: .config))
    case "viewers": self = .viewers(try c.decode([String: UnattendedViewer].self, forKey: .viewers))
    case "viewer-credentials": self = .viewerCredentials(try c.decode([String: String].self, forKey: .credentials))
    case "consent-result":
      self = .consentResult(requestId: try c.decode(Int.self, forKey: .requestId), granted: try c.decode(Bool.self, forKey: .granted),
                            credential: try c.decodeIfPresent(String.self, forKey: .credential))
    case "end-session": self = .endSession(try c.decode(String.self, forKey: .sessionId))
    case "consent-progress":
      self = .consentProgress(requestId: try c.decode(Int.self, forKey: .requestId), state: try c.decode(String.self, forKey: .state))
    case "peer-identities": self = .peerIdentities(try c.decode([String: PeerIdentityRecord].self, forKey: .identities))
    case "sign-result":
      self = .signResult(requestId: try c.decode(Int.self, forKey: .requestId),
                         identity: try c.decodeIfPresent(StreamIdentity.self, forKey: .identity),
                         error: try c.decodeIfPresent(String.self, forKey: .error))
    case "open-viewer":
      self = .openViewer(deviceId: try c.decode(String.self, forKey: .deviceId), name: try c.decode(String.self, forKey: .name),
                         relayOnly: try c.decodeIfPresent(Bool.self, forKey: .relayOnly), udid: try c.decodeIfPresent(String.self, forKey: .udid),
                         retrust: try c.decodeIfPresent(Bool.self, forKey: .retrust))
    case "show-permissions": self = .showPermissions(locale: try c.decodeIfPresent(String.self, forKey: .locale))
    case "consent-show":
      self = .consentShow(requestId: try c.decode(Int.self, forKey: .requestId), content: try c.decode(ConsentPanelContent.self, forKey: .content))
    case "consent-dismiss": self = .consentDismiss(requestId: try c.decode(Int.self, forKey: .requestId))
    case "pair-state":
      self = .pairState(deviceId: try c.decode(String.self, forKey: .deviceId), sessionId: try c.decode(String.self, forKey: .sessionId),
                        stage: try c.decode(String.self, forKey: .stage), code: try c.decodeIfPresent(String.self, forKey: .code),
                        reason: try c.decodeIfPresent(String.self, forKey: .reason))
    case "keep": self = .keep
    case "stop": self = .stop
    case "retire": self = .retire
    case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown \(other)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case let .hello(appVersion, version, features):
      try c.encode("hello", forKey: .type); try c.encode(appVersion, forKey: .appVersion); try c.encode(version, forKey: .protocol)
      try c.encodeIfPresent(features, forKey: .features)
    case let .gateway(config): try c.encode("gateway", forKey: .type); try c.encodeIfPresent(config, forKey: .config)
    case let .viewers(viewers): try c.encode("viewers", forKey: .type); try c.encode(viewers, forKey: .viewers)
    case let .viewerCredentials(credentials): try c.encode("viewer-credentials", forKey: .type); try c.encode(credentials, forKey: .credentials)
    case let .consentResult(requestId, granted, credential):
      try c.encode("consent-result", forKey: .type); try c.encode(requestId, forKey: .requestId)
      try c.encode(granted, forKey: .granted); try c.encodeIfPresent(credential, forKey: .credential)
    case let .endSession(id): try c.encode("end-session", forKey: .type); try c.encode(id, forKey: .sessionId)
    case let .consentProgress(requestId, state):
      try c.encode("consent-progress", forKey: .type); try c.encode(requestId, forKey: .requestId); try c.encode(state, forKey: .state)
    case let .peerIdentities(identities): try c.encode("peer-identities", forKey: .type); try c.encode(identities, forKey: .identities)
    case let .signResult(requestId, identity, error):
      try c.encode("sign-result", forKey: .type); try c.encode(requestId, forKey: .requestId)
      try c.encodeIfPresent(identity, forKey: .identity); try c.encodeIfPresent(error, forKey: .error)
    case let .openViewer(deviceId, name, relayOnly, udid, retrust):
      try c.encode("open-viewer", forKey: .type); try c.encode(deviceId, forKey: .deviceId); try c.encode(name, forKey: .name)
      try c.encodeIfPresent(relayOnly, forKey: .relayOnly); try c.encodeIfPresent(udid, forKey: .udid)
      try c.encodeIfPresent(retrust, forKey: .retrust)
    case let .showPermissions(locale): try c.encode("show-permissions", forKey: .type); try c.encodeIfPresent(locale, forKey: .locale)
    case let .consentShow(requestId, content):
      try c.encode("consent-show", forKey: .type); try c.encode(requestId, forKey: .requestId); try c.encode(content, forKey: .content)
    case let .consentDismiss(requestId): try c.encode("consent-dismiss", forKey: .type); try c.encode(requestId, forKey: .requestId)
    case let .pairState(deviceId, sessionId, stage, code, reason):
      try c.encode("pair-state", forKey: .type); try c.encodeIfPresent(code, forKey: .code); try c.encode(deviceId, forKey: .deviceId)
      try c.encodeIfPresent(reason, forKey: .reason); try c.encode(sessionId, forKey: .sessionId); try c.encode(stage, forKey: .stage)
    case .keep: try c.encode("keep", forKey: .type)
    case .stop: try c.encode("stop", forKey: .type)
    case .retire: try c.encode("retire", forKey: .type)
    }
  }
}

public enum HelperToApp: Codable, Equatable, Sendable {
  case welcome(helperVersion: String, pid: Int32, protocol: Int, features: [String]? = nil)
  case gatewayStatus(ready: Bool)
  /// `scope`: "simulator" asks about this Mac's Simulators; nil, the desktop.
  case consentRequest(requestId: Int, viewerDeviceId: String, viewerName: String, credential: String?, identity: ConsentIdentity? = nil,
                      scope: String? = nil)
  /// The session a consent request was for ended: the app closes its dialog and trusts nothing it answers.
  case consentCancel(requestId: Int)
  /// Sign this end of a stream session with the app's device identity.
  case signRequest(requestId: Int, fields: HelperSignFields)
  /// The helper met a device's key for the first time and pinned it; `verified: "code"`: its viewer
  /// trusted a Mac's changed key again after the digits were compared, replacing the one kept.
  case peerIdentity(deviceId: String, publicKey: String, verified: String? = nil)
  case publishing([PublishingSession])
  case localNetworkDenied
  /// `accessibility`, `inputMonitoring`, `screen` or `localNetwork`: the app guides the person at this Mac there.
  case permissionNeeded(String)
  /// Another Mac issued this device a credential for unattended access: the app keeps it.
  case viewerCredential(deviceId: String, credential: String)
  /// What the person pressed in a consent panel; nil: it was closed.
  case consentAnswer(requestId: Int, choice: String?)
  /// LobeHub Remote asks to pair this device with a computer, or cancels that pairing.
  case pairStart(deviceId: String)
  case pairCancel(sessionId: String)

  private enum Keys: String, CodingKey {
    case type, helperVersion, pid, `protocol`, ready, requestId, viewerDeviceId, viewerName, credential, sessions, permission, deviceId
    case features, identity, fields, publicKey, scope, verified, choice, sessionId
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "welcome":
      self = .welcome(helperVersion: try c.decode(String.self, forKey: .helperVersion), pid: try c.decode(Int32.self, forKey: .pid),
                      protocol: try c.decode(Int.self, forKey: .protocol), features: try c.decodeIfPresent([String].self, forKey: .features))
    case "gateway-status": self = .gatewayStatus(ready: try c.decode(Bool.self, forKey: .ready))
    case "consent-request":
      self = .consentRequest(requestId: try c.decode(Int.self, forKey: .requestId), viewerDeviceId: try c.decode(String.self, forKey: .viewerDeviceId),
                             viewerName: try c.decode(String.self, forKey: .viewerName), credential: try c.decodeIfPresent(String.self, forKey: .credential),
                             identity: try c.decodeIfPresent(ConsentIdentity.self, forKey: .identity),
                             scope: try c.decodeIfPresent(String.self, forKey: .scope))
    case "consent-cancel": self = .consentCancel(requestId: try c.decode(Int.self, forKey: .requestId))
    case "sign-request":
      self = .signRequest(requestId: try c.decode(Int.self, forKey: .requestId), fields: try c.decode(HelperSignFields.self, forKey: .fields))
    case "peer-identity":
      self = .peerIdentity(deviceId: try c.decode(String.self, forKey: .deviceId), publicKey: try c.decode(String.self, forKey: .publicKey),
                           verified: try c.decodeIfPresent(String.self, forKey: .verified))
    case "publishing": self = .publishing(try c.decode([PublishingSession].self, forKey: .sessions))
    case "local-network-denied": self = .localNetworkDenied
    case "permission-needed": self = .permissionNeeded(try c.decode(String.self, forKey: .permission))
    case "viewer-credential":
      self = .viewerCredential(deviceId: try c.decode(String.self, forKey: .deviceId), credential: try c.decode(String.self, forKey: .credential))
    case "consent-answer":
      self = .consentAnswer(requestId: try c.decode(Int.self, forKey: .requestId), choice: try c.decodeIfPresent(String.self, forKey: .choice))
    case "pair-start": self = .pairStart(deviceId: try c.decode(String.self, forKey: .deviceId))
    case "pair-cancel": self = .pairCancel(sessionId: try c.decode(String.self, forKey: .sessionId))
    case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown \(other)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case let .welcome(version, pid, proto, features):
      try c.encode("welcome", forKey: .type); try c.encode(version, forKey: .helperVersion)
      try c.encode(pid, forKey: .pid); try c.encode(proto, forKey: .protocol); try c.encodeIfPresent(features, forKey: .features)
    case let .gatewayStatus(ready): try c.encode("gateway-status", forKey: .type); try c.encode(ready, forKey: .ready)
    case let .consentRequest(requestId, viewerDeviceId, viewerName, credential, identity, scope):
      try c.encode("consent-request", forKey: .type); try c.encode(requestId, forKey: .requestId)
      try c.encode(viewerDeviceId, forKey: .viewerDeviceId); try c.encode(viewerName, forKey: .viewerName)
      try c.encodeIfPresent(credential, forKey: .credential); try c.encodeIfPresent(identity, forKey: .identity)
      try c.encodeIfPresent(scope, forKey: .scope)
    case let .consentCancel(requestId): try c.encode("consent-cancel", forKey: .type); try c.encode(requestId, forKey: .requestId)
    case let .signRequest(requestId, fields):
      try c.encode("sign-request", forKey: .type); try c.encode(requestId, forKey: .requestId); try c.encode(fields, forKey: .fields)
    case let .peerIdentity(deviceId, publicKey, verified):
      try c.encode("peer-identity", forKey: .type); try c.encode(deviceId, forKey: .deviceId); try c.encode(publicKey, forKey: .publicKey)
      try c.encodeIfPresent(verified, forKey: .verified)
    case let .publishing(sessions): try c.encode("publishing", forKey: .type); try c.encode(sessions, forKey: .sessions)
    case .localNetworkDenied: try c.encode("local-network-denied", forKey: .type)
    case let .permissionNeeded(permission): try c.encode("permission-needed", forKey: .type); try c.encode(permission, forKey: .permission)
    case let .viewerCredential(deviceId, credential):
      try c.encode("viewer-credential", forKey: .type); try c.encode(deviceId, forKey: .deviceId); try c.encode(credential, forKey: .credential)
    case let .consentAnswer(requestId, choice):
      try c.encode("consent-answer", forKey: .type); try c.encode(requestId, forKey: .requestId); try c.encodeIfPresent(choice, forKey: .choice)
    case let .pairStart(deviceId): try c.encode("pair-start", forKey: .type); try c.encode(deviceId, forKey: .deviceId)
    case let .pairCancel(sessionId): try c.encode("pair-cancel", forKey: .type); try c.encode(sessionId, forKey: .sessionId)
    }
  }
}
