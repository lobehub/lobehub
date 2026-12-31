import Foundation
import Security
@testable import StreamGateway
import StreamLink
import StreamProtocol
import StreamPublisher
import Testing
@testable import StreamHelper

private let env = ProcessInfo.processInfo.environment
private let live = env["STREAM_GATEWAY_URL"] != nil && env["STREAM_GATEWAY_TOKEN"] != nil && env["STREAM_GATEWAY_USER"] != nil
  && env["STREAM_GATEWAY_KEY"] != nil && env["STREAM_GATEWAY_SERVICE_TOKEN"] != nil

/// Told apart by run: a gateway started again on the same checkout remembers the grants taken back.
private let run = UUID().uuidString.prefix(8)

private func base64URL(_ data: Data) -> String {
  data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

/// A `device-stream` token as the LobeHub server signs one after the owner agrees.
private func guestToken(_ grant: String, device: String, access: String = "view", seconds: Int) throws -> String {
  let now = Int(Date().timeIntervalSince1970)
  let claims: [String: Any] = ["purpose": "device-stream", "sub": "mia", "owner_id": env["STREAM_GATEWAY_USER"]!, "device_id": device,
                               "grant_id": grant, "access": access, "viewer_name": "Mia", "iat": now, "exp": now + seconds]
  let signed = base64URL(Data(#"{"alg":"RS256"}"#.utf8)) + "." + base64URL(try JSONSerialization.data(withJSONObject: claims))
  let attributes = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPrivate] as CFDictionary
  let key = try #require(SecKeyCreateWithData(Data(base64Encoded: env["STREAM_GATEWAY_KEY"]!)! as CFData, attributes, nil))
  let signature = try #require(SecKeyCreateSignature(key, .rsaSignatureMessagePKCS1v15SHA256, Data(signed.utf8) as CFData, nil))
  return signed + "." + base64URL(signature as Data)
}

/// The owner's Mac: the helper's sessions on its own gateway connection, wired as main.swift does.
private final class Host: @unchecked Sendable {
  let sessions: HelperSessions
  private let client: GatewayClient
  private let lock = NSLock()
  private var connects = 0
  var connected: Int { lock.withLock { connects } }

  init(_ device: String, guests: Bool = true, refusedGrantsFile: URL? = nil) {
    let client = GatewayClient(config: .init(
      gatewayURL: env["STREAM_GATEWAY_URL"]!, token: env["STREAM_GATEWAY_TOKEN"]!, deviceId: device, connectionId: "\(device)-helper",
      userId: env["STREAM_GATEWAY_USER"]!, capabilities: .init(streaming: .init(desktop: true, simulator: false, guests: guests))))
    self.client = client
    sessions = HelperSessions(send: { client.sendStreamSignal($0) }, refusedGrantsFile: refusedGrantsFile, makeOptions: {
      DesktopPublisherOptions(requestConsent: { _, _ in ConsentAnswer(granted: false) }, openInput: { _ in nil })
    })
    sessions.bindAddress = "127.0.0.1"
    client.onStreamSignal = { [sessions] in sessions.handle($0) }
    client.onStatus = { [weak self] in
      guard let self, $0 == .connected else { return }
      sessions.gatewayConnected()
      lock.withLock { self.connects += 1 }
    }
    client.connect()
  }

  func reconnect() { client.disconnect(); client.connect() }
  func stop() { sessions.endAll(reason: "test"); client.disconnect() }
}

/// The colleague: a `stream-viewer` connection with nothing but the grant's token.
private final class Guest: @unchecked Sendable {
  private let socket: URLSessionWebSocketTask
  private let viewers: HelperViewers
  private let server: FrameServer
  private let app: FrameSocket
  private let received = Received()
  private let lock = NSLock()
  private var types: [String] = []
  private var renewals: [Bool] = []
  private var reasons: [String] = []
  var renewed: [Bool] { lock.withLock { renewals } }
  var authenticated: Bool { lock.withLock { types.contains("auth_success") } }
  var turnedAway: Bool { lock.withLock { types.contains("auth_failed") } }
  var frames: Int { received.keyframes }
  /// Why its viewer says it ended, whoever said so.
  var ended: [String] { received.messages.compactMap { $0.type == "state" && $0.state == "ended" ? $0.reason ?? "" : nil } }
  private var opens: Int { received.messages.filter { $0.type == "control-open" }.count }
  /// Why each session ended, as the gateway passed it on.
  var endings: [String] { lock.withLock { reasons } }

  init(_ token: String) throws {
    let url = try #require(GatewayEndpoint.webSocketURL(base: env["STREAM_GATEWAY_URL"]!, query: .init(
      connectionId: UUID().uuidString, deviceId: "mias-mac", hostname: "mia", platform: "darwin", channel: "stream-viewer",
      clientVersion: nil, userId: env["STREAM_GATEWAY_USER"]!, workspaceId: nil)))
    let socket = URLSession.shared.webSocketTask(with: url)
    self.socket = socket
    let viewers = HelperViewers(send: { signal in
      guard let data = try? JSONEncoder().encode(GatewayOutgoing.streamSignal(signal)) else { return }
      socket.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }, timing: .init(connectTimeout: 30, disconnectGrace: 1, localNetworkGrace: 5))
    viewers.bindAddress = "127.0.0.1"
    self.viewers = viewers
    let path = NSTemporaryDirectory() + "lh-l-\(UUID().uuidString.prefix(6)).sock"
    server = try FrameServer(path: path, queue: viewers.queue, admit: { _ in true }) { viewers.attach($0) }
    app = try #require(FrameSocket.connect(path: path, queue: DispatchQueue(label: "guest.app")))
    app.onFrame = { [received] in received.add($0) }
    app.start()
    socket.resume()
    send(["type": "auth", "token": token, "tokenType": "jwt"])
    receive()
  }

  private func send(_ object: [String: Any]) {
    socket.send(.string(String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self))) { _ in }
  }

  private func receive() {
    socket.receive { [weak self] result in
      guard let self, case let .success(.string(text)) = result else { return }
      let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
      lock.withLock {
        types.append(object?["type"] as? String ?? "")
        if object?["type"] as? String == "stream_grant_renewed" { renewals.append(object?["ok"] as? Bool ?? false) }
      }
      if case let .streamSignal(delivery)? = GatewayIncoming.parse(Data(text.utf8)) {
        if ["close", "reject"].contains(delivery.kind) { lock.withLock { reasons.append(delivery.payload?["reason"]?.string ?? "") } }
        viewers.handle(delivery)
      }
      receive()
    }
  }

  func renew(_ token: String) { send(["type": "stream_grant_renew", "token": token]) }
  func open(_ device: String) { app.send(ViewerLinkMessage(type: "open", deviceId: device).frame()) }
  /// Opens the device and picks its screen: from then on the host lists the guest.
  func watch(_ device: String, on host: Host) async throws {
    let opened = opens
    open(device)
    try await eventually(10) { opens > opened }
    select()
    try await eventually(10) { host.sessions.publishing.count == 1 }
  }
  private func select() {
    for json in [#"{"type":"hello","protocol":1,"viewerName":"x","decoders":{"h264":true,"hevc":true}}"#,
                 #"{"type":"select","source":{"kind":"display"}}"#] {
      app.send(ViewerLinkMessage(type: "control", message: JSONObject(Data(json.utf8))).frame())
    }
  }

  func close() {
    viewers.endAll(reason: "test")
    app.close()
    server.close()
    socket.cancel(with: .normalClosure, reason: nil)
  }
}

