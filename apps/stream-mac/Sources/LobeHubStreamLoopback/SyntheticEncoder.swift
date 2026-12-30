import CoreMedia
import CoreVideo
import Foundation
import StreamPublisher
import VideoToolbox

/// Encodes a moving test picture with VideoToolbox, as the real capture path will: AVCC access
/// units, with the parameter sets handed over beside every keyframe.
final class SyntheticEncoder: @unchecked Sendable {
  struct Frame { var data: Data; var paramSets: [Data]; var key: Bool; var captureUs: Int64 }

  let codec: VideoCodec
  let width = 640, height = 360
  private var session: VTCompressionSession?
  private var frameIndex: Int64 = 0
  private let onFrame: @Sendable (Frame) -> Void

  init?(codec: VideoCodec, onFrame: @escaping @Sendable (Frame) -> Void) {
    self.codec = codec
    self.onFrame = onFrame
    var created: VTCompressionSession?
    let status = VTCompressionSessionCreate(
      allocator: nil, width: Int32(width), height: Int32(height),
      codecType: codec == .h264 ? kCMVideoCodecType_H264 : kCMVideoCodecType_HEVC,
      encoderSpecification: nil, imageBufferAttributes: nil, compressedDataAllocator: nil,
      outputCallback: nil, refcon: nil, compressionSessionOut: &created)
    guard status == noErr, let created else { return nil }
    VTSessionSetProperty(created, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
    VTSessionSetProperty(created, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: 120 as CFNumber)
    VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AverageBitRate, value: 2_000_000 as CFNumber)
    VTCompressionSessionPrepareToEncodeFrames(created)
    session = created
  }

  deinit { if let session { VTCompressionSessionInvalidate(session) } }

  func encode(forceKeyframe: Bool) {
    guard let session, let pixels = picture() else { return }
    frameIndex += 1
    let captureUs = Int64(DispatchTime.now().uptimeNanoseconds / 1000)
    let pts = CMTime(value: frameIndex, timescale: 30)
    let options = forceKeyframe ? [kVTEncodeFrameOptionKey_ForceKeyFrame: kCFBooleanTrue] as CFDictionary : nil
    VTCompressionSessionEncodeFrame(session, imageBuffer: pixels, presentationTimeStamp: pts, duration: .invalid,
                                    frameProperties: options, infoFlagsOut: nil) { [weak self] status, _, sample in
      guard let self, status == noErr, let sample else { return }
      self.emit(sample, captureUs: captureUs)
    }
  }

  private func emit(_ sample: CMSampleBuffer, captureUs: Int64) {
    guard let block = CMSampleBufferGetDataBuffer(sample) else { return }
    var data = Data(count: CMBlockBufferGetDataLength(block))
    data.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: $0.count, destination: $0.baseAddress!) }
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
    let key = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
    var sets: [Data] = []
    if key, let format = CMSampleBufferGetFormatDescription(sample) { sets = parameterSets(format) }
    onFrame(Frame(data: data, paramSets: sets, key: key, captureUs: captureUs))
  }

  private func parameterSets(_ format: CMFormatDescription) -> [Data] {
    var count = 0
    var sets: [Data] = []
    let read: (Int, UnsafeMutablePointer<UnsafePointer<UInt8>?>, UnsafeMutablePointer<Int>, UnsafeMutablePointer<Int>?) -> OSStatus = { index, pointer, size, total in
      self.codec == .h264
        ? CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: pointer, parameterSetSizeOut: size, parameterSetCountOut: total, nalUnitHeaderLengthOut: nil)
        : CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(format, parameterSetIndex: index, parameterSetPointerOut: pointer, parameterSetSizeOut: size, parameterSetCountOut: total, nalUnitHeaderLengthOut: nil)
    }
    var pointer: UnsafePointer<UInt8>?
    var size = 0
    guard read(0, &pointer, &size, &count) == noErr else { return [] }
    for index in 0..<count where read(index, &pointer, &size, nil) == noErr {
      if let pointer { sets.append(Data(bytes: pointer, count: size)) }
    }
    return sets
  }

  /// A colour that drifts and a bar that sweeps, so every frame differs.
  private func picture() -> CVPixelBuffer? {
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA,
                        [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
    guard let buffer else { return nil }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let shade = UInt8(truncatingIfNeeded: frameIndex * 3)
    let bar = Int(frameIndex * 8) % width
    for y in 0..<height {
      let row = base + y * stride
      for x in 0..<width {
        let pixel = row + x * 4
        let lit = abs(x - bar) < 16
        pixel[0] = lit ? 255 : shade
        pixel[1] = UInt8(truncatingIfNeeded: y)
        pixel[2] = UInt8(truncatingIfNeeded: x)
        pixel[3] = 255
      }
    }
    return buffer
  }
}
