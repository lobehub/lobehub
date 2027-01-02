import CoreGraphics
import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

@Test func keyCodesMatchTheElectronTable() throws {
  let source = try String(contentsOf: root.appendingPathComponent(
    "apps/desktop/src/main/modules/streaming/input/keycodes.ts"), encoding: .utf8)
  var table: [String: UInt16] = [:]
  for match in source.matches(of: /\n\s+(\w+): 0x([0-9a-f]+),/) { table[String(match.1)] = UInt16(match.2, radix: 16) }
  #expect(table.count > 100)
  #expect(KeyCodes.mac == table)
}

@Test func aimdClimbsWhileCleanAndBacksOffOnLoss() {
  var aimd = AimdController(.init(initial: 10_000_000, max: 20_000_000, min: 1_000_000))
  let clean = CongestionSignal(delayGradientMs: 0, intervalMs: 100, lost: 0, receivedPackets: 100)
  var now = 0.0
  for _ in 0..<10 { now += 100; _ = aimd.update(clean, nowMs: now) }
  #expect(aimd.current == 10511401) // +5 %/s for a second, compounded per report as aimd.ts does
  let lossy = CongestionSignal(delayGradientMs: 0, intervalMs: 100, lost: 10, receivedPackets: 90)
  let before = aimd.current
  now += 100
  #expect(aimd.update(lossy, nowMs: now) == Int((Double(before) * 0.85).rounded()))
  // Reports in flight after a cut describe the same congestion: no second cut within 300 ms.
  now += 100
  #expect(aimd.update(lossy, nowMs: now) == Int((Double(before) * 0.85).rounded()))
}

@Test func aimdCutsOnARisingDelayOnlyTheSecondTime() {
  var aimd = AimdController(.init(initial: 10_000_000, max: 20_000_000, min: 1_000_000))
  let rising = CongestionSignal(delayGradientMs: 8, intervalMs: 100, lost: 0, receivedPackets: 100)
  #expect(aimd.update(rising, nowMs: 100) == 10_000_000) // one rising report holds
  #expect(aimd.update(rising, nowMs: 200) == 8_500_000)
}

@Test func aimdNewLimitsMoveARateThatSatAtTheCeiling() {
  var aimd = AimdController(.init(initial: 5_000_000, max: 5_000_000, min: 1_000_000))
  aimd.setLimits(.init(initial: 12_000_000, max: 25_000_000, min: 1_000_000))
  #expect(aimd.current == 12_000_000)
}

@Test func bitrateProfilesAndCeilings() {
  #expect(Bitrate.profile(.display, link: .lan) == .init(initial: 40_000_000, max: 100_000_000, min: 2_000_000,
                                                         increasePerSecond: 0.15, queueLimitMs: 100))
  // A viewer's ceiling keeps the path's rate control.
  #expect(Bitrate.limit(Bitrate.profile(.display, link: .lan), to: 10_000_000).queueLimitMs == 100)
  #expect(Bitrate.profile(.display, link: .relay).max == 25_000_000)
  #expect(Bitrate.limit(Bitrate.profile(.display, link: nil), to: 5_000_000) == .init(initial: 5_000_000, max: 5_000_000, min: 1_000_000))
  #expect(Bitrate.relayedCeiling(link: .relay, maxBitrate: nil, relayMbps: 4) == 4_000_000)
  #expect(Bitrate.relayedCeiling(link: .relay, maxBitrate: 3_000_000, relayMbps: 4) == 3_000_000)
  #expect(Bitrate.relayedCeiling(link: .lan, maxBitrate: 9, relayMbps: 4) == 9)
  #expect(Bitrate.pacing(link: .lan) == 250_000_000)
  #expect(Bitrate.pacing(link: .direct, maxBitrate: 100_000_000) == 240_000_000)
}

@Test func qualityChanges() {
  #expect(QualityChange.between(.init(), .init(maxBitrate: 5_000_000), kind: .display) == .retune)
  #expect(QualityChange.between(.init(), .init(maxShortSide: 720), kind: .window) == .reopen)
  #expect(QualityChange.between(.init(), .init(scale: 1), kind: .simulator) == .none)
  #expect(QualityChange.between(.init(), .init(maxBitrate: 5_000_000), kind: .android) == .reopen)
}

