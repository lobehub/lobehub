import AudioToolbox
import AVFoundation
import Foundation
import Testing
@testable import StreamViewerApp

/// Encodes 20 ms of a 440 Hz stereo sine as one Opus packet, the way the publisher does.
private func opusSine(frames count: Int) throws -> [Data] {
  var pcm = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatLinearPCM,
                                        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 8,
                                        mFramesPerPacket: 1, mBytesPerFrame: 8, mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0)
  var opus = AudioStreamBasicDescription(mSampleRate: 48_000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
                                         mFramesPerPacket: 960, mBytesPerFrame: 0, mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
  var converter: AudioConverterRef?
  try #require(AudioConverterNew(&pcm, &opus, &converter) == noErr)
  defer { AudioConverterDispose(converter!) }
  final class Source { var samples: [Float]; var offset = 0; init(_ s: [Float]) { samples = s } }
  let total = 960 * count
  var samples = [Float](repeating: 0, count: total * 2)
  for i in 0..<total { let v = Float(sin(2 * Double.pi * 440 * Double(i) / 48_000) * 0.5); samples[2 * i] = v; samples[2 * i + 1] = v }
  let source = Source(samples)
  var packets: [Data] = []
  for _ in 0..<count {
    var out = [UInt8](repeating: 0, count: 4000)
    var frames: UInt32 = 1
    var description = AudioStreamPacketDescription()
    let status = out.withUnsafeMutableBytes { raw -> OSStatus in
      var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(mNumberChannels: 2, mDataByteSize: 4000, mData: raw.baseAddress))
      let status = AudioConverterFillComplexBuffer(converter!, { _, count, data, _, user in
        let source = Unmanaged<Source>.fromOpaque(user!).takeUnretainedValue()
        let available = (source.samples.count - source.offset) / 2
        let frames = min(Int(count.pointee), available)
        guard frames > 0 else { count.pointee = 0; return 1 }
        source.samples.withUnsafeMutableBytes { raw in
          data.pointee.mBuffers.mData = raw.baseAddress! + source.offset * 4
        }
        data.pointee.mBuffers.mDataByteSize = UInt32(frames * 8)
        data.pointee.mBuffers.mNumberChannels = 2
        count.pointee = UInt32(frames)
        source.offset += frames * 2
        return noErr
      }, Unmanaged.passUnretained(source).toOpaque(), &frames, &list, &description)
      return status
    }
    if frames == 1 { packets.append(Data(out.prefix(Int(description.mDataByteSize)))) } else { _ = status }
  }
  return packets
}

@Test func opusPacketsDecodeBackToTheTone() throws {
  let packets = try opusSine(frames: 10)
  try #require(packets.count >= 5)
  let decoder = try #require(OpusDecoder())
  var energy: Float = 0
  var frames = 0
  for packet in packets {
    let buffer = try #require(decoder.decode(packet))
    // The first packet comes out shorter by the codec's start-up delay; the rest are whole.
    #expect(buffer.frameLength > 0 && buffer.frameLength <= 960)
    let left = buffer.floatChannelData![0]
    for i in 0..<Int(buffer.frameLength) { energy += left[i] * left[i] }
    frames += Int(buffer.frameLength)
  }
  #expect(frames > (packets.count - 1) * 960)
  // A 0.5 sine has an RMS near 0.35.
  let rms = (energy / Float(frames)).squareRoot()
  #expect(rms > 0.2 && rms < 0.5)
}

@Test func garbageDoesNotDecode() throws {
  let decoder = try #require(OpusDecoder())
  #expect(decoder.decode(Data()) == nil)
}
