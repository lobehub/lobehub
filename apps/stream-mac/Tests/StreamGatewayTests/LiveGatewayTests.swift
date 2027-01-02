import Foundation
import Testing
@testable import StreamGateway

private let env = ProcessInfo.processInfo.environment
private let live = env["STREAM_GATEWAY_URL"] != nil && env["STREAM_GATEWAY_TOKEN"] != nil && env["STREAM_GATEWAY_USER"] != nil

private final class Inbox: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [StreamSignalDelivery] = []
  private var connected = false
  func add(_ item: StreamSignalDelivery) { lock.withLock { items.append(item) } }
  func setConnected() { lock.withLock { connected = true } }
  var isConnected: Bool { lock.withLock { connected } }
  func first(_ kind: String) -> StreamSignalDelivery? { lock.withLock { items.first { $0.kind == kind } } }
}

private func liveClient(deviceId: String, _ inbox: Inbox) -> GatewayClient {
  let client = GatewayClient(config: .init(
    gatewayURL: env["STREAM_GATEWAY_URL"]!, token: env["STREAM_GATEWAY_TOKEN"]!, deviceId: deviceId,
    connectionId: "\(deviceId)-helper", channel: "stream-host", userId: env["STREAM_GATEWAY_USER"]!,
    capabilities: .init(streaming: .init(desktop: true, simulator: false))))
  client.onStatus = { if $0 == .connected { inbox.setConnected() } }
  client.onStreamSignal = { inbox.add($0) }
  return client
}

/// Against a real Device Gateway (scripts/live-gateway-test.sh runs one locally with wrangler):
/// two native helpers of one account negotiate a session over their stream-host connections.
@Test(.enabled(if: live, "set STREAM_GATEWAY_URL / _TOKEN / _USER, or run scripts/live-gateway-test.sh"))
func twoHelpersNegotiateThroughTheGateway() async throws {
  let viewerInbox = Inbox(), publisherInbox = Inbox()
  let viewer = liveClient(deviceId: "air", viewerInbox)
  let publisher = liveClient(deviceId: "studio", publisherInbox)
  defer { viewer.disconnect(); publisher.disconnect() }
  viewer.connect()
  publisher.connect()
  try await eventually(10) { viewerInbox.isConnected && publisherInbox.isConnected }

  viewer.sendStreamSignal(.init(kind: "open", sessionId: "session-live-1", targetDeviceId: "studio"))
  try await eventually(10) { publisherInbox.first("open") != nil && viewerInbox.first("ice_servers") != nil }
  #expect(publisherInbox.first("open")?.fromDeviceId == "air")
  #expect(viewerInbox.first("ice_servers")?.iceServers?.isEmpty == false)

  publisher.sendStreamSignal(.init(kind: "offer", payload: .object(["sdp": .string("v=0"), "type": .string("offer")]),
                                   sessionId: "session-live-1", targetDeviceId: "air"))
  try await eventually(10) { viewerInbox.first("offer") != nil }
  #expect(viewerInbox.first("offer")?.payload?["sdp"]?.string == "v=0")

  viewer.sendStreamSignal(.init(kind: "answer", payload: .object(["sdp": .string("v=0 answer")]),
                                sessionId: "session-live-1", targetDeviceId: "studio"))
  try await eventually(10) { publisherInbox.first("answer") != nil }
  #expect(publisherInbox.first("answer")?.fromDeviceId == "air")
}