@Test func displaySizeFitsTheViewerAnd4KWithEvenSides() {
  #expect(CaptureSize.fitDisplay(pixelWidth: 3456, pixelHeight: 2234) == .init(width: 3340, height: 2160))
  #expect(CaptureSize.fitDisplay(pixelWidth: 3456, pixelHeight: 2234, viewport: .init(width: 1512, height: 982))
    == .init(width: 1512, height: 976))
  #expect(CaptureSize.fitDisplay(pixelWidth: 2560, pixelHeight: 1600, maxShortSide: 720) == .init(width: 1152, height: 720))
  #expect(CaptureSize.fitDisplay(pixelWidth: 1280, pixelHeight: 800) == .init(width: 1280, height: 800))
  #expect(CaptureSize.viewport(link: .lan, viewport: .init(width: 1, height: 1), scale: nil) == nil)
  #expect(CaptureSize.viewport(link: .direct, viewport: .init(width: 1, height: 1), scale: nil) == .init(width: 1, height: 1))
  #expect(CaptureSize.viewport(link: .direct, viewport: .init(width: 1, height: 1), scale: 2) == nil)
}

@Test func windowSizeUsesTheBackingScale() {
  let frame = CGRect(x: 0, y: 0, width: 800, height: 600)
  #expect(CaptureSize.fitWindow(frame: frame, displayPixelWidth: 3024, displayWidth: 1512, scale: nil, viewport: nil, maxShortSide: nil)
    == .init(width: 1600, height: 1200))
  #expect(CaptureSize.fitWindow(frame: frame, displayPixelWidth: 3024, displayWidth: 1512, scale: 1, viewport: nil, maxShortSide: nil)
    == .init(width: 800, height: 600))
  #expect(CaptureSize.windowResized(frame, frame.insetBy(dx: 0.5, dy: 0)) == false)
  #expect(CaptureSize.windowResized(frame, frame.insetBy(dx: 2, dy: 0)))
}

@Test func linkClassification() {
  let lan = "a=candidate:2 1 UDP 2114977535 10.0.0.85 60818 typ host"
  let lanPeer = "a=candidate:1 1 UDP 2114977535 192.168.1.4 50000 typ host"
  let public4 = "a=candidate:3 1 UDP 1 203.0.113.9 50000 typ srflx raddr 0.0.0.0 rport 0"
  let relay = "a=candidate:4 1 UDP 1 203.0.113.9 50000 typ relay raddr 0.0.0.0 rport 0"
  let tailscale = "a=candidate:5 1 UDP 1 100.101.2.3 41641 typ host"
  let ula = "a=candidate:6 1 UDP 1 fd07:b51a:cc66:0:a617:db5e:ab7:e9f1 1 typ host"
  #expect(LinkClass.classify(local: lan, remote: lanPeer) == .lan)
  #expect(LinkClass.classify(local: ula, remote: ula) == .lan)
  #expect(LinkClass.classify(local: lan, remote: public4) == .direct)
  #expect(LinkClass.classify(local: lan, remote: tailscale) == .direct)
  #expect(LinkClass.classify(local: relay, remote: lan) == .relay)
  let pair = LinkClass.selectedPair(local: ula, remote: relay)
  #expect(pair?.local == "fd07:b51a:cc66:0:a617:db5e:ab7:e9f1")
  #expect(pair?.remote == "203.0.113.9")
  #expect(LinkClass.classify(local: "nonsense", remote: lan) == nil)
}

@Test func encoderReportKeepsTheCauseOfTheActualCutAcrossCleanAndHeldReports() throws {
  var aimd = AimdController(Bitrate.profile(.display, link: .direct))
  let rising = CongestionSignal(delayGradientMs: 8, intervalMs: 100, lost: 0, receivedPackets: 5)
  _ = aimd.update(rising, nowMs: 100)
  #expect(aimd.report(link: .lan, nowMs: 100).lastCut == nil)
  _ = aimd.update(rising, nowMs: 200)
  let gap = CongestionSignal(delayGradientMs: 0, intervalMs: 100, lost: 1, receivedPackets: 9)
  _ = aimd.update(gap, nowMs: 300)
  _ = aimd.update(.init(delayGradientMs: -1, intervalMs: 100, lost: 0, receivedPackets: 100), nowMs: 400)
  let report = aimd.report(link: .lan, nowMs: 1300)
  #expect(report.lastCut == .init(secondsAgo: 1, gapPercent: nil, riseMs: 8))
  _ = aimd.update(gap, nowMs: 1400)
  #expect(aimd.report(link: .lan, nowMs: 1500).lastCut == .init(secondsAgo: 0, gapPercent: 10, riseMs: nil))
  let encoded = StreamProtocol.encode(ControlMessage.encoder(report))
  #expect(StreamProtocol.parseControl(encoded) == .encoder(report))
}

