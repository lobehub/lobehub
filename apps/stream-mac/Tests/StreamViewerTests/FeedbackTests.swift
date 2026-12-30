import Foundation
import Testing
@testable import StreamViewer

private func nacked(_ packet: Data) -> [UInt16] {
  let b = [UInt8](packet)
  var out: [UInt16] = []
  for offset in stride(from: 12, to: b.count, by: 4) {
    let pid = UInt16(b[offset]) << 8 | UInt16(b[offset + 1]), blp = UInt16(b[offset + 2]) << 8 | UInt16(b[offset + 3])
    out.append(pid)
    for bit in 0..<16 where blp & (1 << bit) != 0 { out.append(pid &+ UInt16(bit) &+ 1) }
  }
  return out
}

@Test func nackPacksNearbySequencesIntoOneFci() {
  let p = Rtcp.genericNack(sender: 1, media: 42, sequences: [100, 101, 117, 118])
  #expect(p[0] == 0x81 && p[1] == 205)
  #expect(Int(p[2]) << 8 | Int(p[3]) == p.count / 4 - 1)
  #expect(p[8...11] == Data([0, 0, 0, 42]))
  #expect(p.count == 12 + 8)
  #expect(nacked(p) == [100, 101, 117, 118])
}

@Test func nackRunsAcrossTheWrap() {
  #expect(nacked(Rtcp.genericNack(sender: 1, media: 42, sequences: [65_535, 0, 1])) == [65_535, 0, 1])
}

@Test func pliNamesSenderAndSource() {
  #expect([UInt8](Rtcp.pli(sender: 0x10, media: 0x4c4f_4201)) == [0x81, 206, 0, 2, 0, 0, 0, 0x10, 0x4c, 0x4f, 0x42, 0x01])
}

@Test func nackTrackerAsksRetriesThenGivesUp() {
  let t = NackTracker()
  t.onPacket(10); t.onPacket(13)
  #expect(t.takeDetected() == 2)
  #expect(t.due(nowMs: 0, rttMs: 50) == [11, 12])
  #expect(t.due(nowMs: 20, rttMs: 50) == [])
  #expect(t.due(nowMs: 60, rttMs: 50) == [11, 12])
  #expect(t.due(nowMs: 120, rttMs: 50) == [])
  #expect(t.pending == 0)
}

@Test func nackTrackerStopsOnceAPacketArrives() {
  let t = NackTracker()
  t.onPacket(1); t.onPacket(4)
  _ = t.due(nowMs: 0, rttMs: 50)
  t.onPacket(2)
  #expect(t.due(nowMs: 60, rttMs: 50) == [3])
}

@Test func nackTrackerAcrossTheWrap() {
  let t = NackTracker()
  t.onPacket(65_534); t.onPacket(1)
  #expect(t.due(nowMs: 0, rttMs: 50) == [65_535, 0])
}

@Test func nackTrackerResetsOnAHugeGap() {
  let t = NackTracker(maxGap: 100)
  t.onPacket(0); t.onPacket(5000)
  #expect(t.due(nowMs: 0, rttMs: 50) == [])
}

@Test func statsReportTheIntervalThenStartOver() {
  let s = ReceiveStats()
  s.onPacket(bytes: 1000); s.onPacket(bytes: 500); s.addLost(1)
  let r = s.report(nowMs: 100)
  #expect(r.intervalMs == 100 && r.lost == 1 && r.receivedBytes == 1500 && r.receivedPackets == 2 && r.t == "rx")
  let r2 = s.report(nowMs: 200)
  #expect(r2.lost == 0 && r2.receivedBytes == 0 && r2.receivedPackets == 0)
}

@Test func statsDelayGradientGrowsWhenFramesArriveLater() {
  let s = ReceiveStats()
  for i in 0..<6 { s.onFrame(rtpTimestamp: UInt32((5_000_000 + i * 16) * 90 % (1 << 32)), arrivalMs: Double(100 + i * 16)) }
  #expect(s.report(nowMs: 200).delayGradientMs == 0)
  for i in 0..<6 { s.onFrame(rtpTimestamp: UInt32((5_000_100 + i * 16) * 90 % (1 << 32)), arrivalMs: Double(200 + i * 16 + 10)) }
  #expect(abs(s.report(nowMs: 300).delayGradientMs - 10) < 1e-5)
}

@Test func statsCopeWithTheTimestampWrap() {
  let s = ReceiveStats()
  s.onFrame(rtpTimestamp: UInt32((1 << 32) - 900), arrivalMs: 0)
  _ = s.report(nowMs: 100)
  s.onFrame(rtpTimestamp: 900, arrivalMs: 20)
  #expect(abs(s.report(nowMs: 200).delayGradientMs) < 1e-5)
}
