import Foundation

public enum GatewayEndpoint {
  /// The routing the gateway reads from the WebSocket URL (the token goes in the first message).
  public struct Query: Equatable, Sendable {
    public var connectionId: String
    public var deviceId: String
    public var hostname: String?
    public var platform: String?
    public var channel: String?
    public var clientVersion: String?
    public var userId: String?
    public var workspaceId: String?

    public init(connectionId: String, deviceId: String, hostname: String? = nil, platform: String? = nil,
                channel: String? = nil, clientVersion: String? = nil, userId: String? = nil, workspaceId: String? = nil) {
      self.connectionId = connectionId; self.deviceId = deviceId; self.hostname = hostname; self.platform = platform
      self.channel = channel; self.clientVersion = clientVersion; self.userId = userId; self.workspaceId = workspaceId
    }
  }

  /// `ws(s)://<host><prefix>/ws?…` for an http(s) gateway base, like the TypeScript client's
  /// `toDeviceGatewayWebSocketUrl`; nil for anything else.
  public static func webSocketURL(base: String, query: Query) -> URL? {
    guard var parts = URLComponents(string: base.trimmingCharacters(in: .whitespaces)),
          let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return nil }
    parts.scheme = scheme == "https" ? "wss" : "ws"
    var path = parts.path
    while path.hasSuffix("/") { path.removeLast() }
    parts.path = path + "/ws"
    parts.fragment = nil
    var items = [URLQueryItem(name: "connectionId", value: query.connectionId),
                 URLQueryItem(name: "deviceId", value: query.deviceId)]
    if let v = query.hostname { items.append(.init(name: "hostname", value: v)) }
    if let v = query.platform { items.append(.init(name: "platform", value: v)) }
    if let v = query.channel { items.append(.init(name: "channel", value: v)) }
    if let v = query.clientVersion { items.append(.init(name: "clientVersion", value: v)) }
    // A workspace device routes to the workspace principal; otherwise the personal one.
    if let v = query.workspaceId { items.append(.init(name: "workspaceId", value: v)) }
    else if let v = query.userId { items.append(.init(name: "userId", value: v)) }
    parts.queryItems = items
    return parts.url
  }
}