private func revoke(_ grant: String) async throws {
  var request = URLRequest(url: URL(string: env["STREAM_GATEWAY_URL"]! + "/api/device/stream/revoke")!)
  request.httpMethod = "POST"
  request.setValue("Bearer \(env["STREAM_GATEWAY_SERVICE_TOKEN"]!)", forHTTPHeaderField: "Authorization")
  request.setValue("application/json", forHTTPHeaderField: "Content-Type")
  request.httpBody = try JSONSerialization.data(withJSONObject: ["grantId": grant, "userId": env["STREAM_GATEWAY_USER"]!])
  let (_, response) = try await URLSession.shared.data(for: request)
  #expect((response as? HTTPURLResponse)?.statusCode == 200)
}

/// Against a real Device Gateway (scripts/live-gateway-test.sh runs one locally with wrangler): a
/// colleague's connection, the owner's helper, and the picture between them.
@Suite(.serialized, .enabled(if: live, "run scripts/live-gateway-test.sh")) struct LiveGuestTests {
  @Test func aGuestSeesTheScreenPastARenewalUntilTheGrantIsRevoked() async throws {
    let host = Host("live-view")
    defer { host.stop() }
    try await eventually(10) { host.connected == 1 }
    let started = Date()
    let first = try guestToken("view-\(run)", device: "live-view", seconds: 15)
    let guest = try Guest(first)
    defer { guest.close() }
    try await eventually(10) { guest.authenticated }
    try await guest.watch("live-view", on: host)
    try await eventually(10) { guest.frames > 0 }
    #expect(host.sessions.publishing.map(\.viewerName) == ["Mia"])
    #expect(host.sessions.publishing.first?.guest == .view)
    // Not the same grant: refused, and the one it has still holds.
    guest.renew(try guestToken("view-\(run)", device: "live-view", access: "control", seconds: 300))
    try await eventually { guest.renewed == [false] }
    let second = try guestToken("view-\(run)", device: "live-view", seconds: 300)
    guest.renew(second)
    try await eventually { guest.renewed == [false, true] }
    try await Task.sleep(for: .seconds(max(0, 17 - Date().timeIntervalSince(started))))
    #expect(guest.endings.isEmpty && host.sessions.publishing.count == 1)
    try await revoke("view-\(run)")
    try await eventually { guest.endings == ["grant_revoked"] && host.sessions.publishing.isEmpty }
    let again = try Guest(second)
    defer { again.close() }
    try await eventually(10) { again.turnedAway }
    #expect(!again.authenticated)
  }

  @Test func aGrantNobodyRenewsEndsForBoth() async throws {
    let host = Host("live-expiry")
    defer { host.stop() }
    try await eventually(10) { host.connected == 1 }
    let guest = try Guest(try guestToken("expiry-\(run)", device: "live-expiry", seconds: 6))
    defer { guest.close() }
    try await eventually(5) { guest.authenticated }
    try await guest.watch("live-expiry", on: host)
    try await eventually(10) { guest.endings == ["grant_expired"] && host.sessions.publishing.isEmpty }
  }

  @Test func disconnectHoldsForTheNextHelperToo() async throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("lh-refused-\(UUID().uuidString).json")
    defer { try? FileManager.default.removeItem(at: file) }
    let host = Host("live-refuse", refusedGrantsFile: file)
    defer { host.stop() }
    try await eventually(10) { host.connected == 1 }
    let guest = try Guest(try guestToken("refuse-\(run)", device: "live-refuse", access: "control", seconds: 300))
    defer { guest.close() }
    try await eventually(10) { guest.authenticated }
    try await guest.watch("live-refuse", on: host)
    #expect(host.sessions.publishing.first?.guest == .control)
    host.sessions.end(sessionId: try #require(host.sessions.publishing.first?.id))
    try await eventually { guest.endings == ["disconnected_on_host"] }
    host.stop()
    let next = Host("live-refuse", refusedGrantsFile: file)
    defer { next.stop() }
    try await eventually(10) { next.connected == 1 }
    guest.open("live-refuse")
    try await eventually(10) { guest.endings == ["disconnected_on_host", "disconnected_on_host"] }
    #expect(next.sessions.publishing.isEmpty)
  }

  @Test func aHelperThatReconnectsEndsItsGuests() async throws {
    let host = Host("live-reconnect")
    defer { host.stop() }
    try await eventually(10) { host.connected == 1 }
    let guest = try Guest(try guestToken("reconnect-\(run)", device: "live-reconnect", seconds: 300))
    defer { guest.close() }
    try await eventually(10) { guest.authenticated }
    try await guest.watch("live-reconnect", on: host)
    host.reconnect()
    try await eventually(10) { host.connected == 2 && host.sessions.publishing.isEmpty && guest.ended == ["connection_lost"] }
    // The same grant gets in again: nobody refused it.
    try await guest.watch("live-reconnect", on: host)
  }

  @Test func aGrantOpensItsOwnDeviceOnlyAndOnlyIfThatHostsGuests() async throws {
    let other = Host("live-other"), old = Host("live-old", guests: false)
    defer { other.stop(); old.stop() }
    try await eventually(10) { other.connected == 1 && old.connected == 1 }
    let guest = try Guest(try guestToken("old-\(run)", device: "live-old", seconds: 300))
    defer { guest.close() }
    try await eventually(10) { guest.authenticated }
    guest.open("live-other")
    try await eventually(10) { guest.endings.count == 1 }
    guest.open("live-old")
    try await eventually(10) { guest.endings.count == 2 }
    #expect(guest.endings.last == "target_cannot_host_guests")
    #expect(other.sessions.publishing.isEmpty && old.sessions.publishing.isEmpty)
  }
}
