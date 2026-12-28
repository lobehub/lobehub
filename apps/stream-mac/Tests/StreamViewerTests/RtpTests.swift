import Foundation
import Testing
@testable import StreamViewer

@Test func readsTheFixedHeader() throws {
  let p = try #require(RtpPacket(rtpPacket(marker: true, payloadType: 102, sequence: 65_535, timestamp: 0xffff_fff0, bytes(1, 2, 3))))
  #expect(p.marker && p.payloadType == 102 && p.sequence == 65_535 && p.timestamp == 0xffff_fff0)
  #expect(p.payload == bytes(1, 2, 3))
}

@Test func skipsCsrcsAndAnExtensionAndStripsPadding() throws {
  var raw = [UInt8](rtpPacket(sequence: 1, timestamp: 1, Data()))
  raw += [0, 0, 0, 7, 0xbe, 0xde, 0, 1, 0x10, 0xff, 0, 0, 9, 8, 0, 0, 3]
  raw[0] = 0x80 | 0x20 | 0x10 | 0x01
  #expect(try #require(RtpPacket(Data(raw))).payload == bytes(9, 8))
}

@Test func rejectsShortOrNonV2Packets() {
  #expect(RtpPacket(bytes(0x80, 96)) == nil)
  var v1 = [UInt8](rtpPacket(sequence: 1, timestamp: 1, bytes(1)))
  v1[0] = 0x40
  #expect(RtpPacket(Data(v1)) == nil)
}

@Test func h264SingleStapAndFuA() {
  let nal = h264Nal(1)
  #expect(Depacketize.h264([nal]) == [nal])
  let sps = h264Nal(7, 3), pps = h264Nal(8, 2)
  #expect(Depacketize.h264([stapA(sps, pps)]) == [sps, pps])
  let idr = h264Nal(5, 10, 0x11)
  #expect(Depacketize.h264(fuA(idr, 4)) == [idr])
}

@Test func h264RefusesIncompleteFragmentsAndUnsupportedModes() {
  let fragments = fuA(h264Nal(5, 10), 4)
  #expect(Depacketize.h264(Array(fragments.dropFirst())) == nil)
  #expect(Depacketize.h264(Array(fragments.dropLast())) == nil)
  #expect(Depacketize.h264([bytes(0x60 | 25, 0, 0)]) == nil)
}

@Test func h265ApAndFu() {
  let vps = h265Nal(32, 3), sps = h265Nal(33, 3), pps = h265Nal(34, 2), idr = h265Nal(19, 12, 0x22)
  #expect(Depacketize.h265([h265Ap(vps, sps, pps)] + h265Fu(idr, 5)) == [vps, sps, pps, idr])
  #expect(Depacketize.h265(Array(h265Fu(h265Nal(1, 12), 5).dropFirst())) == nil)
}
