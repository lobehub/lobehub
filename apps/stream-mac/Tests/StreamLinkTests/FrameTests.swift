import Foundation
import Testing
@testable import StreamLink

@Test func everyFrameKindRoundTrips() throws {
  let frames: [ViewerLinkFrame] = [
    ViewerLinkMessage(type: "open", deviceId: "air", relayOnly: true).frame(),
    .video(.init(codec: .h265, key: true, timestamp: 0xfedc_ba98, nalUnits: [Data([0x40, 1]), Data(repeating: 7, count: 70_000)])),
    .audio(timestamp: 48_000, packet: Data([0xfc, 1, 2])),
    .clipboard(binary: true, data: Data([1, 2, 3])),
    .files(binary: false, data: Data("{\"t\":\"x\"}".utf8)),
    .rdpUdp(Data(repeating: 0xa5, count: 1232)),
  ]
  var buffer = frames.reduce(Data()) { $0 + $1.encoded() }
  var out: [ViewerLinkFrame] = []
  while let frame = try ViewerLinkFrame.take(from: &buffer) { out.append(frame) }
  #expect(out == frames)
  #expect(buffer.isEmpty)
}

@Test func carriesWhatThePublisherIdentityShowedAndARetrustingOpen() throws {
  let identity = ViewerLinkMessage(type: "identity", state: "verified", sessionId: "s1", pairingCode: "503091")
  let json = try #require(String(data: try JSONEncoder().encode(identity), encoding: .utf8))
  #expect(json.contains(#""pairingCode":"503091""#))
  #expect(try JSONDecoder().decode(ViewerLinkMessage.self, from: Data(json.utf8)) == identity)
  let open = try JSONDecoder().decode(ViewerLinkMessage.self, from: Data(#"{"type":"open","deviceId":"air","retrust":true}"#.utf8))
  #expect(open.retrust == true)
}

@Test func waitsForTheRestOfAFrame() throws {
  let whole = ViewerLinkFrame.audio(timestamp: 1, packet: Data([9, 9])).encoded()
  var buffer = whole.prefix(6)
  #expect(try ViewerLinkFrame.take(from: &buffer) == nil)
  buffer.append(whole.dropFirst(6))
  #expect(try ViewerLinkFrame.take(from: &buffer) == .audio(timestamp: 1, packet: Data([9, 9])))
}

@Test func refusesAnOversizedOrMalformedFrame() {
  var huge = Data([0xff, 0xff, 0xff, 0xff, 1])
  #expect(throws: ViewerLinkError.self) { try ViewerLinkFrame.take(from: &huge) }
  var unknown = Data([0, 0, 0, 1, 9])
  #expect(throws: ViewerLinkError.self) { try ViewerLinkFrame.take(from: &unknown) }
  var badVideo = Data([0, 0, 0, 4, 2, 7, 0, 0])
  #expect(throws: ViewerLinkError.self) { try ViewerLinkFrame.take(from: &badVideo) }
}

@Test func anRdpUdpDatagramIsOneWholeDatagramNoLargerThanTheTrackTakes() throws {
  // RDP-UDP's datagrams are at most 1232 bytes; anything empty or past what the RTP track carries
  // is no datagram a viewer or helper of ours sends.
  for size in [0, ViewerLinkFrame.maxDatagram + 1] {
    var buffer = Data()
    buffer.append(u32: UInt32(size + 1)); buffer.append(8); buffer.append(Data(repeating: 1, count: size))
    #expect(throws: ViewerLinkError.self) { try ViewerLinkFrame.take(from: &buffer) }
  }
  var largest = ViewerLinkFrame.rdpUdp(Data(repeating: 2, count: ViewerLinkFrame.maxDatagram)).encoded()
  #expect(try ViewerLinkFrame.take(from: &largest) == .rdpUdp(Data(repeating: 2, count: ViewerLinkFrame.maxDatagram)))
}

@Test func controlMessagesKeepTheirJson() throws {
  let wire = Data(#"{"type":"select","source":{"kind":"display"}}"#.utf8)
  let message = ViewerLinkMessage(type: "control", message: JSONObject(wire))
  let decoded = try JSONDecoder().decode(ViewerLinkMessage.self, from: try JSONEncoder().encode(message))
  let object = try JSONSerialization.jsonObject(with: decoded.message!.data) as! [String: Any]
  #expect(object["type"] as? String == "select")
  #expect((object["source"] as? [String: Any])?["kind"] as? String == "display")
}

@Test func socketsCarryFramesBothWays() async throws {
  let path = NSTemporaryDirectory() + "lh-link-\(UUID().uuidString.prefix(6)).sock"
  let queue = DispatchQueue(label: "test.link")
  let lock = NSLock()
  var atServer: [ViewerLinkFrame] = [], atClient: [ViewerLinkFrame] = []
  var serverSide: FrameSocket?
  let server = try FrameServer(path: path, queue: queue, admit: { _ in true }) { link in
    serverSide = link
    link.onFrame = { frame in lock.withLock { atServer.append(frame) }; link.send(frame) }
    link.start()
  }
  defer { server.close() }
  let client = try #require(FrameSocket.connect(path: path, queue: queue))
  client.onFrame = { frame in lock.withLock { atClient.append(frame) } }
  client.start()
  let big = ViewerLinkFrame.video(.init(codec: .h264, key: true, timestamp: 1, nalUnits: [Data(repeating: 1, count: 2_000_000)]))
  client.send(big)
  client.send(.clipboard(binary: false, data: Data("hi".utf8)))
  let deadline = Date().addingTimeInterval(5)
  while lock.withLock({ atClient.count }) < 2, Date() < deadline { try await Task.sleep(for: .milliseconds(10)) }
  #expect(lock.withLock { atServer } == [big, .clipboard(binary: false, data: Data("hi".utf8))])
  #expect(lock.withLock { atClient } == lock.withLock { atServer })
  client.close()
  _ = serverSide
}

@Test func aWindowsAccessUnitKeepsItsWindowId() throws {
  let video = ViewerLinkVideo(codec: .h265, key: true, timestamp: 90_000, nalUnits: [Data([0x40, 1]), Data([0x26, 2, 3])])
  var buffer = ViewerLinkFrame.windowVideo(windowId: 4_000_000_001, video: video).encoded()
  #expect(try ViewerLinkFrame.take(from: &buffer) == .windowVideo(windowId: 4_000_000_001, video: video))
  #expect(buffer.isEmpty)
}
