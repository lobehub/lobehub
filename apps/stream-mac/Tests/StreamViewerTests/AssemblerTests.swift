import Foundation
import Testing
@testable import StreamViewer

private let sps = h264Nal(7, 3), pps = h264Nal(8, 2)
private func keyframe(_ seq: Int, _ ts: UInt32) -> [Data] { frame(seq, ts, [stapA(sps, pps)] + fuA(h264Nal(5, 12), 5)) }
private func delta(_ seq: Int, _ ts: UInt32) -> [Data] { frame(seq, ts, [h264Nal(1, 6)]) }
private func feed(_ a: FrameAssembler, _ packets: [Data], _ now: Double = 0) -> [AccessUnit] {
  packets.flatMap { a.push(RtpPacket($0)!, nowMs: now) }
}

@Test func deliversCompleteFramesInOrderWithKeyframeAndParamSets() {
  let a = FrameAssembler(codec: .h264)
  let units = feed(a, keyframe(10, 3000) + delta(14, 6000))
  #expect(units.map(\.timestamp) == [3000, 6000])
  #expect(units.map(\.key) == [true, false])
  #expect(units[0].nalUnits.count == 3)
  #expect(units[0].paramSets == [sps, pps])
  #expect(units[1].paramSets == nil)
}

@Test func reordersPacketsOfOneFrame() {
  let a = FrameAssembler(codec: .h264)
  let p = keyframe(100, 1)
  #expect(feed(a, [p[2], p[0], p[3]]).isEmpty)
  #expect(feed(a, [p[1]]).map(\.timestamp) == [1])
}

@Test func waitsForARetransmissionThenDeliversBothInOrder() {
  let a = FrameAssembler(codec: .h264)
  #expect(feed(a, keyframe(0, 1)).count == 1)
  #expect(feed(a, delta(5, 3)).isEmpty)
  let expired = a.expire(nowMs: 10, maxWaitMs: 100)
  #expect(expired.dropped == 0 && expired.units.isEmpty)
  #expect(feed(a, delta(4, 2), 20).map(\.timestamp) == [2, 3])
  #expect(!a.needKeyframe)
}

@Test func keepsALargeFrameWhilePacketsKeepArriving() {
  let a = FrameAssembler(codec: .h264)
  let p = keyframe(0, 1)
  for (i, raw) in p.dropLast().enumerated() {
    _ = a.push(RtpPacket(raw)!, nowMs: Double(i * 20))
    #expect(a.expire(nowMs: Double(i * 20 + 15), maxWaitMs: 30).dropped == 0)
  }
  #expect(feed(a, [p.last!], Double((p.count - 1) * 20)).map(\.key) == [true])
}

@Test func dropsAFrameMissingAPacketThenWaitsForAKeyframe() {
  let a = FrameAssembler(codec: .h264)
  _ = feed(a, keyframe(0, 1))
  let broken = frame(4, 2, fuA(h264Nal(1, 12), 5))
  _ = feed(a, [broken[0], broken[2]])
  #expect(feed(a, delta(7, 3)).isEmpty)
  let expired = a.expire(nowMs: 150, maxWaitMs: 100)
  #expect(expired.dropped == 2 && expired.units.isEmpty)
  #expect(a.needKeyframe)
  #expect(feed(a, delta(8, 4), 160).isEmpty)
  let recovered = feed(a, keyframe(9, 5), 170)
  #expect(recovered.map(\.timestamp) == [5] && recovered.map(\.key) == [true])
  #expect(!a.needKeyframe)
}

@Test func keepsGoingAcrossTheSequenceWrap() {
  let a = FrameAssembler(codec: .h264)
  #expect(feed(a, keyframe(65_533, 1) + delta(1, 2) + delta(2, 3)).map(\.timestamp) == [1, 2, 3])
}

@Test func ignoresDuplicatesAndDeliveredFrames() {
  let a = FrameAssembler(codec: .h264)
  let p = keyframe(0, 1)
  #expect(feed(a, p).count == 1)
  #expect(feed(a, [p[1], p[3]]).isEmpty)
  #expect(feed(a, delta(4, 2)).count == 1)
}

@Test func startsAtTheFirstKeyframeMidStream() {
  let a = FrameAssembler(codec: .h264)
  #expect(feed(a, delta(50, 1)).isEmpty)
  #expect(a.needKeyframe)
  #expect(feed(a, keyframe(51, 2)).map(\.key) == [true])
}

@Test func boundsTheFramesItHoldsWhileBlocked() {
  let a = FrameAssembler(codec: .h264, maxPendingFrames: 3)
  _ = feed(a, keyframe(0, 1))
  for i in 0..<4 { _ = feed(a, delta(5 + i, UInt32(10 + i))) }
  #expect(a.pendingFrames <= 3)
  #expect(a.needKeyframe)
}

@Test func h265MarksIrapAndCollectsParamSets() {
  let a = FrameAssembler(codec: .h265)
  let vps = h265Nal(32, 2), s = h265Nal(33, 2), p = h265Nal(34, 2)
  let units = feed(a, frame(0, 1, [vps, s, p, h265Nal(19, 6)]) + frame(4, 2, [h265Nal(1, 6)]))
  #expect(units.map(\.key) == [true, false])
  #expect(units[0].paramSets == [vps, s, p])
}
