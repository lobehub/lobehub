import Foundation

/// Keeps the viewer's keyframe requests from piling IDRs into the pacer. An IDR takes its size over
/// the pacing rate to leave; a request that comes before it has (and a short margin for the viewer
/// to get it) is about a picture that IDR already replaces. A request held back here is not lost:
/// the viewer asks again every 250 ms while it still waits.
public final class KeyframeGate: @unchecked Sendable {
  static let marginMs = 50.0
  private let lock = NSLock()
  private var busyUntilMs = -Double.infinity
  private var pacingBitsPerSecond = 250_000_000.0

  public init() {}

  public func setPacing(_ bitsPerSecond: Double) { lock.withLock { pacingBitsPerSecond = bitsPerSecond } }

  public func sent(keyframeBytes: Int, nowMs: Double) {
    lock.withLock { busyUntilMs = nowMs + Double(keyframeBytes) * 8 / pacingBitsPerSecond * 1000 + Self.marginMs }
  }

  public func admits(nowMs: Double) -> Bool { lock.withLock { nowMs >= busyUntilMs } }
}
