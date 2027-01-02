import Foundation
import Testing
@testable import StreamGateway

private final class Events: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [String] = []
  private var deliveries: [StreamSignalDelivery] = []
  func add(_ item: String) { lock.withLock { items.append(item) } }
  func add(_ delivery: StreamSignalDelivery) { lock.withLock { deliveries.append(delivery) } }
  var all: [String] { lock.withLock { items } }
  var signals: [StreamSignalDelivery] { lock.withLock { deliveries } }
}

private func client(_ gateway: FakeGateway, _ events: Events, timing: GatewayClient.Timing = .init(
  heartbeatInterval: 30, maxMissedHeartbeats: 3, connectTimeout: 15, initialReconnectDelay: 0.05, maxReconnectDelay: 0.2
)) -> GatewayClient {
  let client = GatewayClient(
    config: .init(gatewayURL: gateway.url, token: "token-1", tokenType: "jwt", deviceId: "air", connectionId: "air-helper",
                  channel: "stream-host", userId: "u1", capabilities: .init(streaming: .init(desktop: true, simulator: false))),
    timing: timing)
  client.onStatus = { events.add("status:\($0)") }
  client.onStreamSignal = { events.add($0) }
  client.onReplaced = { events.add("replaced") }
  client.onAuthFailed = { events.add("auth_failed:\($0)") }
  return client
}

@Test func authenticatesFirstThenRelaysStreamSignals() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  let events = Events()
  let c = client(gateway, events)
  c.connect()
  try await eventually { events.all.contains("status:connected") }
  let first = try #require(gateway.connections.first)
  #expect(first.received.first?["type"] as? String == "auth")
  #expect(first.received.first?["token"] as? String == "token-1")

  c.sendStreamSignal(.init(kind: "open", sessionId: "session-0001", targetDeviceId: "mac"))
  try await eventually { first.received.contains { $0["type"] as? String == "stream_signal" } }
  first.send(#"{"type":"stream_signal","fromDeviceId":"mac","kind":"ice_servers","sessionId":"session-0001","iceServers":[]}"#)
  try await eventually { !events.signals.isEmpty }
  #expect(events.signals.first?.kind == "ice_servers")
  c.disconnect()
}

@Test func reconnectsAfterMissedHeartbeats() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  gateway.autoHeartbeatAck = false
  let events = Events()
  let c = client(gateway, events, timing: .init(heartbeatInterval: 0.05, maxMissedHeartbeats: 3, connectTimeout: 15,
                                                initialReconnectDelay: 0.05, maxReconnectDelay: 0.2))
  c.connect()
  try await eventually { gateway.connections.count >= 2 }
  let heartbeats = gateway.connections[0].received.filter { $0["type"] as? String == "heartbeat" }.count
  #expect(heartbeats == 3)
  c.disconnect()
}

@Test func staysDownWhenAnotherClientTakesTheConnectionId() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  let events = Events()
  let c = client(gateway, events)
  c.connect()
  try await eventually { events.all.contains("status:connected") }
  gateway.connections[0].close(reason: "Replaced by new connection")
  try await eventually { events.all.contains("replaced") }
  try await Task.sleep(for: .milliseconds(300))
  #expect(gateway.connections.count == 1)
}

@Test func reconnectsAtOnceWhenAskedAfterTheMacWakes() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  let events = Events()
  // Long heartbeats and backoff: only reconnectNow can open the second socket in time.
  let c = client(gateway, events, timing: .init(heartbeatInterval: 30, maxMissedHeartbeats: 3, connectTimeout: 15,
                                                initialReconnectDelay: 30, maxReconnectDelay: 30))
  c.connect()
  try await eventually { events.all.contains("status:connected") }
  c.reconnectNow()
  try await eventually { gateway.connections.count == 2 && events.all.filter { $0 == "status:connected" }.count == 2 }
  c.disconnect()
  try await eventually { events.all.last == "status:disconnected" }
  // Disconnected by the user: waking does not bring it back.
  c.reconnectNow()
  try await Task.sleep(for: .milliseconds(300))
  #expect(gateway.connections.count == 2)
}

@Test func reconnectsAfterAnOrdinaryClose() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  let events = Events()
  let c = client(gateway, events)
  c.connect()
  try await eventually { events.all.contains("status:connected") }
  gateway.connections[0].close(reason: "deploy")
  try await eventually { gateway.connections.count == 2 && events.all.filter { $0 == "status:connected" }.count == 2 }
  c.disconnect()
}

@Test func aRefreshedTokenAfterADisconnectByTheUserDoesNotReconnect() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  let events = Events()
  let c = client(gateway, events)
  c.connect()
  try await eventually { events.all.contains("status:connected") }
  c.disconnect()
  try await eventually { events.all.last == "status:disconnected" }
  c.updateToken("token-2")
  try await Task.sleep(for: .milliseconds(300))
  #expect(gateway.connections.count == 1)
}

@Test func givesUpOnAuthFailureAndUsesARefreshedToken() async throws {
  let gateway = try FakeGateway()
  defer { gateway.stop() }
  gateway.autoAuth = false
  let events = Events()
  let c = client(gateway, events)
  c.connect()
  try await eventually { gateway.connections.first?.received.isEmpty == false }
  gateway.connections[0].send(#"{"type":"auth_failed","reason":"token expired"}"#)
  try await eventually { events.all.contains("auth_failed:token expired") }
  try await Task.sleep(for: .milliseconds(300))
  #expect(gateway.connections.count == 1)

  // The app refreshes the token: the helper is back without being told to connect.
  gateway.autoAuth = true
  c.updateToken("token-2")
  try await eventually { events.all.contains("status:connected") }
  #expect(gateway.connections.last?.received.first?["token"] as? String == "token-2")
  c.disconnect()
}
