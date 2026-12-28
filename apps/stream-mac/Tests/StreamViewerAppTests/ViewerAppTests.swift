import CoreGraphics
import CoreMedia
import Foundation
import StreamLink
import StreamPublisher
import Testing
import VideoToolbox
@testable import StreamViewerApp

private final class Frames: @unchecked Sendable {
  private let lock = NSLock()
  private var frames: [ScreenCapture.Frame] = []
  func add(_ frame: ScreenCapture.Frame) { lock.withLock { frames.append(frame) } }
  var all: [ScreenCapture.Frame] { lock.withLock { frames } }
}

/// The access unit as the helper forwards it: NAL units without lengths, parameter sets first.
private func forwarded(_ frame: ScreenCapture.Frame, codec: ViewerLinkVideo.Codec) -> ViewerLinkVideo {
  var nals = frame.paramSets
  var offset = frame.data.startIndex
  while offset + 4 <= frame.data.endIndex {
    let length = frame.data[offset..<offset + 4].reduce(0) { $0 << 8 | Int($1) }
    nals.append(Data(frame.data[(offset + 4)..<(offset + 4 + length)]))
    offset += 4 + length
  }
  return ViewerLinkVideo(codec: codec, key: frame.key, timestamp: 0, nalUnits: nals)
}

/// Decodes one sample with VideoToolbox: what AVSampleBufferDisplayLayer does with it.
private func decodes(_ sample: CMSampleBuffer, _ format: CMVideoFormatDescription) -> CVPixelBuffer? {
  var session: VTDecompressionSession?
  guard VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: nil,
                                     outputCallback: nil, decompressionSessionOut: &session) == noErr, let session else { return nil }
  defer { VTDecompressionSessionInvalidate(session) }
  var image: CVPixelBuffer?
  let done = DispatchSemaphore(value: 0)
  VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { status, _, buffer, _, _ in
    if status == noErr { image = buffer }
    done.signal()
  }
  done.wait()
  return image
}

@Test(.enabled(if: ScreenCapture.hasScreenRecordingAccess), arguments: [VideoCodec.h264, .h265])
func aForwardedKeyframeDecodes(codec: VideoCodec) async throws {
  let frames = Frames()
  let capture = try ScreenCapture(target: .display, width: 1280, height: 800, codec: codec, bitrate: 6_000_000,
                                  onFrame: { frames.add($0) }, onStopped: { _ in })
  defer { capture.close() }
  let deadline = Date().addingTimeInterval(5)
  while !frames.all.contains(where: \.key), Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
  let keyframe = frames.all.first { $0.key }
  let key = try #require(keyframe)
  let builder = SampleBuilder()
  let sample = try #require(builder.sample(for: forwarded(key, codec: codec == .h264 ? .h264 : .h265)))
  #expect(builder.dimensions.map { Int($0.width) } == 1280)
  let image = try #require(decodes(sample, builder.format!))
  #expect(CVPixelBufferGetWidth(image) == 1280 && CVPixelBufferGetHeight(image) == 800)
}

@Test func aDeltaBeforeAnyKeyframeHasNothingToDecodeAgainst() {
  let builder = SampleBuilder()
  #expect(builder.sample(for: ViewerLinkVideo(codec: .h264, key: false, timestamp: 1, nalUnits: [Data([0x41, 1, 2])])) == nil)
}

@Test func thePictureIsFittedAndPointsBecomeUnitCoordinates() {
  let mapper = InputMapper(picture: CGSize(width: 1600, height: 1000), view: CGSize(width: 800, height: 600))
  #expect(mapper.pictureRect == CGRect(x: 0, y: 50, width: 800, height: 500))
  // AppKit's origin is bottom-left; the wire's is top-left.
  #expect(mapper.normalized(CGPoint(x: 0, y: 550)) == CGPoint(x: 0, y: 0))
  #expect(mapper.normalized(CGPoint(x: 400, y: 300)) == CGPoint(x: 0.5, y: 0.5))
  #expect(mapper.normalized(CGPoint(x: 800, y: 50)) == CGPoint(x: 1, y: 1))
  #expect(mapper.normalized(CGPoint(x: 400, y: 20)) == CGPoint(x: 0.5, y: 1))
  #expect(mapper.normalized(CGPoint(x: 400, y: 20), clamp: false) == nil)
}

@Test func keyCodesMapBackToTheirCodes() {
  #expect(InputMapper.code(forKeyCode: 0x00) == "KeyA")
  #expect(InputMapper.code(forKeyCode: 0x24) == "Enter")
  #expect(InputMapper.code(forKeyCode: 0x37) == "MetaLeft")
  #expect(InputMapper.code(forKeyCode: 0xff) == nil)
}
