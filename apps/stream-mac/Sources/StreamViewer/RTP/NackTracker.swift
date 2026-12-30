import Foundation
import StreamProtocol

/// rtp/nackTracker.ts: a gap is asked for at once, again after one RTT, then given up; a gap wider
/// than `maxGap` is forgotten and the assembler's keyframe request takes over.
public final class NackTracker {
  private struct Missing { var lastRequestMs: Double?; var tries: Int }
  private var unwrapper = Unwrapper(bits: 16)
  private var missing: [Int64: Missing] = [:]
  private let maxGap: Int64
  private var highest: Int64?
  private var detected = 0

  public init(maxGap: Int = 256) { self.maxGap = Int64(maxGap) }

  public var pending: Int { missing.count }

  public func onPacket(_ sequence: UInt16) {
    let extended = unwrapper.unwrap(Int64(sequence))
    guard let highest, extended > highest else {
      missing[extended] = nil
      if self.highest == nil { self.highest = extended }
      return
    }
    let gap = extended - highest - 1
    if gap > maxGap { missing.removeAll() }
    else {
      var seq = highest + 1
      while seq < extended { missing[seq] = Missing(lastRequestMs: nil, tries: 0); seq += 1 }
      detected += Int(gap)
    }
    self.highest = extended
  }

  /// Sequence numbers to put in a NACK now, oldest first.
  public func due(nowMs: Double, rttMs: Double) -> [UInt16] {
    var out: [UInt16] = []
    for seq in missing.keys.sorted() {
      var entry = missing[seq]!
      let waited = entry.lastRequestMs.map { nowMs - $0 } ?? .infinity
      if waited < rttMs { continue }
      if entry.tries >= 2 { missing[seq] = nil; continue }
      entry.tries += 1
      entry.lastRequestMs = nowMs
      missing[seq] = entry
      out.append(UInt16(truncatingIfNeeded: seq & 0xffff))
    }
    return out
  }

  /// Packets newly found missing since the last call.
  public func takeDetected() -> Int {
    defer { detected = 0 }
    return detected
  }
}

/// congestion/receiveStats.ts: what the viewer receives, as the publisher's rate control reads it.
public final class ReceiveStats {
  private var timestamps = Unwrapper(bits: 32)
  private var packets = 0, bytes = 0, lost = 0
  private var delaySum = 0.0
  private var delayCount = 0
  private var previousMeanDelay: Double?
  private var lastReportMs: Double?

  public init() {}

  public func onPacket(bytes count: Int) { packets += 1; bytes += count }
  public func onFrame(rtpTimestamp: UInt32, arrivalMs: Double) {
    delaySum += arrivalMs - Double(timestamps.unwrap(Int64(rtpTimestamp))) / 90
    delayCount += 1
  }
  public func addLost(_ count: Int) { lost += count }

  public func report(nowMs: Double) -> StatsReport {
    let mean = delayCount > 0 ? delaySum / Double(delayCount) : nil
    let gradient = mean.flatMap { m in previousMeanDelay.map { m - $0 } } ?? 0
    if let mean { previousMeanDelay = mean }
    let report = StatsReport(delayGradientMs: gradient, intervalMs: max(1, nowMs - (lastReportMs ?? nowMs - 100)),
                             lost: lost, receivedBytes: bytes, receivedPackets: packets)
    lastReportMs = nowMs
    packets = 0; bytes = 0; lost = 0; delaySum = 0; delayCount = 0
    return report
  }
}
