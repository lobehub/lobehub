import AudioToolbox
import AVFoundation
import Foundation

/// Decodes the remote Mac's 20 ms Opus packets (48 kHz stereo).
public final class OpusDecoder {
  public static let sampleRate = 48_000.0
  public static let frameSamples: AVAudioFrameCount = 960
  private let converter: AVAudioConverter
  private let input: AVAudioFormat
  public let output: AVAudioFormat

  public init?() {
    var description = AudioStreamBasicDescription(mSampleRate: Self.sampleRate, mFormatID: kAudioFormatOpus, mFormatFlags: 0,
                                                  mBytesPerPacket: 0, mFramesPerPacket: UInt32(Self.frameSamples), mBytesPerFrame: 0,
                                                  mChannelsPerFrame: 2, mBitsPerChannel: 0, mReserved: 0)
    guard let input = AVAudioFormat(streamDescription: &description),
          let output = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Self.sampleRate, channels: 2, interleaved: false),
          let converter = AVAudioConverter(from: input, to: output) else { return nil }
    self.input = input; self.output = output; self.converter = converter
  }

  /// One packet's 20 ms of PCM; nil when it does not decode.
  public func decode(_ packet: Data) -> AVAudioPCMBuffer? {
    guard !packet.isEmpty, packet.count <= 4000,
          let pcm = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: Self.frameSamples) else { return nil }
    let compressed = AVAudioCompressedBuffer(format: input, packetCapacity: 1, maximumPacketSize: packet.count)
    packet.copyBytes(to: compressed.data.assumingMemoryBound(to: UInt8.self), count: packet.count)
    compressed.byteLength = UInt32(packet.count)
    compressed.packetCount = 1
    compressed.packetDescriptions?.pointee = AudioStreamPacketDescription(mStartOffset: 0, mVariableFramesInPacket: 0,
                                                                          mDataByteSize: UInt32(packet.count))
    var given = false
    var error: NSError?
    let status = converter.convert(to: pcm, error: &error) { _, outStatus in
      if given { outStatus.pointee = .noDataNow; return nil }
      given = true
      outStatus.pointee = .haveData
      return compressed
    }
    guard status != .error, error == nil, pcm.frameLength > 0 else { return nil }
    return pcm
  }
}

/// Plays decoded packets as they arrive, keeping no more than `maxQueued` buffers ahead so the
/// sound stays close to the picture.
public final class OpusPlayer {
  private let engine = AVAudioEngine()
  private let node = AVAudioPlayerNode()
  private let decoder: OpusDecoder
  private var queued = 0
  private var played = 0
  private var dropped = 0
  private let lock = NSLock()
  private let maxQueued = 6

  public init?() {
    guard let decoder = OpusDecoder() else { return nil }
    self.decoder = decoder
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: decoder.output)
  }

  public func play(_ packet: Data) {
    guard let buffer = decoder.decode(packet) else { return }
    if !engine.isRunning {
      guard (try? engine.start()) != nil else { return }
      node.play()
    }
    let full = lock.withLock { () -> Bool in
      if queued >= maxQueued {
        dropped += 1
        return true
      }
      queued += 1
      played += 1
      return false
    }
    if full { return } // behind: drop 20 ms rather than drift further from the picture
    node.scheduleBuffer(buffer) { [weak self] in self?.lock.withLock { self?.queued -= 1 } }
  }

  /// Packets played since the last call, and dropped in all (the stats panel's sound line).
  public func takeCounts() -> (played: Int, dropped: Int) {
    lock.withLock {
      defer { played = 0 }
      return (played, dropped)
    }
  }

  public func stop() {
    node.stop()
    engine.stop()
    lock.withLock { queued = 0 }
  }
}
