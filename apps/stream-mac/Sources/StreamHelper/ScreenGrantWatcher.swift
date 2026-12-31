import CoreGraphics
import Foundation

/// macOS answers a running process's Screen Recording check once and keeps that answer, so a grant
/// given while the helper runs only reaches a new process. After a refusal this asks a fresh one
/// (the helper's executable with `--check-screen`) every few seconds; once it is allowed the helper
/// makes way for a new one instead of LobeHub restarting.
public final class ScreenGrantWatcher: @unchecked Sendable {
  public var onGranted: (() -> Void)?

  private let check: () -> Bool
  private let every: TimeInterval
  private let tries: Int
  private let after: (TimeInterval, @escaping () -> Void) -> Void
  private let lock = NSLock()
  private var left = 0

  public init(check: @escaping () -> Bool, every: TimeInterval = 2, giveUpAfter: TimeInterval = 600,
              after: @escaping (TimeInterval, @escaping () -> Void) -> Void = { DispatchQueue.global().asyncAfter(deadline: .now() + $0, execute: $1) }) {
    self.check = check; self.every = every; self.after = after
    tries = max(1, Int(giveUpAfter / every))
  }

  /// Capture was refused: watch for the grant (again from the start when already watching).
  public func refused() {
    let start = lock.withLock { () -> Bool in
      defer { left = tries }
      return left == 0
    }
    if start { schedule() }
  }

  private func schedule() {
    after(every) { [self] in
      let go = lock.withLock { () -> Bool in
        guard left > 0 else { return false }
        left -= 1
        return true
      }
      guard go else { return }
      if check() {
        lock.withLock { left = 0 }
        onGranted?()
      } else if lock.withLock({ left > 0 }) {
        schedule()
      }
    }
  }

  /// Whether a new process of `executable` may record the screen now.
  public static func freshCheck(executable: URL) -> Bool {
    let process = Process()
    let output = Pipe()
    process.executableURL = executable
    process.arguments = ["--check-screen"]
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do { try process.run() } catch { return false }
    let line = output.fileHandleForReading.availableLine(timeout: 3)
    if process.isRunning { process.terminate() }
    return String(data: line, encoding: .utf8) == "granted"
  }

  /// The child's side.
  public static func answerCheck() -> Never {
    FileHandle.standardOutput.write(Data((CGPreflightScreenCaptureAccess() ? "granted\n" : "denied\n").utf8))
    exit(0)
  }
}
