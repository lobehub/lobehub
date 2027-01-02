import Foundation

public enum RtpVideoCodec: String, Sendable { case h264, h265 }

public struct AccessUnit: Equatable, Sendable {
  public var key: Bool
  /// NAL units without start codes or length prefixes, parameter sets included.
  public var nalUnits: [Data]
  /// SPS/PPS (H.264) or VPS/SPS/PPS (H.265) in this access unit, in stream order.
  public var paramSets: [Data]?
  /// RTP timestamp (90 kHz).
  public var timestamp: UInt32
}

/// rtp/frameAssembler.ts: reassembles RTP into access units for a zero-buffer decoder. Frames leave
/// strictly in sequence order and only when every packet since the previous frame's marker is in, so
/// a later frame never overtakes a gap a NACK may still fill; a gap that outlives `expire` drops the
/// blocked frames and waits for a keyframe.
public final class FrameAssembler {
  public private(set) var needKeyframe = true
  public private(set) var droppedFrames = 0

  private struct Pending {
    var lastArrivalMs: Double
    var markerSeq: Int64?
    var maxSeq: Int64
    var minSeq: Int64
    var payloads: [Int64: Data]
    var timestamp: UInt32
  }

  private let codec: RtpVideoCodec
  private let maxPendingFrames: Int
  private var pending: [UInt32: Pending] = [:]
  private var sequences = Unwrapper(bits: 16)
  private var lastMarkerSeq: Int64?

  public init(codec: RtpVideoCodec, maxPendingFrames: Int = 8) {
    self.codec = codec; self.maxPendingFrames = maxPendingFrames
  }

  public var pendingFrames: Int { pending.count }

  public func push(_ packet: RtpPacket, nowMs: Double) -> [AccessUnit] {
    let seq = sequences.unwrap(Int64(packet.sequence))
    if let lastMarkerSeq, seq <= lastMarkerSeq { return [] }
    var frame = pending[packet.timestamp]
      ?? Pending(lastArrivalMs: nowMs, maxSeq: seq, minSeq: seq, payloads: [:], timestamp: packet.timestamp)
    if frame.payloads[seq] != nil { return [] }
    frame.lastArrivalMs = nowMs
    frame.payloads[seq] = packet.payload
    frame.minSeq = min(frame.minSeq, seq)
    frame.maxSeq = max(frame.maxSeq, seq)
    if packet.marker { frame.markerSeq = seq }
    pending[packet.timestamp] = frame
    while pending.count > maxPendingFrames, let oldest = oldest() { drop(oldest) }
    return drain()
  }

  /// Drops frames blocked longer than `maxWaitMs` (about one RTT) since their latest packet.
  public func expire(nowMs: Double, maxWaitMs: Double) -> (dropped: Int, units: [AccessUnit]) {
    let before = droppedFrames
    var units: [AccessUnit] = []
    while let oldest = oldest(), nowMs - oldest.lastArrivalMs > maxWaitMs {
      drop(oldest)
      units += drain()
    }
    return (droppedFrames - before, units)
  }

  private func drain() -> [AccessUnit] {
    var units: [AccessUnit] = []
    while let frame = oldest() {
      guard let marker = frame.markerSeq, marker - frame.minSeq + 1 == Int64(frame.payloads.count) else { break }
      let contiguous = lastMarkerSeq.map { frame.minSeq == $0 + 1 } ?? false
      if !needKeyframe && !contiguous { break }
      let unit = accessUnit(frame)
      pending[frame.timestamp] = nil
      lastMarkerSeq = marker
      if let unit, !needKeyframe || unit.key {
        needKeyframe = false
        units.append(unit)
      } else {
        droppedFrames += 1
        needKeyframe = true
      }
    }
    return units
  }

  private func accessUnit(_ frame: Pending) -> AccessUnit? {
    let ordered = frame.payloads.sorted { $0.key < $1.key }.map(\.value)
    guard let nals = (codec == .h264 ? Depacketize.h264(ordered) : Depacketize.h265(ordered)), !nals.isEmpty else { return nil }
    let types = nals.map { nal -> UInt8 in codec == .h264 ? nal[nal.startIndex] & 0x1f : (nal[nal.startIndex] >> 1) & 0x3f }
    let isKey: (UInt8) -> Bool = codec == .h264 ? { $0 == 5 } : { (16...21).contains($0) }
    let isParam: (UInt8) -> Bool = codec == .h264 ? { $0 == 7 || $0 == 8 } : { (32...34).contains($0) }
    let params = zip(nals, types).filter { isParam($0.1) }.map(\.0)
    return AccessUnit(key: types.contains(where: isKey), nalUnits: nals, paramSets: params.isEmpty ? nil : params, timestamp: frame.timestamp)
  }

  private func drop(_ frame: Pending) {
    pending[frame.timestamp] = nil
    droppedFrames += 1
    needKeyframe = true
    lastMarkerSeq = max(lastMarkerSeq ?? Int64.min, frame.markerSeq ?? frame.maxSeq)
  }

  private func oldest() -> Pending? { pending.values.min { $0.minSeq < $1.minSeq } }
}
