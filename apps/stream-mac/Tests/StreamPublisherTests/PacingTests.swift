import StreamProtocol
import Testing
@testable import StreamPublisher

private let clean = CongestionSignal(delayGradientMs: 0, intervalMs: 100, lost: 0, receivedPackets: 100)
private let lossy = CongestionSignal(delayGradientMs: 0, intervalMs: 100, lost: 40, receivedPackets: 60)

/// Behind 30 Mbit/s with a 30-packet queue, an IDR paced at 250 Mbps overflowed the queue however
/// low the target went: the stream sat at the floor with no picture until the bottleneck went away.
@Test func afterLossAKeyframeIsPacedToTheTargetAndBackToThePathsRateOnceClean() {
  var aimd = AimdController(Bitrate.profile(.display, link: .lan))
  var now = 0.0
  #expect(aimd.lossBitrate(nowMs: now) == nil)
  #expect(Bitrate.pacing(link: .lan, maxBitrate: 100_000_000, lossBitrate: aimd.lossBitrate(nowMs: now)) == 250_000_000)
  for _ in 0..<40 { now += 100; _ = aimd.update(lossy, nowMs: now) }
  let lossBitrate = aimd.lossBitrate(nowMs: now)
  #expect(lossBitrate == aimd.current)
  let pacing = Bitrate.pacing(link: .lan, maxBitrate: 100_000_000, lossBitrate: lossBitrate)
  #expect(pacing == Double(aimd.current) * 2.4)
  #expect(pacing < 30_000_000)
  for _ in 0..<99 { now += 100; _ = aimd.update(clean, nowMs: now) }
  #expect(aimd.lossBitrate(nowMs: now) != nil)
  now += 100; _ = aimd.update(clean, nowMs: now)
  #expect(aimd.lossBitrate(nowMs: now) == nil)
  #expect(Bitrate.pacing(link: .lan, maxBitrate: 100_000_000, lossBitrate: nil) == 250_000_000)
}

@Test func pacingNeverRisesAboveThePathsRate() {
  #expect(Bitrate.pacing(link: .direct, maxBitrate: 20_000_000, lossBitrate: 90_000_000) == 60_000_000)
}

/// Each new pacer starts with an empty queue, so it is replaced only on a real change.
@Test func aNewPacingRateIsAppliedOnlyWhenItMovesByAQuarter() {
  #expect(Bitrate.repace(applied: nil, to: 250_000_000))
  #expect(!Bitrate.repace(applied: 250_000_000, to: 204_000_000))
  #expect(Bitrate.repace(applied: 250_000_000, to: 173_000_000))
  #expect(!Bitrate.repace(applied: 173_000_000, to: 210_000_000))
  #expect(Bitrate.repace(applied: 60_000_000, to: 250_000_000))
}

/// The viewer asks again every 250 ms while it waits; IDRs asked for while one still leaves the
/// pacer only queue behind it and push the picture further back.
@Test func keyframeRequestsWaitForTheKeyframeStillLeaving() {
  let gate = KeyframeGate()
  #expect(gate.admits(nowMs: 0))
  gate.setPacing(4_800_000)
  gate.sent(keyframeBytes: 300_000, nowMs: 1000)
  #expect(!gate.admits(nowMs: 1400))
  #expect(!gate.admits(nowMs: 1540))
  #expect(gate.admits(nowMs: 1560))
  gate.setPacing(250_000_000)
  gate.sent(keyframeBytes: 1_000_000, nowMs: 2000)
  #expect(!gate.admits(nowMs: 2050))
  #expect(gate.admits(nowMs: 2090))
}
