import Foundation
import StreamPublisher

/// --probe-capture: opens a display capture and reports how long the first frame took (or that none
/// came), for checking captures running in several processes at once.
func runCaptureProbe() -> Never {
  let started = Date()
  let lock = NSLock()
  var first: Double?
  var count = 0
  do {
    let capture = try ScreenCapture(target: .display, width: 1280, height: 800, codec: .h265, bitrate: 6_000_000,
                                    onFrame: { _ in lock.withLock { if first == nil { first = Date().timeIntervalSince(started) }; count += 1 } },
                                    onStopped: { reason in emit(["event": ["type": "stopped", "reason": "\(reason)"]]) })
    emit(["event": ["type": "opened", "ms": Int(Date().timeIntervalSince(started) * 1000)]])
    Thread.sleep(forTimeInterval: 4)
    capture.close()
  } catch {
    emit(["event": ["type": "failed", "error": "\(error)"]])
    exit(1)
  }
  lock.withLock { emit(["event": ["type": "probe", "firstMs": first.map { Int($0 * 1000) } as Any, "frames": count]]) }
  exit(0)
}
