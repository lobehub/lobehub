import Foundation
import StreamLink
import Testing
@testable import StreamHelper

@Test func aHomePageHearsTheComputersAndOpensOne() async throws {
  final class Opened: @unchecked Sendable { var calls: [String] = [] }
  let opened = Opened()
  let viewers = HelperViewers(send: { _ in })
  let feed = HomeFeed(fetch: { _, done in
    done(try! JSONSerialization.data(withJSONObject: ["result": ["data": ["json": [
      ["deviceId": "pc", "hostname": "innei-pc", "online": true, "lastSeen": "2026-12-31T10:00:00.000Z", "platform": "win32",
       "metadata": ["streaming": "1"], "channels": [["channel": "desktop"]]],
    ]]]]))
  })
  feed.setConfig(HelperGatewayConfig(deviceId: "self", gatewayUrl: "wss://gw", serverUrl: "https://s", token: "t", userId: "u"))
  viewers.home = feed
  viewers.onOpenViewer = { deviceId, name, rdp in opened.calls.append("\(deviceId) \(name) \(rdp)") }

  let path = NSTemporaryDirectory() + "lh-h-\(UUID().uuidString.prefix(6)).sock"
  let server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
  defer { server.close() }
  let app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "test.home")))
  let received = Received()
  app.onFrame = { received.add($0) }
  app.start()

  app.send(ViewerLinkMessage(type: "home").frame())
  try await eventually(5) { received.messages.contains { $0.type == "devices" && $0.devices?.first?.id == "pc" } }
  app.send(ViewerLinkMessage(type: "open-viewer", deviceId: "pc", name: "innei-pc", rdp: true).frame())
  try await eventually(5) { opened.calls == ["pc innei-pc true"] }
  // A home page is not a viewer: nothing is shown.
  #expect(!viewers.isShowing)
  app.close()
  try await eventually(5) { !feed.hasSubscribers }
}
