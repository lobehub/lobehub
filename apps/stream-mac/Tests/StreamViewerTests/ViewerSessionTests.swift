import Foundation
import StreamProtocol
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

/// The Swift publisher and the Swift viewer on loopback, signaling wired directly.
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

@Test func receivesKeyframesInBothCodecsWithParamSets() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let units = Box<ViewerSession.ReceivedUnit>()
  viewer.onAccessUnit = { units.add($0) }

  let sps = Data([0x67, 1, 2, 3]), pps = Data([0x68, 4, 5]), idr = Data([0x65] + Array(repeating: 0x5a, count: 30_000))
  publisher.useCodec(.h264)
  #expect(publisher.sendVideo(avcc([idr]), codec: .h264, paramSets: [sps, pps], captureUs: 1_000_000))
  try await waitFor { units.all.contains { $0.codec == .h264 && $0.unit.key } }
  let h264 = units.all.first { $0.codec == .h264 }!
  #expect(h264.unit.paramSets == [sps, pps])
  #expect(h264.unit.nalUnits.last == idr) // reassembled across FU-A fragments

  let vps = Data([0x40, 1, 9]), hsps = Data([0x42, 1, 8]), hpps = Data([0x44, 1, 7]), irap = Data([0x26, 1] + Array(repeating: 0x3c, count: 20_000))
  publisher.useCodec(.h265)
  #expect(publisher.sendVideo(avcc([irap]), codec: .h265, paramSets: [vps, hsps, hpps], captureUs: 1_033_000))
  try await waitFor { units.all.contains { $0.codec == .h265 && $0.unit.key } }
  let h265 = units.all.first { $0.codec == .h265 }!
  #expect(h265.unit.paramSets == [vps, hsps, hpps])
  #expect(h265.unit.nalUnits.last == irap)

  // A diagnostic snapshot counts fragments, independently of the per-100 ms feedback stream.
  let reports = Box<ViewerSession.Reception>()
  viewer.onRtt = { [weak viewer] _ in
    guard let viewer else { return }
    reports.add(viewer.takeReception())
    reports.add(viewer.takeReception())
  }
  try await waitFor(3) { reports.all.count >= 2 }
  #expect(reports.all[0].packets > units.all.count)
  #expect(reports.all[0].dropped == 0)
  #expect(reports.all[1].packets == 0)
}

@Test func asksForAKeyframeOnceTheVideoTrackOpens() async throws {
  let requests = Box<Int>()
  let publisher = try #require(PublisherSession(iceServers: [], bindAddress: "127.0.0.1"))
  publisher.onKeyframeRequest = { requests.add(1) }
  let viewer = try #require(ViewerSession(iceServers: [], bindAddress: "127.0.0.1"))
  defer { viewer.close(); publisher.close() }
  publisher.onLocalDescription = { viewer.setRemoteDescription(sdp: $0, type: $1) }
  publisher.onLocalCandidate = { viewer.addRemoteCandidate($0, mid: $1) }
  viewer.onLocalDescription = { publisher.setRemoteDescription(sdp: $0, type: $1) }
  viewer.onLocalCandidate = { publisher.addRemoteCandidate($0, mid: $1) }
  publisher.start()
  try await waitFor { !requests.all.isEmpty }
}

@Test func controlInputAudioAndStatsFlowBothWays() async throws {
  let (publisher, viewer) = try await connected()
  defer { viewer.close(); publisher.close() }
  let atPublisher = Box<ControlMessage>(), inputs = Box<InputMessage>(), stats = Box<StatsReport>()
  let atViewer = Box<ControlMessage>(), audio = Box<Data>()
  publisher.onControl = { atPublisher.add($0) }
  publisher.onInput = { inputs.add($0) }
  publisher.onStats = { stats.add($0) }
  viewer.onControl = { atViewer.add($0) }
  viewer.onAudio = { data, _ in audio.add(data) }

  viewer.sendControl(.listWindows)
  try await waitFor { atPublisher.all.contains(.listWindows) }
  var encoder = ControlMessage.EncoderReport(bitrate: 6_100_000, link: .lan)
  encoder.networkType = "Ethernet"
  encoder.lastCut = .init(secondsAgo: 1, gapPercent: nil, riseMs: 5.5)
  encoder.video = .init(inputFps: 53, outputFps: 52, outputBps: 120_000, skipped: 1, errors: 0,
                        keyframes: 0, captureToOutputMs: 18.3)
  publisher.sendControl(.encoder(encoder))
  try await waitFor { atViewer.all.contains(.encoder(encoder)) }
  publisher.sendControl(.screenLock(.init(locked: true)))
  try await waitFor { atViewer.all.contains(.screenLock(.init(locked: true))) }

  viewer.sendInput(.mouse(.init(button: .left, phase: .down, x: 0.5, y: 0.25)))
  viewer.sendInput(.mouseMove(.init(x: 0.6, y: 0.3)))
  viewer.sendInput(.key(.init(code: "KeyA", phase: .down)))
  try await waitFor { inputs.all.count >= 3 }
  #expect(inputs.all.map(\.sequence).sorted() == [1, 2, 3])

  let opus = Data([0xfc, 0xff, 0xfe])
  for i in 0..<3 { publisher.sendAudio(opus, captureUs: Int64(1_000_000 + i * 20_000)) }
  try await waitFor { audio.all.count >= 3 }
  #expect(audio.all.first == opus)

  // Receiver reports every 100 ms; ping/pong keeps the round trip current.
  try await waitFor { !stats.all.isEmpty }
  try await waitFor(3) { viewer.rttMs < 50 }
}
