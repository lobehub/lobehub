import Foundation
import StreamLink
import Testing
@testable import StreamHelper

private func payload(_ rows: [[String: Any]]) -> Data {
  try! JSONSerialization.data(withJSONObject: ["result": ["data": ["json": rows]]])
}

private func row(_ id: String, friendly: String? = nil, host: String? = nil, platform: String? = "darwin", online: Bool = false,
                 lastSeen: String = "2026-12-31T10:00:00.000Z", scope: String = "personal", registered: Bool = true,
                 metadata: [String: String] = ["streaming": "1"], channels: [String]? = nil) -> [String: Any] {
  var row: [String: Any] = ["deviceId": id, "online": online, "lastSeen": lastSeen, "scope": scope, "registered": registered,
                            "channels": (channels ?? (online ? ["desktop"] : [])).map { ["channel": $0] },
                            "friendlyName": friendly ?? NSNull(), "hostname": host ?? NSNull(),
                            "platform": platform ?? NSNull(), "metadata": metadata]
  row["defaultCwd"] = NSNull()
  return row
}

@Test func readsPersonalComputersWithoutThisOne() throws {
  let data = payload([
    row("self", host: "this-mac", online: true),
    row("pc", host: "innei-pc", platform: "win32", online: true),
    row("studio", friendly: "Mac Studio", host: "studio.local", online: false, lastSeen: "2026-12-31T12:00:00.000Z"),
    row("mini", host: "mini", online: false, lastSeen: "2026-12-30T12:00:00.000Z"),
    row("ws", host: "shared", online: true, scope: "workspace"),
  ])
  let devices = try #require(HomeDevices.parse(data, selfId: "self"))
  #expect(devices.map(\.id) == ["pc", "studio", "mini"])
  #expect(devices[0] == HomeDevice(id: "pc", name: "innei-pc", platform: "win32", online: true,
                                   lastSeen: ISO8601DateFormatter.home.date(from: "2026-12-31T10:00:00.000Z"), canStream: true))
  #expect(devices[1].name == "Mac Studio")
}

@Test func namesFallBackToTheId() throws {
  let devices = try #require(HomeDevices.parse(payload([row("abc", platform: nil)]), selfId: "x"))
  #expect(devices.first?.name == "abc")
  #expect(devices.first?.platform == nil)
}

@Test func onlineFirstThenLastSeen() throws {
  let devices = try #require(HomeDevices.parse(payload([
    row("old", lastSeen: "2026-01-01T00:00:00.000Z"),
    row("on", online: true, lastSeen: "2025-01-01T00:00:00.000Z"),
    row("new", lastSeen: "2026-06-01T00:00:00.000Z"),
  ]), selfId: "x"))
  #expect(devices.map(\.id) == ["on", "new", "old"])
}

@Test func garbageIsNoList() {
  #expect(HomeDevices.parse(Data("nope".utf8), selfId: "x") == nil)
  #expect(HomeDevices.parse(try! JSONSerialization.data(withJSONObject: ["error": ["message": "UNAUTHORIZED"]]), selfId: "x") == nil)
}

@Test func asksTheServerWithTheSignIn() throws {
  let config = HelperGatewayConfig(deviceId: "self", gatewayUrl: "wss://gw", serverUrl: "https://app.example.com/", token: "tok", userId: "u")
  let request = try #require(HomeDevices.request(config))
  #expect(request.url?.absoluteString == "https://app.example.com/trpc/lambda/device.listDevices")
  #expect(request.value(forHTTPHeaderField: "Oidc-Auth") == "tok")
  #expect(request.httpMethod == "GET")
}

@Test func onlyComputersRunningLobeHubDesktopAreListed() throws {
  let devices = try #require(HomeDevices.parse(payload([
    row("cli", host: "server", online: true, metadata: [:], channels: ["cli"]),
    row("mac", host: "mac", online: true),
    row("old-pc", host: "old-pc", platform: "win32", metadata: ["remoteControl": "off"]),
  ]), selfId: "x"))
  #expect(devices.map(\.id) == ["mac", "old-pc"])
}

@Test func aComputerCanBeOpenedOnlyThroughALiveDesktopThatStreams() throws {
  let devices = try #require(HomeDevices.parse(payload([
    row("live", online: true),
    row("cli-only", online: true, channels: ["cli"]),
    row("pc-off", platform: "win32", online: true, metadata: ["remoteControl": "off"]),
    row("asleep", online: false),
  ]), selfId: "x"))
  let byId = Dictionary(uniqueKeysWithValues: devices.map { ($0.id, $0) })
  #expect(byId["live"]?.canStream == true)
  #expect(byId["cli-only"]?.canStream == false)
  #expect(byId["pc-off"]?.canStream == false)
  #expect(byId["pc-off"]?.remoteControl == "off")
  #expect(byId["asleep"]?.canStream == false)
}
