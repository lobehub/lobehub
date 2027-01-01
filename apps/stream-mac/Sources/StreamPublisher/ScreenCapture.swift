import CoreGraphics
import CoreVideo
import Foundation
import MacMediaFacade

/// The desktop or one of its windows, captured and encoded by mac-media (the pipeline the Electron
/// addon's VideoStream runs). Frames arrive on a capture queue, not the caller's.
/// What the publisher's selected source streams from: a capture here, or a phone's own encoder.
protocol VideoSource: AnyObject, Sendable {
  func requestKeyframe()
  func setBitrate(_ bitsPerSecond: Int)
  /// No frame arrives after it returns.
  func close()
}

public final class ScreenCapture: VideoSource, @unchecked Sendable {
  public enum Target: Equatable, Sendable {
    case display
    case window(UInt32)
    /// A booted Simulator's screen, at its own size.
    case simulator(udid: String, developerDir: String)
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
              onAudio: (@Sendable (_ opusPacket: Data, _ captureUs: Int64) -> Void)? = nil,
              onPanel: (@Sendable (_ screenId: UInt32, _ sideways: Bool) -> Void)? = nil,
              onWindowPixels: (@Sendable (CVPixelBuffer, CVPixelBuffer, Double) -> Bool)? = nil) throws {
    self.codec = codec
    let windowId: UInt32 = if case let .window(id) = target { id } else { 0 }
    let deliver: (LHEncodedFrame) -> Void = { frame in
      onFrame(Frame(data: frame.data, paramSets: frame.paramSets, key: frame.key,
                    captureUs: Int64(frame.captureUs), encodedUs: Int64(frame.encodedUs),
                    width: frame.width, height: frame.height))
    }
    let events: ([String: Any]) -> Void = { event in
      switch event["type"] as? String {
      case "stopped": onStopped(event["message"] as? String ?? "capture stopped")
      case "panel":
        onPanel?((event["screenId"] as? NSNumber)?.uint32Value ?? 0, (event["sideways"] as? NSNumber)?.boolValue ?? false)
      default: break
      }
    }
    if case let .simulator(udid, developerDir) = target {
      do {
        stream = try LHVideoStream(simulator: udid, developerDir: developerDir, codec: codec == .h264 ? .H264 : .HEVC,
                                   bitrate: bitrate, onFrame: deliver, onEvent: events)
      } catch {
        throw Failure(description: error.localizedDescription)
      }
      return
    }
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
        onAudio: onAudio.map { handler in { packet, captureUs in handler(packet, Int64(captureUs)) } },
        onWindowPixels: onWindowPixels)
    } catch {
      throw Failure(description: error.localizedDescription)
    }
  }

  deinit { stream.close() }

  func resizeWindow(_ size: CaptureSize.Size, completion: @escaping @Sendable (Bool) -> Void) {
    stream.resizeWindow(width: size.width, height: size.height, completion: completion)
  }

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
