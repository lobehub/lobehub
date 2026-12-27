import CoreGraphics
import Foundation
import MacMediaFacade

/// The desktop or one of its windows, captured and encoded by mac-media (the pipeline the Electron
/// addon's VideoStream runs). Frames arrive on a capture queue, not the caller's.
public final class ScreenCapture: @unchecked Sendable {
  public enum Target: Equatable, Sendable {
    case display
    case window(UInt32)
  }

  public struct Frame: Sendable {
    /// AVCC: a 4-byte big-endian length before each NAL unit.
    public var data: Data
    /// Raw parameter sets; only on keyframes.
    public var paramSets: [Data]
    public var key: Bool
    public var captureUs: Int64
    public var encodedUs: Int64
    public var width: Int
    public var height: Int
  }

  public struct Failure: Error, CustomStringConvertible {
    public var description: String
  }

  public let codec: VideoCodec
  private let stream: LHVideoStream

  /// `onStopped` reports capture ending on its own (the window closed, the display went away).
  public init(target: Target, width: Int, height: Int, codec: VideoCodec, bitrate: Int,
              onFrame: @escaping @Sendable (Frame) -> Void,
              onStopped: @escaping @Sendable (String) -> Void,
              onAudio: (@Sendable (_ opusPacket: Data, _ captureUs: Int64) -> Void)? = nil) throws {
    self.codec = codec
    let windowId: UInt32 = if case let .window(id) = target { id } else { 0 }
    do {
      stream = try LHVideoStream(
        width: width, height: height, windowId: windowId, codec: codec == .h264 ? .H264 : .HEVC,
        bitrate: bitrate,
        onFrame: { frame in
          onFrame(Frame(data: frame.data, paramSets: frame.paramSets, key: frame.key,
                        captureUs: Int64(frame.captureUs), encodedUs: Int64(frame.encodedUs),
                        width: frame.width, height: frame.height))
        },
        onEvent: { event in
          if event["type"] as? String == "stopped" { onStopped(event["message"] as? String ?? "capture stopped") }
        },
        onAudio: onAudio.map { handler in { packet, captureUs in handler(packet, Int64(captureUs)) } })
    } catch {
      throw Failure(description: error.localizedDescription)
    }
  }

  deinit { stream.close() }

  public func requestKeyframe() { stream.requestKeyframe() }
  public func setBitrate(_ bitsPerSecond: Int) { stream.setBitrate(bitsPerSecond) }
  public var encoderDropped: Int { stream.encoderDropped }
  public var audioPackets: Int { stream.audioPackets }
  /// No frame arrives after it returns.
  public func close() { stream.close() }

  public static var hasScreenRecordingAccess: Bool { LHDisplay.hasScreenRecordingAccess }
  public static var mainDisplayFrame: CGRect { LHDisplay.mainFrame }
  public static var mainDisplayPixels: CGSize { LHDisplay.mainPixels }
}
