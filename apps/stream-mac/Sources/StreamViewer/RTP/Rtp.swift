import Foundation

/// One RTP packet (RFC 3550); `payload` excludes CSRCs, the header extension and padding.
public struct RtpPacket: Equatable, Sendable {
  public var marker: Bool
  public var payload: Data
  public var payloadType: UInt8
  public var sequence: UInt16
  public var ssrc: UInt32
  public var timestamp: UInt32

  /// rtp/rtp.ts parseRtp.
  public init?(_ data: Data) {
    let b = [UInt8](data)
    guard b.count >= 12, b[0] >> 6 == 2 else { return nil }
    var offset = 12 + Int(b[0] & 0x0f) * 4
    if b[0] & 0x10 != 0 {
      guard b.count >= offset + 4 else { return nil }
      offset += 4 + (Int(b[offset + 2]) << 8 | Int(b[offset + 3])) * 4
    }
    var end = b.count
    if b[0] & 0x20 != 0 { end -= Int(b[b.count - 1]) }
    guard offset <= end else { return nil }
    marker = b[1] & 0x80 != 0
    payloadType = b[1] & 0x7f
    sequence = UInt16(b[2]) << 8 | UInt16(b[3])
    timestamp = UInt32(b[4]) << 24 | UInt32(b[5]) << 16 | UInt32(b[6]) << 8 | UInt32(b[7])
    ssrc = UInt32(b[8]) << 24 | UInt32(b[9]) << 16 | UInt32(b[10]) << 8 | UInt32(b[11])
    payload = Data(b[offset..<end])
  }
}

/// rtp/sequence.ts: extends wrapping counters to a monotonic line relative to the highest seen.
public struct Unwrapper: Sendable {
  private var highest: Int64?
  private let range: Int64

  public init(bits: Int) { range = Int64(1) << Int64(bits) }

  public mutating func unwrap(_ value: Int64) -> Int64 {
    guard let highest else {
      self.highest = value
      return value
    }
    let half = range / 2
    let base = ((highest % range) + range) % range
    let delta = ((((value - base + half) % range) + range) % range) - half
    let extended = highest + delta
    self.highest = max(highest, extended)
    return extended
  }
}

/// rtp/rtcp.ts: RTCP feedback the viewer sends and the publisher reads.
public enum Rtcp {
  /// Generic NACK (RFC 4585 §6.2.1); nearby losses share one FCI.
  public static func genericNack(sender: UInt32, media: UInt32, sequences: [UInt16]) -> Data {
    var fcis: [(pid: UInt16, blp: UInt16)] = []
    for sequence in sequences {
      if let last = fcis.last {
        let offset = Int((UInt32(sequence) &- UInt32(last.pid) &- 1) & 0xffff)
        if offset < 16 { fcis[fcis.count - 1].blp |= UInt16(1) << UInt16(offset); continue }
      }
      fcis.append((sequence, 0))
    }
    var out = Data([0x80 | 1, 205])
    out.append(u16(UInt16(2 + fcis.count)))
    out.append(u32(sender)); out.append(u32(media))
    for fci in fcis { out.append(u16(fci.pid)); out.append(u16(fci.blp)) }
    return out
  }

  /// Picture Loss Indication (RFC 4585 §6.3.1).
  public static func pli(sender: UInt32, media: UInt32) -> Data {
    var out = Data([0x80 | 1, 206, 0, 2])
    out.append(u32(sender)); out.append(u32(media))
    return out
  }

  /// RTCP packet types 200–206 share the RTP payload-type byte (RFC 5761).
  public static func isRtcp(_ data: Data) -> Bool {
    data.count >= 2 && (200...206).contains(data[data.startIndex + 1])
  }

  private static func u16(_ v: UInt16) -> Data { Data([UInt8(v >> 8), UInt8(v & 0xff)]) }
  private static func u32(_ v: UInt32) -> Data { Data([UInt8(v >> 24), UInt8((v >> 16) & 0xff), UInt8((v >> 8) & 0xff), UInt8(v & 0xff)]) }
}
