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
  #expect(Bitrate.profile(.display, link: .lan) == .init(initial: 40_000_000, max: 100_000_000, min: 2_000_000))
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
  #expect(LinkClass.classify(local: "nonsense", remote: lan) == nil)
}
