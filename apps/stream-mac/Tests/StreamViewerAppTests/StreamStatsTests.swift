import AppKit
import StreamLink
import StreamProtocol
import Testing
@testable import StreamViewerApp

@Test func statsFromAnOlderPublisherStillShowReceivedAndTargetRates() {
  var stats = StreamStats()
  stats.codec = "HEVC"
  stats.width = 2940
  stats.height = 1912
  stats.fps = 60
  stats.receivedBps = 8_400_000
  stats.encoder = .init(bitrate: 10_000_000, link: .direct)
  stats.link = "direct"
  stats.rttMs = 12.34
  stats.received = 1830
  stats.audioPlayed = 50
  stats.audioDropped = 2
  #expect(stats.lines == [
    "HEVC · 2940×1912 · rx 60 fps · P2P · RTT 12.3 ms",
    "rx 8.4 · target 10.0 Mbps",
    "received 1830 frames total",
    "sound · played 50/s · dropped 2 total",
  ])
}

@Test func whatIsNotKnownYetIsLeftOut() {
  var stats = StreamStats()
  stats.fps = 0
  #expect(stats.lines == ["-- · rx 0 fps"])
  stats.link = "relay"
  stats.receivedBps = 1_000_000
  #expect(stats.lines == ["-- · rx 0 fps · relay", "rx 1.0 Mbps"])
}

@Test func statsDistinguishTheSenderFromTheViewerAndDelayFromPacketGaps() {
  var network = ViewerLinkMessage.Network()
  network.local = "10.0.0.2"
  network.remote = "10.0.0.1"
  network.networkType = "Wi-Fi"
  network.gaps = 0
  var report = ControlMessage.EncoderReport(bitrate: 2_300_000, link: .lan)
  report.networkType = "Ethernet"
  report.lastCut = .init(secondsAgo: 3, gapPercent: nil, riseMs: 8)
  report.video = .init(inputFps: 60, outputFps: 52, outputBps: 124_000, skipped: 7, errors: 1, keyframes: 0,
                       captureToOutputMs: 18.3)
  var stats = StreamStats()
  stats.network = network
  stats.encoder = report
  stats.receivedBps = 120_000
  #expect(stats.lines.contains("ICE 10.0.0.1 (Ethernet) → 10.0.0.2 (Wi-Fi)"))
  #expect(stats.lines.contains("encoded 0.12 · rx 0.12 · target 2.3 Mbps"))
  #expect(stats.lines.contains { $0.contains("cut 3s ago · delay +8.0 ms") })
  #expect(stats.lines.contains { $0.contains("capture 60 → encode 52 fps") })
  stats.encoder?.recoverySecondsAgo = 1
  #expect(stats.lines.contains { $0.contains("encoder refresh requested 1s ago") })
  stats.encoder?.recoverySecondsAgo = 15
  #expect(!stats.lines.contains { $0.contains("encoder refresh") })
  stats.link = "relay"
  stats.isRdp = true
  stats.encoder = nil
  #expect(stats.lines.contains { $0.hasPrefix("ICE relay") })
  #expect(!stats.lines.contains { $0.contains("RTP") || $0.contains("cut") })
}

@Test func playbackCountsAreDeltasAndResetOnAFlush() {
  let old = StreamStats.Playback(total: 300, dropped: 9, corrupt: 2)
  let next = StreamStats.Playback(total: 352, dropped: 10, corrupt: 2)
  #expect(old.since(nil) == nil)
  #expect(next.since(old) == .init(total: 52, dropped: 1, corrupt: 0))
  #expect(old.since(next) == nil)
}

@MainActor @Test func toolbarShowsTheSelectedPathAndClearsItOnDisconnect() async throws {
  let app = NSApplication.shared
  let menu = app.mainMenu, windows = app.windowsMenu
  defer { app.mainMenu = menu; app.windowsMenu = windows }
  let path = "/tmp/lh-stats-\(UUID().uuidString).sock"
  var peer: FrameSocket?
  let server = try FrameServer(path: path, queue: .main, admit: { _ in true }) { peer = $0 }
  defer { peer?.close(); server.close() }
  let link = try #require(ViewerLinkClient(socketPath: path))
  let remote = RemoteWindow(link: link, deviceId: "test", name: "Test", relayOnly: false)
  defer { remote.window.close() }
  var stats = ViewerLinkMessage(type: "stats", link: "lan", rttMs: 6.5)
  var network = ViewerLinkMessage.Network()
  network.local = "10.0.0.2"
  network.remote = "10.0.0.1"
  network.networkType = "Wi-Fi"
  stats.network = network
  var encoder = ControlMessage.EncoderReport(bitrate: 2_300_000, link: .lan)
  encoder.networkType = "Ethernet"
  encoder.lastCut = .init(secondsAgo: 2, gapPercent: 8, riseMs: nil)
  link.onStats?(stats)
  link.onControl?(.encoder(encoder))
  await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
  remote.toolbar.onAction?(.stats)
  remote.view.layoutSubtreeIfNeeded()
  let panel = try #require(remote.statsPanel)
  #expect(!panel.isHidden && remote.view.bounds.contains(panel.frame))
  #expect(remote.statsLabel.stringValue.contains("10.0.0.1 (Ethernet) → 10.0.0.2 (Wi-Fi)"))
  #expect(remote.statsLabel.stringValue.contains("gaps 8.0%"))
  link.onState?("ended", "peer_closed")
  await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
  #expect(!remote.statsLabel.stringValue.contains("10.0.0.1"))
}