@Test func captureRatesUseElapsedTimeAndIdleDoesNotRepeatThePreviousFrame() throws {
  let stats = CaptureStats()
  #expect(stats.take(now: 10, inputs: 45, skipped: 2, errors: 3) == nil)
  stats.record(bytes: 1000, key: true, captureToOutputUs: 12000)
  #expect(stats.takeFeedbackBytes() == 1000)
  stats.record(bytes: 500, key: false, captureToOutputUs: 16000)
  let active = try #require(stats.take(now: 10.5, inputs: 49, skipped: 3, errors: 4))
  #expect(active.inputFps == 8 && active.outputFps == 4 && active.outputBps == 24000)
  #expect(active.skipped == 1 && active.errors == 1 && active.keyframes == 1)
  #expect(active.captureToOutputMs == 14)
  #expect(stats.takeFeedbackBytes() == 500)
  #expect(stats.takeFeedbackBytes() == 0)
  let idle = try #require(stats.take(now: 12, inputs: 49, skipped: 3, errors: 4))
  #expect(idle.outputFps == 0 && idle.outputBps == 0 && idle.captureToOutputMs == nil)
  #expect(idle.skipped == 0 && idle.errors == 0 && idle.keyframes == 0)
}

@Test func dualHomedMacPrefersWiredCandidatesWithoutLosingFallbacks() throws {
  let interfaces = StreamInterfaces(names: ["10.0.0.1": "Wi-Fi", "10.0.0.2": "Ethernet"])
  let wifi = "a=candidate:1 1 UDP 2114977791 10.0.0.1 55660 typ host"
  let ethernet = "a=candidate:2 1 UDP 2114977535 10.0.0.2 55660 typ host"
  let relay = "a=candidate:3 1 UDP 100 192.0.2.1 3478 typ relay raddr 10.0.0.2 rport 55660"
  let wired = interfaces.preferEthernet(candidate: ethernet)
  let value = try #require(UInt32(wired.split(separator: " ")[3]))
  #expect(value > 2114977791)
  #expect(interfaces.preferEthernet(candidate: String(ethernet.dropFirst(2))) == String(wired.dropFirst(2)))
  let sdp = "v=0\r\n\(wifi)\r\n\(ethernet)\r\n\(relay)\r\n"
  #expect(interfaces.preferEthernet(sdp: sdp) == "v=0\r\n\(wifi)\r\n\(wired)\r\n\(relay)\r\n")
  #expect(StreamInterfaces(names: ["10.0.0.2": "Ethernet"]).preferEthernet(sdp: sdp) == sdp)
}

private func feedback(_ rise: Double, bytes: Int = 20_000, lost: Int = 0) -> StatsReport {
  .init(delayGradientMs: rise, intervalMs: 100, lost: lost, receivedBytes: bytes, receivedPackets: bytes == 0 ? 0 : 20)
}

@Test func lanDesktopDoesNotCollapseOnBoundedJitterAtLowLoad() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  // About 1.6 Mbps. Capture-to-arrival delay rises twice but returns to baseline each second.
  for tick in 1...300 {
    let rise = [0.0, 7, 7, -14, 0, 0, 0, 0, 0, 0][tick % 10]
    _ = aimd.update(feedback(rise), lanDesktopBytes: 20_000, nowMs: Double(tick * 100))
  }
  #expect(aimd.current >= 40_000_000)
}

