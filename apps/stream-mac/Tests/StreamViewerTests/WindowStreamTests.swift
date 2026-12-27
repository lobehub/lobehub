import Foundation
import StreamPublisher
import Testing
@testable import StreamViewer

private final class Box<T>: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [T] = []
  func add(_ item: T) { lock.withLock { items.append(item) } }
  var all: [T] { lock.withLock { items } }
}

private func avcc(_ nals: [Data]) -> Data {
  var out = Data()
  for nal in nals { withUnsafeBytes(of: UInt32(nal.count).bigEndian) { out.append(contentsOf: $0) }; out.append(nal) }
  return out
}

private func waitFor(_ seconds: Double = 10, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(10))
  }
}

private func connected() async throws -> (PublisherSession, ViewerSession) {
  let publisher = try #require(PublisherSession(iceServers: [], bindAddress: "127.0.0.1"))
  let viewer = try #require(ViewerSession(iceServers: [], bindAddress: "127.0.0.1"))
  publisher.onLocalDescription = { sdp, type in viewer.setRemoteDescription(sdp: sdp, type: type) }
  publisher.onLocalCandidate = { candidate, mid in viewer.addRemoteCandidate(candidate, mid: mid) }
  viewer.onLocalDescription = { sdp, type in publisher.setRemoteDescription(sdp: sdp, type: type) }
  viewer.onLocalCandidate = { candidate, mid in publisher.addRemoteCandidate(candidate, mid: mid) }
  publisher.start()
  try await waitFor { publisher.videoOpen && viewer.controlOpen && publisher.controlOpen }
  return (publisher, viewer)
}

private let window1: UInt32 = 0x4c4f_4300, window2: UInt32 = 0x4c4f_4301

@Test func windowStreamsArriveApartFromTheMainOneAndFromEachOther() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let main = Box<ViewerSession.ReceivedUnit>(), streams = Box<(UInt32, ViewerSession.ReceivedUnit)>()
  viewer.onAccessUnit = { main.add($0) }
  viewer.onStreamUnit = { streams.add(($0, $1)) }

  #expect(publisher.addStream(ssrc: window1, codec: .h264))
  #expect(publisher.addStream(ssrc: window2, codec: .h265))
  #expect(!publisher.addStream(ssrc: window1, codec: .h264)) // taken
  #expect(!publisher.addStream(ssrc: 0x4c4f_4201, codec: .h264)) // not a window SSRC
  let idr = Data([0x65] + Array(repeating: 0x11, count: 9_000))
  let irap = Data([0x26, 1] + Array(repeating: 0x22, count: 7_000))
  let mainIdr = Data([0x65] + Array(repeating: 0x33, count: 3_000))
  #expect(publisher.sendStream(ssrc: window1, avcc([idr]), paramSets: [Data([0x67, 1]), Data([0x68, 2])], captureUs: 1_000))
  #expect(publisher.sendStream(ssrc: window2, avcc([irap]), paramSets: [Data([0x40, 1]), Data([0x42, 1]), Data([0x44, 1])], captureUs: 1_000))
  publisher.useCodec(.h264)
  #expect(publisher.sendVideo(avcc([mainIdr]), codec: .h264, paramSets: [Data([0x67, 9]), Data([0x68, 9])], captureUs: 1_000))
  try await waitFor { streams.all.count >= 2 && !main.all.isEmpty }

  let first = try #require(streams.all.first { $0.0 == window1 }), second = try #require(streams.all.first { $0.0 == window2 })
  #expect(first.1.codec == .h264 && first.1.unit.key && first.1.unit.nalUnits.last == idr)
  #expect(second.1.codec == .h265 && second.1.unit.key && second.1.unit.nalUnits.last == irap)
  #expect(main.all.allSatisfy { $0.unit.nalUnits.last == mainIdr })

  // A removed stream sends nothing more.
  publisher.removeStream(ssrc: window1)
  #expect(!publisher.sendStream(ssrc: window1, avcc([idr]), captureUs: 2_000))
}

@Test func anAppsSoundArrivesApartFromTheMainSound() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let main = Box<Data>(), apps = Box<(UInt32, Data)>()
  viewer.onAudio = { data, _ in main.add(data) }
  viewer.onAppAudio = { ssrc, data, _ in apps.add((ssrc, data)) }
  #expect(publisher.addAudioStream(ssrc: 0x4c4f_4400))
  #expect(!publisher.addAudioStream(ssrc: 0x4c4f_4400)) // taken
  #expect(!publisher.addAudioStream(ssrc: 0x4c4f_4203)) // not an app's
  for i in 0..<5 {
    #expect(publisher.sendAudioStream(ssrc: 0x4c4f_4400, Data([0xA0, UInt8(i)]), captureUs: Int64(i) * 20_000))
    #expect(publisher.sendAudio(Data([0xB0, UInt8(i)]), captureUs: Int64(i) * 20_000))
  }
  try await waitFor { apps.all.count >= 5 && main.all.count >= 5 }
  #expect(apps.all.allSatisfy { $0.0 == 0x4c4f_4400 && $0.1.first == 0xA0 })
  #expect(main.all.allSatisfy { $0.first == 0xB0 })
}

@Test func aKeyframeRequestForAWindowReachesThatWindowOnly() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let streamRequests = Box<UInt32>(), mainRequests = Box<Int>()
  try await Task.sleep(for: .milliseconds(300)) // the request the viewer sends on open
  publisher.onKeyframeRequest = { mainRequests.add(1) }
  publisher.onStreamKeyframeRequest = { streamRequests.add($0) }
  #expect(publisher.addStream(ssrc: window2, codec: .h264))
  viewer.requestKeyframe(ssrc: window2)
  try await waitFor { !streamRequests.all.isEmpty }
  #expect(streamRequests.all == [window2])
  #expect(mainRequests.all.isEmpty)
}

@Test func aNackForAWindowIsAnsweredFromThatWindowsPackets() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let packets = Box<(UInt32, UInt16)>()
  viewer.onVideoPacket = { packets.add(($0.ssrc, $0.sequence)) }
  #expect(publisher.addStream(ssrc: window1, codec: .h264))
  #expect(publisher.sendStream(ssrc: window1, avcc([Data([0x65] + Array(repeating: 0x44, count: 4_000))]), captureUs: 1_000))
  try await waitFor { packets.all.filter { $0.0 == window1 }.count >= 3 }
  let asked = packets.all.first { $0.0 == window1 }!.1

  publisher.useCodec(.h264)
  #expect(publisher.sendVideo(avcc([Data([0x65] + Array(repeating: 0x55, count: 4_000))]), codec: .h264, captureUs: 1_000))
  try await waitFor { packets.all.contains { $0.0 == 0x4c4f_4201 } }

  viewer.sendNack(ssrc: window1, sequences: [asked])
  try await waitFor { publisher.resentPackets(ssrc: window1) == 1 }
  #expect(publisher.resentPackets(ssrc: 0x4c4f_4201) == 0)
}
