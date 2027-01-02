import Foundation

/// rtp/h264.ts and rtp/h265.ts: the RTP payloads of one access unit, in sequence order, to its NAL
/// units. nil when a fragmented NAL unit is incomplete or a mode this receiver does not implement.
public enum Depacketize {
  public static func h264(_ payloads: [Data]) -> [Data]? {
    var units: [Data] = []
    var fragments: [Data]?
    var header: UInt8 = 0
    for payload in payloads {
      let p = [UInt8](payload)
      guard let first = p.first else { return nil }
      let type = first & 0x1f
      if type == 28 { // FU-A
        guard p.count >= 2 else { return nil }
        if p[1] & 0x80 != 0 {
          guard fragments == nil else { return nil }
          fragments = []
          header = (first & 0xe0) | (p[1] & 0x1f)
        } else if fragments == nil { return nil }
        fragments!.append(Data(p[2...]))
        if p[1] & 0x40 != 0 {
          units.append(Data([header]) + fragments!.reduce(Data(), +))
          fragments = nil
        }
        continue
      }
      guard fragments == nil else { return nil }
      if (1...23).contains(type) { units.append(payload) }
      else if type == 24 { guard let split = splitAggregate(p, headerLength: 1) else { return nil }; units += split }
      else { return nil }
    }
    return fragments == nil ? units : nil
  }

  public static func h265(_ payloads: [Data]) -> [Data]? {
    var units: [Data] = []
    var fragments: [Data]?
    var header = Data()
    for payload in payloads {
      let p = [UInt8](payload)
      guard p.count >= 2 else { return nil }
      let type = (p[0] >> 1) & 0x3f
      if type == 49 { // FU
        guard p.count >= 3 else { return nil }
        if p[2] & 0x80 != 0 {
          guard fragments == nil else { return nil }
          fragments = []
          header = Data([(p[0] & 0x81) | ((p[2] & 0x3f) << 1), p[1]])
        } else if fragments == nil { return nil }
        fragments!.append(Data(p[3...]))
        if p[2] & 0x40 != 0 {
          units.append(header + fragments!.reduce(Data(), +))
          fragments = nil
        }
        continue
      }
      guard fragments == nil else { return nil }
      if type < 48 { units.append(payload) }
      else if type == 48 { guard let split = splitAggregate(p, headerLength: 2) else { return nil }; units += split }
      else { return nil }
    }
    return fragments == nil ? units : nil
  }

  /// `[u16 size][NAL]…` after a `headerLength`-byte aggregation header (STAP-A, H.265 AP).
  static func splitAggregate(_ p: [UInt8], headerLength: Int) -> [Data]? {
    var units: [Data] = []
    var offset = headerLength
    while offset < p.count {
      guard offset + 2 <= p.count else { return nil }
      let size = Int(p[offset]) << 8 | Int(p[offset + 1])
      offset += 2
      guard size > 0, offset + size <= p.count else { return nil }
      units.append(Data(p[offset..<(offset + size)]))
      offset += size
    }
    return units
  }
}
