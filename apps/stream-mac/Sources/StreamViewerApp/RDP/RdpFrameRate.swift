import Foundation

/// Whether Remote Desktop asks for 60 fps on one PC: the sign-in sheet's frame-rate box, kept per PC
/// and ticked until the person unticks it. Windows composes a session at 30 otherwise.
struct RdpFrameRatePreference {
  private let defaults: UserDefaults
  private let key: String

  init(defaults: UserDefaults = .standard, deviceId: String) {
    self.defaults = defaults
    key = "lobehub.streaming.rdp-60fps.\(deviceId)"
  }

  func read() -> Bool { defaults.object(forKey: key) as? Bool ?? true }

  func write(_ on: Bool) { defaults.set(on, forKey: key) }
}

/// Asks the PC for a frame rate before Remote Desktop connects: Windows reads it as each connection
/// starts. A PC that cannot set it (sources.rdpFrameRate) is not asked; one that does not answer in
/// time is not waited for.
final class RdpFrameRateAsk {
  var supported = false
  private var pending: (() -> Void)?
  private var asked = 0

  func ask(fps: Int, send: (Int) -> Void, after: (TimeInterval, @escaping () -> Void) -> Void, timeout: TimeInterval = 2,
           start: @escaping () -> Void) {
    guard supported else { start(); return }
    asked += 1
    let this = asked
    pending = start
    send(fps)
    after(timeout) { [weak self] in
      guard let self, self.asked == this else { return }
      self.answered()
    }
  }

  /// The PC's answer, set or not: either way the connection goes ahead.
  func answered() {
    let start = pending
    pending = nil
    start?()
  }
}
