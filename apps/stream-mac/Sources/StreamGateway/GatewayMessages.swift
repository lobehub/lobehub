import Foundation

/// What this device can publish (packages/device-gateway-client `DeviceCapabilities`).
public struct Capabilities: Codable, Equatable, Sendable {
  public struct Streaming: Codable, Equatable, Sendable {
    public var desktop: Bool
    /// Keeps a guest to what its grant allows and ends it on time; the gateway sends guests nowhere else.
    public var guests: Bool?
    public var simulator: Bool
    public init(desktop: Bool, simulator: Bool, guests: Bool? = nil) {
      self.desktop = desktop; self.simulator = simulator; self.guests = guests
    }
  }
  public var streaming: Streaming?
  public init(streaming: Streaming?) { self.streaming = streaming }
}

public struct AuthMessage: Codable, Equatable, Sendable {
  public var capabilities: Capabilities?
  public var clientVersion: String?
  public var token: String
  public var tokenType: String?
}

/// Device → gateway, inside an open session (or `open` to start one).
public struct StreamSignal: Codable, Equatable, Sendable {
  public var kind: String
  public var payload: JSONValue?
  public var sessionId: String
  public var targetDeviceId: String
  public init(kind: String, payload: JSONValue? = nil, sessionId: String, targetDeviceId: String) {
    self.kind = kind; self.payload = payload; self.sessionId = sessionId; self.targetDeviceId = targetDeviceId
  }
}

public enum GatewayOutgoing: Encodable, Sendable {
  case auth(AuthMessage)
  case heartbeat
  case streamSignal(StreamSignal)

  private enum Keys: String, CodingKey { case type }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case let .auth(message): try c.encode("auth", forKey: .type); try message.encode(to: encoder)
    case .heartbeat: try c.encode("heartbeat", forKey: .type)
    case let .streamSignal(signal): try c.encode("stream_signal", forKey: .type); try signal.encode(to: encoder)
    }
  }
}

public struct IceServer: Codable, Equatable, Sendable {
  public var urls: [String]
  public var username: String?
  public var credential: String?

  public init(urls: [String], username: String? = nil, credential: String? = nil) {
    self.urls = urls; self.username = username; self.credential = credential
  }

  private enum Keys: String, CodingKey { case urls, username, credential }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    if let list = try? c.decode([String].self, forKey: .urls) {
      urls = list
    } else {
      urls = [try c.decode(String.self, forKey: .urls)]
    }
    username = try c.decodeIfPresent(String.self, forKey: .username)
    credential = try c.decodeIfPresent(String.self, forKey: .credential)
  }
}

/// What the plan lets this month's relay carry; nil is no limit.
public struct RelayQuota: Codable, Equatable, Sendable {
  public var bitrateMbps: Double?
  public var fileBytes: Int?
  public var remainingBytes: Int?
}

/// Someone else watching on a grant this Mac's owner gave, as the gateway read it from their token.
public struct StreamGuest: Codable, Equatable, Sendable {
  /// `view` or `control`; anything else is treated as `view`.
  public var access: String
  /// Milliseconds since 1970; `guest_renewed` moves it on.
  public var expiresAt: Double
  public var grantId: String
  public var name: String?
  public var userId: String
}

/// Gateway → device. `fromDeviceId` is stamped by the gateway, never trusted from the peer.
public struct StreamSignalDelivery: Codable, Equatable, Sendable {
  public var fromDeviceId: String
  /// On `open` and `guest_renewed`, when the viewer is not one of the owner's devices.
  public var guest: StreamGuest?
  public var iceServers: [IceServer]?
  public var kind: String
  public var payload: JSONValue?
  public var relayQuota: RelayQuota?
  public var relayUnavailable: Bool?
  public var sessionId: String

  /// `payload.reason` of a `reject`, from the peer or the gateway (busy, target_offline, …).
  public var rejectReason: String? { kind == "reject" ? payload?["reason"]?.string : nil }
}

public enum GatewayIncoming: Equatable, Sendable {
  case authSuccess
  case authFailed(reason: String)
  case authExpired
  case heartbeatAck
  case streamSignal(StreamSignalDelivery)
  /// Everything the streaming helper does not handle (tool calls, tunnels…): it never asks for them.
  case other(type: String)

  public static func parse(_ data: Data) -> GatewayIncoming? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let type = object["type"] as? String else { return nil }
    switch type {
    case "auth_success": return .authSuccess
    case "auth_failed": return .authFailed(reason: object["reason"] as? String ?? "Unknown reason")
    case "auth_expired": return .authExpired
    case "heartbeat_ack": return .heartbeatAck
    case "stream_signal":
      return (try? JSONDecoder().decode(StreamSignalDelivery.self, from: data)).map { .streamSignal($0) }
    default: return .other(type: type)
    }
  }
}