@Test func lanDesktopRepairsADegradedStillPictureOnceWithinTheViewerLimit() {
  let limits = Bitrate.limit(Bitrate.profile(.display, link: .lan), to: 10_000_000)
  var aimd = AimdController(limits)
  for tick in 1...40 {
    _ = aimd.update(feedback(0, lost: 3), lanDesktopBytes: 20_000, nowMs: Double(tick * 100))
  }
  #expect(aimd.current == 2_000_000)
  var refreshes = 0
  for tick in 41...140 {
    let action = aimd.update(feedback(0, bytes: 0), lanDesktopBytes: 0, nowMs: Double(tick * 100))
    if action.refresh {
      #expect(action.bitrate == limits.initial)
      refreshes += 1
    }
  }
  #expect(refreshes == 1)
  #expect(aimd.current == limits.max)
}

@Test func lanRecoveryWaitsForJitterToUnwindAndDoesNotRepeatAfterAnotherCut() throws {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  for tick in 1...120 {
    let loss = tick <= 40 || (62...100).contains(tick)
    let rise = tick == 60 ? 7.0 : tick == 61 ? -7.0 : 0
    let action = aimd.update(feedback(rise, lost: loss ? 3 : 0), lanDesktopBytes: 20_000, nowMs: Double(tick * 100))
    #expect(action.refresh == (tick == 61))
    if tick == 61 { #expect(action.bitrate == 40_000_000) }
  }
  let report = aimd.report(link: .lan, nowMs: 12_000)
  #expect(report.recoverySecondsAgo == 5)
  #expect(StreamProtocol.parseControl(StreamProtocol.encode(ControlMessage.encoder(report))) == .encoder(report))
}

@Test func aBusyOrStalledPathAndNonDesktopSourcesStillBackOff() {
  for bytes: Int? in [nil, 500_000] {
    var aimd = AimdController(Bitrate.profile(.display, link: .lan))
    var tick = 0
    while aimd.current == 40_000_000 && tick < 50 {
      tick += 1
      _ = aimd.update(feedback(10), lanDesktopBytes: bytes, nowMs: Double(tick * 100))
    }
    #expect(aimd.current == 34_000_000)
  }
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  for tick in 1...100 {
    let action = aimd.update(feedback(7), lanDesktopBytes: 20_000, nowMs: Double(tick * 100))
    #expect(!action.refresh)
  }
  #expect(aimd.current == 2_000_000)
  for tick in 101...150 {
    let action = aimd.update(feedback(0, bytes: 0), lanDesktopBytes: 20_000, nowMs: Double(tick * 100))
    #expect(!action.refresh)
  }
  #expect(aimd.current < 5_000_000)
}


// The delay a keyframe adds on the way out (encode and pacing) drains within a report or two; on a
// LAN that is not congestion. Seen on one Mac over Ethernet: every requested keyframe cut 15 %.
@Test func lanIgnoresTheDelayAKeyframeAddsAndDrainsAtOnce() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  for tick in 1...300 {
    let rise = [0.0, 12.9, 6, -10, -8.9, 0, 0, 0, 0, 0][tick % 10]
    _ = aimd.update(feedback(rise), lanDesktopBytes: 500_000, nowMs: Double(tick * 100))
  }
  #expect(aimd.report(link: .lan, nowMs: 30_000).lastCut == nil)
  #expect(aimd.current == 100_000_000)
}

