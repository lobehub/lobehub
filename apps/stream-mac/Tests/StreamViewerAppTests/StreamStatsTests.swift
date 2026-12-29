import Testing
@testable import StreamViewerApp

@Test func theStatsReadAsTheElectronViewersDo() {
  var stats = StreamStats()
  stats.codec = "HEVC"
  stats.width = 2940
  stats.height = 1912
  stats.fps = 60
  stats.receivedBps = 8_400_000
  stats.encoderBps = 10_000_000
  stats.link = "direct"
  stats.rttMs = 12.34
  stats.received = 1830
  stats.audioPlayed = 50
  stats.audioDropped = 2
  #expect(stats.lines == [
    "HEVC · 2940×1912 · 60 fps · 8.4 / 10.0 Mbps · P2P",
    "net 12.3ms · received 1830",
    "sound · played 50/s · dropped 2",
  ])
}

@Test func whatIsNotKnownYetIsLeftOut() {
  var stats = StreamStats()
  stats.fps = 0
  #expect(stats.lines == ["-- · 0 fps"])
  stats.link = "relay"
  stats.receivedBps = 1_000_000
  #expect(stats.lines == ["-- · 0 fps · 1.0 Mbps · relay"])
}
