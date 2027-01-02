import CoreVideo
import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

@Test func popupKeepsStraightColorAndOpacityThroughTheWindowStream() throws {
  func buffer() throws -> CVPixelBuffer {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, 2, 2, kCVPixelFormatType_32BGRA, nil, &buffer)
    return try #require(buffer)
  }
  let source = try buffer(), opaque = try buffer()
  func row(_ buffer: CVPixelBuffer, _ y: Int) -> UnsafeMutablePointer<UInt8> {
    CVPixelBufferGetBaseAddress(buffer)!.advanced(by: y * CVPixelBufferGetBytesPerRow(buffer)).assumingMemoryBound(to: UInt8.self)
  }
  CVPixelBufferLockBaseAddress(source, [])
  for (index, a) in [UInt8(0), 128, 255, 64].enumerated() {
    let pixel = row(source, index / 2).advanced(by: index % 2 * 4)
    pixel[0] = a
    pixel[1] = 0
    pixel[2] = a / 2
    pixel[3] = a
  }
  CVPixelBufferUnlockBaseAddress(source, [])
  let encoder = WindowAlphaEncoder()
  #expect(encoder.split(source, into: opaque, captureUs: 10))
  CVPixelBufferLockBaseAddress(opaque, .readOnly)
  #expect(row(opaque, 0)[4] == 255)
  #expect((127...128).contains(row(opaque, 0)[6]))
  #expect(row(opaque, 0)[7] == 255)
  CVPixelBufferUnlockBaseAddress(opaque, .readOnly)
  // Refresh can reuse the same source, even after the encoder dropped an input.
  #expect(encoder.split(source, into: opaque, captureUs: 20))
  let alpha = try #require(encoder.take(captureUs: 20))
  #expect(encoder.take(captureUs: 10) == nil)
  let message = ControlMessage.windowStream(.init(windowId: 5, ssrc: 3, codec: .hevc, width: 2, height: 2, alpha: alpha))
  guard case let .windowStream(stream) = StreamProtocol.parseControl(StreamProtocol.encode(message)) else {
    Issue.record("Lost popup stream metadata")
    return
  }
  let mask = try #require(stream.alpha)
  #expect(WindowAlpha.unpack(mask, width: 2, height: 2) == [0, 128, 255, 64])
  #expect(WindowAlpha.unpack(mask, width: 2, height: 1) == nil)
  #expect(WindowAlpha.unpack(mask, width: 2, height: 3) == nil)
  #expect(WindowAlpha.unpack(mask, width: Int.max, height: 2) == nil)
  #expect(WindowAlpha.unpack(Data([1, 2, 3]), width: 2, height: 2) == nil)
}

@Test func opaqueMenusDoNotNeedAnAlphaPayload() throws {
  var first: CVPixelBuffer?, second: CVPixelBuffer?
  CVPixelBufferCreate(nil, 8, 8, kCVPixelFormatType_32BGRA, nil, &first)
  CVPixelBufferCreate(nil, 8, 8, kCVPixelFormatType_32BGRA, nil, &second)
  let input = try #require(first), output = try #require(second)
  CVPixelBufferLockBaseAddress(input, [])
  memset(CVPixelBufferGetBaseAddress(input), 255, CVPixelBufferGetBytesPerRow(input) * 8)
  CVPixelBufferUnlockBaseAddress(input, [])
  let encoder = WindowAlphaEncoder()
  #expect(!encoder.split(input, into: output, captureUs: 1))
  #expect(encoder.take(captureUs: 1) == nil)
}
