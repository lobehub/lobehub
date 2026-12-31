import Foundation
import StreamPublisher

/// The local link to LobeHub's main process; the TypeScript side is
/// apps/desktop/src/main/modules/streaming/native/protocol.ts and both test the shared fixtures.
public enum HelperProtocol {
  /// Bumped whenever a message changes shape; an app and a helper that disagree do not talk.
  public static let version = 1
  /// One newline-delimited JSON line may not exceed this; a peer sending more is cut off.
  public static let maxLineBytes = 1024 * 1024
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
  /// What someone else watching on a grant may do; absent for the owner's own devices.
  public var guest: GuestAccess?
  public init(id: String, source: Source?, startedAt: Double, viewerName: String, windows: [String]? = nil, guest: GuestAccess? = nil) {
    self.id = id; self.source = source; self.startedAt = startedAt; self.viewerName = viewerName; self.windows = windows
    self.guest = guest
  }
}

public enum AppToHelper: Codable, Equatable, Sendable {
  case hello(appVersion: String, protocol: Int)
  case gateway(HelperGatewayConfig?)
  case viewers([String: UnattendedViewer])
  /// The credentials other Macs issued this device for unattended access, by Mac.
  case viewerCredentials([String: String])
  case consentResult(requestId: Int, granted: Bool, credential: String?)
  case endSession(String)
  /// Make (or refresh) the viewer app of another Mac and open it.
  case openViewer(deviceId: String, name: String, relayOnly: Bool?, udid: String? = nil)
  /// Show the permissions window, in LobeHub's language.
  case showPermissions(locale: String?)
  case keep
  case stop
  case retire

  private enum Keys: String, CodingKey {
    case type, appVersion, `protocol`, config, viewers, requestId, granted, credential, sessionId, deviceId, name, relayOnly, udid, credentials, locale
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "hello": self = .hello(appVersion: try c.decode(String.self, forKey: .appVersion), protocol: try c.decode(Int.self, forKey: .protocol))
    case "gateway": self = .gateway(try c.decodeIfPresent(HelperGatewayConfig.self, forKey: .config))
    case "viewers": self = .viewers(try c.decode([String: UnattendedViewer].self, forKey: .viewers))
    case "viewer-credentials": self = .viewerCredentials(try c.decode([String: String].self, forKey: .credentials))
    case "consent-result":
      self = .consentResult(requestId: try c.decode(Int.self, forKey: .requestId), granted: try c.decode(Bool.self, forKey: .granted),
                            credential: try c.decodeIfPresent(String.self, forKey: .credential))
    case "end-session": self = .endSession(try c.decode(String.self, forKey: .sessionId))
    case "open-viewer":
      self = .openViewer(deviceId: try c.decode(String.self, forKey: .deviceId), name: try c.decode(String.self, forKey: .name),
                         relayOnly: try c.decodeIfPresent(Bool.self, forKey: .relayOnly), udid: try c.decodeIfPresent(String.self, forKey: .udid))
    case "show-permissions": self = .showPermissions(locale: try c.decodeIfPresent(String.self, forKey: .locale))
    case "keep": self = .keep
    case "stop": self = .stop
    case "retire": self = .retire
    case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown \(other)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case let .hello(appVersion, version):
      try c.encode("hello", forKey: .type); try c.encode(appVersion, forKey: .appVersion); try c.encode(version, forKey: .protocol)
    case let .gateway(config): try c.encode("gateway", forKey: .type); try c.encodeIfPresent(config, forKey: .config)
    case let .viewers(viewers): try c.encode("viewers", forKey: .type); try c.encode(viewers, forKey: .viewers)
    case let .viewerCredentials(credentials): try c.encode("viewer-credentials", forKey: .type); try c.encode(credentials, forKey: .credentials)
    case let .consentResult(requestId, granted, credential):
      try c.encode("consent-result", forKey: .type); try c.encode(requestId, forKey: .requestId)
      try c.encode(granted, forKey: .granted); try c.encodeIfPresent(credential, forKey: .credential)
    case let .endSession(id): try c.encode("end-session", forKey: .type); try c.encode(id, forKey: .sessionId)
    case let .openViewer(deviceId, name, relayOnly, udid):
      try c.encode("open-viewer", forKey: .type); try c.encode(deviceId, forKey: .deviceId); try c.encode(name, forKey: .name)
      try c.encodeIfPresent(relayOnly, forKey: .relayOnly); try c.encodeIfPresent(udid, forKey: .udid)
    case let .showPermissions(locale): try c.encode("show-permissions", forKey: .type); try c.encodeIfPresent(locale, forKey: .locale)
    case .keep: try c.encode("keep", forKey: .type)
    case .stop: try c.encode("stop", forKey: .type)
    case .retire: try c.encode("retire", forKey: .type)
    }
  }
}

