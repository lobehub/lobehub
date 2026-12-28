import CoreMedia
import Foundation
import StreamLink
import VideoToolbox

/// Turns forwarded access units into CMSampleBuffers that AVSampleBufferDisplayLayer (and
/// VTDecompressionSession) decode: a format description from the latest parameter sets, and the
/// picture's NAL units as AVCC with 4-byte lengths.
public final class SampleBuilder {
  public private(set) var format: CMVideoFormatDescription?
  private var formatCodec: ViewerLinkVideo.Codec?

  public init() {}

  /// nil until a keyframe with parameter sets has arrived for the unit's codec.
  public func sample(for unit: ViewerLinkVideo) -> CMSampleBuffer? {
    let codec = unit.codec
    let isParam: (Data) -> Bool = { nal in Self.isParamSet(nal, codec: codec) }
    let params = unit.nalUnits.filter(isParam)
    if !params.isEmpty, let next = Self.formatDescription(codec: unit.codec, params: params) {
      format = next
      formatCodec = unit.codec
    }
    guard let format, formatCodec == unit.codec else { return nil }
    let pictures = unit.nalUnits.filter { !isParam($0) }
    guard !pictures.isEmpty else { return nil }
    var avcc = Data()
    for nal in pictures {
      withUnsafeBytes(of: UInt32(nal.count).bigEndian) { avcc.append(contentsOf: $0) }
      avcc.append(nal)
    }
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(allocator: kCFAllocatorDefault, memoryBlock: nil, blockLength: avcc.count,
                                             blockAllocator: kCFAllocatorDefault, customBlockSource: nil, offsetToData: 0,
                                             dataLength: avcc.count, flags: 0, blockBufferOut: &block) == noErr,
          let block else { return nil }
    let copied = avcc.withUnsafeBytes { CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: avcc.count) }
    guard copied == noErr else { return nil }
    var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMTime(value: CMTimeValue(unit.timestamp), timescale: 90_000),
                                    decodeTimeStamp: .invalid)
    var size = avcc.count
    var sample: CMSampleBuffer?
    guard CMSampleBufferCreateReady(allocator: kCFAllocatorDefault, dataBuffer: block, formatDescription: format, sampleCount: 1,
                                    sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 1,
                                    sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample else { return nil }
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(attachments) > 0 {
      let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
      // Shown as soon as decoded: there is no jitter buffer, the newest picture wins.
      CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                           Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
      if !unit.key {
        CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_NotSync).toOpaque(),
                             Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
      }
    }
    return sample
  }

  static func isParamSet(_ nal: Data, codec: ViewerLinkVideo.Codec) -> Bool {
    guard let first = nal.first else { return false }
    switch codec {
    case .h264:
      let type = first & 0x1f
      return type == 7 || type == 8
    case .h265:
      let type = (first >> 1) & 0x3f
      return type >= 32 && type <= 34
    }
  }

  /// The picture size the current parameter sets describe.
  public var dimensions: CMVideoDimensions? { format.map(CMVideoFormatDescriptionGetDimensions) }

  static func formatDescription(codec: ViewerLinkVideo.Codec, params: [Data]) -> CMVideoFormatDescription? {
    let buffers = params.map { [UInt8]($0) }
    var format: CMVideoFormatDescription?
    let status: OSStatus = withPointers(buffers) { pointers, sizes in
      switch codec {
      case .h264:
        CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: buffers.count,
                                                            parameterSetPointers: pointers, parameterSetSizes: sizes,
                                                            nalUnitHeaderLength: 4, formatDescriptionOut: &format)
      case .h265:
        CMVideoFormatDescriptionCreateFromHEVCParameterSets(allocator: kCFAllocatorDefault, parameterSetCount: buffers.count,
                                                            parameterSetPointers: pointers, parameterSetSizes: sizes,
                                                            nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &format)
      }
    }
    return status == noErr ? format : nil
  }

  private static func withPointers<T>(_ buffers: [[UInt8]], _ body: (UnsafePointer<UnsafePointer<UInt8>>, UnsafePointer<Int>) -> T) -> T {
    let copies = buffers.map { buffer -> UnsafeMutablePointer<UInt8> in
      let p = UnsafeMutablePointer<UInt8>.allocate(capacity: max(1, buffer.count))
      p.initialize(from: buffer, count: buffer.count)
      return p
    }
    defer { copies.forEach { $0.deallocate() } }
    let pointers = copies.map { UnsafePointer($0) }
    let sizes = buffers.map(\.count)
    return pointers.withUnsafeBufferPointer { p in sizes.withUnsafeBufferPointer { s in body(p.baseAddress!, s.baseAddress!) } }
  }
}
