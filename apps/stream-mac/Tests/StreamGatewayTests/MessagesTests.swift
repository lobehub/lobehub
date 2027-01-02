import Foundation
import Testing
@testable import StreamGateway

@Test func webSocketURLKeepsPrefixAndCarriesRouting() throws {
  let url = try #require(GatewayEndpoint.webSocketURL(
    base: "https://example.com/edge/gw//",
    query: .init(connectionId: "c1", deviceId: "mac", hostname: "studio", platform: "darwin",
                 channel: "stream-host", clientVersion: "2.3.13", userId: "u1")))
  let parts = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false))
  #expect(parts.scheme == "wss")
  #expect(parts.path == "/edge/gw/ws")
  let items = Dictionary(uniqueKeysWithValues: (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") })
  #expect(items == ["connectionId": "c1", "deviceId": "mac", "hostname": "studio", "platform": "darwin",
                    "channel": "stream-host", "clientVersion": "2.3.13", "userId": "u1"])
  #expect(GatewayEndpoint.webSocketURL(base: "http://localhost:8788/", query: .init(connectionId: "c", deviceId: "d"))?
    .absoluteString.hasPrefix("ws://localhost:8788/ws?") == true)
  #expect(GatewayEndpoint.webSocketURL(base: "wss://example.com", query: .init(connectionId: "c", deviceId: "d")) == nil)
}

@Test func authMessageMatchesTheTypeScriptClient() throws {
  let data = try JSONEncoder().encode(GatewayOutgoing.auth(.init(
    capabilities: .init(streaming: .init(desktop: true, simulator: false)), clientVersion: "1.0", token: "t", tokenType: "jwt")))
  let object = try JSONSerialization.jsonObject(with: data) as! NSDictionary
  #expect(object == ["type": "auth", "token": "t", "tokenType": "jwt", "clientVersion": "1.0",
                     "capabilities": ["streaming": ["desktop": true, "simulator": false]]] as NSDictionary)
}

@Test func streamSignalCarriesAnyPayload() throws {
  let signal = GatewayOutgoing.streamSignal(.init(kind: "candidate", payload: .object(["candidate": .string("a=x"), "mid": .string("0")]), sessionId: "s-123456789", targetDeviceId: "mac"))
  let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(signal)) as! NSDictionary
  #expect(object == ["type": "stream_signal", "kind": "candidate", "sessionId": "s-123456789", "targetDeviceId": "mac",
                     "payload": ["candidate": "a=x", "mid": "0"]] as NSDictionary)
}

@Test func decodesDeliveriesWithIceAndRelayLimits() throws {
  let json = #"{"type":"stream_signal","fromDeviceId":"mac","kind":"ice_servers","sessionId":"s1","relayUnavailable":false,"relayQuota":{"bitrateMbps":8,"fileBytes":null,"remainingBytes":1000},"iceServers":[{"urls":"stun:stun.cloudflare.com:3478"},{"urls":["turn:turn.example:3478?transport=udp","turns:turn.example:5349"],"username":"u","credential":"p"}]}"#
  guard case let .streamSignal(delivery) = GatewayIncoming.parse(Data(json.utf8)) else {
    Issue.record("not a stream signal"); return
  }
  #expect(delivery.kind == "ice_servers")
  #expect(delivery.fromDeviceId == "mac")
  #expect(delivery.iceServers?.map(\.urls) == [["stun:stun.cloudflare.com:3478"], ["turn:turn.example:3478?transport=udp", "turns:turn.example:5349"]])
  #expect(delivery.iceServers?[1].username == "u")
  #expect(delivery.relayQuota == .init(bitrateMbps: 8, fileBytes: nil, remainingBytes: 1000))
  #expect(delivery.relayUnavailable == false)
}

@Test func decodesGatewayRejectAndControlMessages() {
  let reject = #"{"type":"stream_signal","fromDeviceId":"mac","kind":"reject","sessionId":"s1","payload":{"reason":"busy","activeViewerDeviceId":"air"}}"#
  guard case let .streamSignal(delivery) = GatewayIncoming.parse(Data(reject.utf8)) else {
    Issue.record("not a stream signal"); return
  }
  #expect(delivery.rejectReason == "busy")
  #expect(GatewayIncoming.parse(Data(#"{"type":"auth_success"}"#.utf8)) == .authSuccess)
  #expect(GatewayIncoming.parse(Data(#"{"type":"auth_failed","reason":"expired"}"#.utf8)) == .authFailed(reason: "expired"))
  #expect(GatewayIncoming.parse(Data(#"{"type":"heartbeat_ack"}"#.utf8)) == .heartbeatAck)
  #expect(GatewayIncoming.parse(Data(#"{"type":"auth_expired"}"#.utf8)) == .authExpired)
  #expect(GatewayIncoming.parse(Data(#"{"type":"tool_call_request"}"#.utf8)) == .other(type: "tool_call_request"))
  #expect(GatewayIncoming.parse(Data("nope".utf8)) == nil)
}