public enum HelperToApp: Codable, Equatable, Sendable {
  case welcome(helperVersion: String, pid: Int32, protocol: Int)
  case gatewayStatus(ready: Bool)
  case consentRequest(requestId: Int, viewerDeviceId: String, viewerName: String, credential: String?)
  case publishing([PublishingSession])
  case localNetworkDenied
  /// `accessibility`, `inputMonitoring`, `screen` or `localNetwork`: the app guides the person at this Mac there.
  case permissionNeeded(String)
  /// Another Mac issued this device a credential for unattended access: the app keeps it.
  case viewerCredential(deviceId: String, credential: String)

  private enum Keys: String, CodingKey {
    case type, helperVersion, pid, `protocol`, ready, requestId, viewerDeviceId, viewerName, credential, sessions, permission, deviceId
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "welcome":
      self = .welcome(helperVersion: try c.decode(String.self, forKey: .helperVersion), pid: try c.decode(Int32.self, forKey: .pid),
                      protocol: try c.decode(Int.self, forKey: .protocol))
    case "gateway-status": self = .gatewayStatus(ready: try c.decode(Bool.self, forKey: .ready))
    case "consent-request":
      self = .consentRequest(requestId: try c.decode(Int.self, forKey: .requestId), viewerDeviceId: try c.decode(String.self, forKey: .viewerDeviceId),
                             viewerName: try c.decode(String.self, forKey: .viewerName), credential: try c.decodeIfPresent(String.self, forKey: .credential))
    case "publishing": self = .publishing(try c.decode([PublishingSession].self, forKey: .sessions))
    case "local-network-denied": self = .localNetworkDenied
    case "permission-needed": self = .permissionNeeded(try c.decode(String.self, forKey: .permission))
    case "viewer-credential":
      self = .viewerCredential(deviceId: try c.decode(String.self, forKey: .deviceId), credential: try c.decode(String.self, forKey: .credential))
    case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown \(other)")
    }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case let .welcome(version, pid, proto):
      try c.encode("welcome", forKey: .type); try c.encode(version, forKey: .helperVersion)
      try c.encode(pid, forKey: .pid); try c.encode(proto, forKey: .protocol)
    case let .gatewayStatus(ready): try c.encode("gateway-status", forKey: .type); try c.encode(ready, forKey: .ready)
    case let .consentRequest(requestId, viewerDeviceId, viewerName, credential):
      try c.encode("consent-request", forKey: .type); try c.encode(requestId, forKey: .requestId)
      try c.encode(viewerDeviceId, forKey: .viewerDeviceId); try c.encode(viewerName, forKey: .viewerName)
      try c.encodeIfPresent(credential, forKey: .credential)
    case let .publishing(sessions): try c.encode("publishing", forKey: .type); try c.encode(sessions, forKey: .sessions)
    case .localNetworkDenied: try c.encode("local-network-denied", forKey: .type)
    case let .permissionNeeded(permission): try c.encode("permission-needed", forKey: .type); try c.encode(permission, forKey: .permission)
    case let .viewerCredential(deviceId, credential):
      try c.encode("viewer-credential", forKey: .type); try c.encode(deviceId, forKey: .deviceId); try c.encode(credential, forKey: .credential)
    }
  }
}