// Capture-to-arrival gradients one Mac reported to itself over Ethernet, 30 s, a keyframe every 3 s
// and a 1.2 s hitch: no congestion at all. The mean delay wanders over about 70 ms on its own.
private let recordedLanGradients: [Double] = [
  0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -87.8, -81.8, -2.6, -16.3, 11.6,
  11.6, -7.3, 7.6, -2.1, 3.1, -2.2, -3.6, 3.0, -6.4, 7.9, -1.2, -1.6, 0.3, -15.8,
  -8.9, -5.5, -11.0, 4.4, 11.3, -1.8, -9.2, -8.1, 7.4, 1.6, -2.8, 7.7, -3.9, 7.7,
  11.1, 4.9, 1.4, 11.5, -4.5, 6.8, -4.8, -2.2, 4.0, 0.4, -2.9, 0.4, 7.8, -4.6,
  -1.0, -3.3, 3.2, -2.7, -23.1, 7.7, -17.5, -15.4, -1.5, 8.6, -4.8, 1.1, -19.5, 3.2,
  7.6, -6.1, 8.4, 6.2, -4.4, 4.1, 0.8, -2.6, 5.5, -6.5, 7.2, -2.6, -0.3, -23.1,
  5.8, 49.7, 7.4, 9.6, 1231.5, 0.0, -546.1, -714.2, 10.1, 5.0, -6.5, 7.4, 6.9, -6.9,
  6.5, 0.8, -3.0, 7.2, -35.8, 0.6, 3.3, -26.1, -5.0, -8.2, 8.5, 4.5, -12.4, 2.1,
  6.7, 1.1, -0.7, -2.7, 0.1, -8.7, 7.4, 7.5, -3.9, 2.0, -3.7, 2.2, 11.4, 1.2,
  4.7, 4.9, 0.9, 6.8, -1.5, 0.0, -39.7, 11.9, 2.8, 12.0, 10.7, -2.1, 7.4, 3.2,
  3.2, 11.9, 4.8, 0.1, -19.4, 2.7, 0.0, 11.6, -5.1, -14.8, -15.3, -2.4, 10.5, -2.8,
  9.3, 1.4, 3.8, 11.5, -5.2, 7.1, -12.6, 6.8, 4.3, -12.1, -23.0, -8.6, -0.8, 4.9,
  3.8, 11.0, 0.8, 6.0, -33.0, 6.8, 9.1, 5.5, 0.9, 11.8, 11.5, 1.0, 4.8, 12.4,
  -3.4, 3.8, -22.6, -5.6, -1.7, -9.9, -4.1, 2.5, 2.6, 8.8, -5.0, -2.6, -16.1, -7.7,
  -7.3, 7.1, -2.3, 0.4, -1.6, -5.4, 1.0, 1.5, 0.4, -3.0, 3.9, 7.8, -8.3, 7.7,
  -2.5, 2.2, -7.6, 3.8, 7.8, -9.3, 7.2, -1.0, -6.0, -4.9, 7.3, 1.1, -1.7, 6.3,
  -5.4, -4.5, 1.4, -1.5, -0.7, -1.2, 7.3, 3.8, -6.0, 7.4, 4.6, -5.8, 6.5, 8.5,
  -1.4, -0.9, 6.8, -6.6, 4.8, -3.9, 2.3, 7.5, -4.4, 6.6, 6.8, -5.9, 5.2, -15.3,
  11.0, -10.2, -14.1, 0.7, 7.5, -6.7, -9.4, -5.1, -2.5, 9.7, 6.5, -5.5, -11.2, 16.4,
  7.1, -1.9, 6.0, 9.6, 3.8, 1.9, 8.7, -0.3, 12.3, -5.9, 10.7, -2.1, 3.0, -6.1,
  -2.2, -13.2, -17.0,
]

@Test func lanRidesOutTheDelayARealUncongestedLinkReports() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  for (index, rise) in recordedLanGradients.enumerated() {
    _ = aimd.update(feedback(rise), lanDesktopBytes: 500_000, nowMs: Double((index + 1) * 100))
  }
  #expect(aimd.report(link: .lan, nowMs: Double(recordedLanGradients.count * 100)).lastCut == nil)
}

@Test func lanStillBacksOffOnAQueueThatKeepsGrowing() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  var tick = 0
  while aimd.report(link: .lan, nowMs: Double(tick * 100)).lastCut == nil && tick < 50 {
    tick += 1
    _ = aimd.update(feedback(10), lanDesktopBytes: 500_000, nowMs: Double(tick * 100))
  }
  // Half a second of it is still a burst; two seconds is a queue.
  #expect((6...20).contains(tick))
  #expect(aimd.current == 34_000_000)
}

@Test func lanClimbsBackWithinSecondsAfterLoss() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  var now = 0.0
  while aimd.current > 10_000_000 {
    now += 100
    _ = aimd.update(feedback(0, lost: 3), lanDesktopBytes: 500_000, nowMs: now)
  }
  for _ in 0..<100 {
    now += 100
    _ = aimd.update(feedback(0), lanDesktopBytes: 500_000, nowMs: now)
  }
  #expect(aimd.current >= 40_000_000)
}

@Test func internetPathsKeepTheirRateControl() {
  var aimd = AimdController(Bitrate.profile(.display, link: .direct))
  _ = aimd.update(feedback(8), lanDesktopBytes: nil, nowMs: 100)
  _ = aimd.update(feedback(8), lanDesktopBytes: nil, nowMs: 200)
  #expect(aimd.current == 10_200_000)
}
