import Foundation
import StreamGateway

/// Drives the helper's own Device Gateway connection from the app's sign-in: a new connection per
/// account or device, a token swap otherwise. Ready means stream opens can reach this helper.
public final class GatewayAdapter: GatewayConnector, @unchecked Sendable {
  public var onReady: (@Sendable (Bool) -> Void)?
  public var onStreamSignal: (@Sendable (StreamSignalDelivery) -> Void)?
  /// Signed out, or switched to another account or device: the sessions of the old one end.
  public var onDisconnected: (@Sendable () -> Void)?
  /// Connected, the first time or again: the gateway knows none of the sessions from before.
  public var onConnected: (@Sendable () -> Void)?
  private let lock = NSLock()
  private var client: GatewayClient?
  private let connectionId: String
  private let capabilities: Capabilities?
  private let clientVersion: String?

  /// `capabilities` stays nil until this helper can publish: without `streaming` the gateway never
  /// sends it a viewer's open, so the app's own publisher keeps serving them.
  public init(connectionId: String, capabilities: Capabilities?, clientVersion: String?) {
    self.connectionId = connectionId
    self.capabilities = capabilities
    self.clientVersion = clientVersion
  }

  public var gateway: GatewayClient? { lock.withLock { client } }

  public func connect(_ config: HelperGatewayConfig) {
    let next = GatewayClient(config: .init(
      gatewayURL: config.gatewayUrl, token: config.token, deviceId: config.deviceId, connectionId: connectionId,
      channel: "stream-host", userId: config.userId, clientVersion: clientVersion, capabilities: capabilities))
    next.onStatus = { [weak self] status in
      if status == .connected { self?.onConnected?() }
      self?.onReady?(status == .connected)
    }
    next.onStreamSignal = { [weak self] delivery in self?.onStreamSignal?(delivery) }
    lock.withLock { client = next }
    next.connect()
  }

  public func updateToken(_ token: String) { gateway?.updateToken(token) }

  public func disconnect() {
    let previous = lock.withLock { () -> GatewayClient? in defer { client = nil }; return client }
    previous?.disconnect()
    onReady?(false)
    if previous != nil { onDisconnected?() }
  }
}

/// Files the helper keeps beside its socket.
public enum HelperFiles {
  /// The helper's gateway connection id, kept across restarts so a new helper replaces the socket
  /// of one that died instead of sitting beside it.
  public static func connectionId(besideSocket socket: String) -> String {
    let file = (socket as NSString).deletingLastPathComponent + "/connection-id"
    if let existing = try? String(contentsOfFile: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
       !existing.isEmpty {
      return existing
    }
    let id = UUID().uuidString.lowercased()
    try? FileManager.default.createDirectory(atPath: (file as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
    try? id.write(toFile: file, atomically: true, encoding: .utf8)
    return id
  }
}

