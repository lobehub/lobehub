import CoreGraphics
import CoreVideo
import Foundation
import MacMediaFacade
import StreamProtocol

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
  private let output = CaptureStats()

  /// `onStopped` reports capture ending on its own (the window closed, the display went away).
  public init(target: Target, width: Int, height: Int, codec: VideoCodec, bitrate: Int,
              onFrame: @escaping @Sendable (Frame) -> Void,
              onStopped: @escaping @Sendable (String) -> Void,
              onAudio: (@Sendable (_ opusPacket: Data, _ captureUs: Int64) -> Void)? = nil,
              onPanel: (@Sendable (_ screenId: UInt32, _ sideways: Bool) -> Void)? = nil,
              onWindowPixels: (@Sendable (CVPixelBuffer, CVPixelBuffer, Double) -> Bool)? = nil) throws {
    self.codec = codec
    let windowId: UInt32 = if case let .window(id) = target { id } else { 0 }
    let deliver: (LHEncodedFrame) -> Void = { [output] frame in
      output.record(bytes: frame.data.count, key: frame.key, captureToOutputUs: frame.encodedUs - frame.captureUs)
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
        onFrame: deliver,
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
  func refreshEncoder() { stream.refreshEncoder() }
  public func setBitrate(_ bitsPerSecond: Int) { stream.setBitrate(bitsPerSecond) }
  func takeFeedbackBytes() -> Int { output.takeFeedbackBytes() }

  func takeVideoStats() -> ControlMessage.EncoderReport.Video? {
    output.take(now: ProcessInfo.processInfo.systemUptime, inputs: stream.encoderInputs,
                skipped: stream.encoderDropped, errors: stream.encoderOutputErrors)
  }

  public var encoderDropped: Int { stream.encoderDropped }
  public var audioPackets: Int { stream.audioPackets }
  /// No frame arrives after it returns.
  public func close() { stream.close() }

  public static var hasScreenRecordingAccess: Bool { LHDisplay.hasScreenRecordingAccess }
  public static var mainDisplayFrame: CGRect { LHDisplay.mainFrame }
  public static var mainDisplayPixels: CGSize { LHDisplay.mainPixels }
}

/// One capture's counters. The encoder callback and publisher queue run independently.
final class CaptureStats: @unchecked Sendable {
  private let lock = NSLock()
  private var frames = 0, bytes = 0, keys = 0, elapsedUs = 0.0
  private var feedbackBytes = 0
  private var previous: (time: Double, inputs: Int, skipped: Int, errors: Int)?

  func record(bytes: Int, key: Bool, captureToOutputUs: Double) {
    lock.withLock {
      frames += 1
      self.bytes += bytes
      feedbackBytes += bytes
      if key { keys += 1 }
      elapsedUs += captureToOutputUs
    }
  }

  /// The feedback and HUD timers are independent.
  func takeFeedbackBytes() -> Int {
    lock.withLock {
      defer { feedbackBytes = 0 }
      return feedbackBytes
    }
  }

  func take(now: Double, inputs: Int, skipped: Int, errors: Int) -> ControlMessage.EncoderReport.Video? {
    lock.withLock {
      defer {
        previous = (now, inputs, skipped, errors)
        frames = 0; bytes = 0; keys = 0; elapsedUs = 0
      }
      guard let previous, now > previous.time else { return nil }
      func rate(_ count: Int) -> Int { Int((Double(count) / (now - previous.time)).rounded()) }
      return .init(inputFps: rate(inputs - previous.inputs), outputFps: rate(frames), outputBps: rate(bytes * 8),
                   skipped: skipped - previous.skipped, errors: errors - previous.errors, keyframes: keys,
                   captureToOutputMs: frames > 0 ? elapsedUs / Double(frames) / 1000 : nil)
    }
  }
}
