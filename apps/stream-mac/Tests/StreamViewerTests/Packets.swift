import Foundation
@testable import StreamViewer

// rtp/__tests__/packets.ts: RTP shapes written out by hand so the depacketizer is checked against the
// RFCs rather than against itself.

func rtpPacket(marker: Bool = false, payloadType: UInt8 = 96, sequence: Int, timestamp: UInt32, ssrc: UInt32 = 0x1234_5678, _ payload: Data) -> Data {
  let seq = UInt16(truncatingIfNeeded: sequence)
  var out = Data([0x80, (marker ? 0x80 : 0) | payloadType, UInt8(seq >> 8), UInt8(seq & 0xff)])
  for v in [timestamp, ssrc] { out.append(contentsOf: [UInt8(v >> 24), UInt8((v >> 16) & 0xff), UInt8((v >> 8) & 0xff), UInt8(v & 0xff)]) }
  return out + payload
}

func bytes(_ values: UInt8...) -> Data { Data(values) }
func h264Nal(_ type: UInt8, _ length: Int = 4, _ fill: UInt8 = 0xaa) -> Data { Data([0x60 | type] + Array(repeating: fill, count: length)) }
func h265Nal(_ type: UInt8, _ length: Int = 4, _ fill: UInt8 = 0xbb) -> Data { Data([type << 1, 0x01] + Array(repeating: fill, count: length)) }

func stapA(_ nals: Data...) -> Data {
  var out = Data([0x78])
  for nal in nals { out.append(contentsOf: [UInt8(nal.count >> 8), UInt8(nal.count & 0xff)]); out.append(nal) }
  return out
}

func fuA(_ nal: Data, _ chunk: Int) -> [Data] {
  let n = [UInt8](nal), indicator = (n[0] & 0xe0) | 28, type = n[0] & 0x1f, body = Array(n[1...])
  return stride(from: 0, to: body.count, by: chunk).map { offset in
    let s: UInt8 = offset == 0 ? 0x80 : 0, e: UInt8 = offset + chunk >= body.count ? 0x40 : 0
    return Data([indicator, s | e | type] + body[offset..<min(offset + chunk, body.count)])
  }
}

func h265Ap(_ nals: Data...) -> Data {
  var out = Data([48 << 1, 0x01])
  for nal in nals { out.append(contentsOf: [UInt8(nal.count >> 8), UInt8(nal.count & 0xff)]); out.append(nal) }
  return out
}

func h265Fu(_ nal: Data, _ chunk: Int) -> [Data] {
  let n = [UInt8](nal), type = (n[0] >> 1) & 0x3f, header = [(n[0] & 0x81) | (49 << 1), n[1]], body = Array(n[2...])
  return stride(from: 0, to: body.count, by: chunk).map { offset in
    let s: UInt8 = offset == 0 ? 0x80 : 0, e: UInt8 = offset + chunk >= body.count ? 0x40 : 0
    return Data(header + [s | e | type] + body[offset..<min(offset + chunk, body.count)])
  }
}

func frame(_ first: Int, _ timestamp: UInt32, _ payloads: [Data]) -> [Data] {
  payloads.enumerated().map { index, payload in
    rtpPacket(marker: index == payloads.count - 1, sequence: first + index, timestamp: timestamp, payload)
  }
}
