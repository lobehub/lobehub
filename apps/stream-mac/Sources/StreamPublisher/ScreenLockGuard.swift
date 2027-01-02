import Foundation
import MacMediaFacade
import StreamProtocol

/// What the lock guard needs of the Mac; tests supply their own.
protocol ScreenLockSystem: Sendable {
  var isLocked: Bool { get }
  var isDisplayAsleep: Bool { get }
  func declareUserActivity()
  func lock()
  func tapKey(_ keyCode: UInt16)
  func typeText(_ text: String)
}

struct MacScreenLock: ScreenLockSystem {
  var isLocked: Bool { LHScreenLock.isLocked }
  var isDisplayAsleep: Bool { LHScreenLock.isDisplayAsleep }
  func declareUserActivity() { LHScreenLock.declareUserActivity() }
  func lock() { LHScreenLock.lock() }
  func tapKey(_ keyCode: UInt16) { LHScreenLock.tapKey(keyCode) }
  func typeText(_ text: String) { LHScreenLock.typeText(text) }
}

/// host/screenLock.ts: tells the viewer when the Mac locks, keeps its display awake while it is
/// streamed, types the viewer's password into the lock screen, and locks again on close a Mac this
/// session unlocked (one its owner unlocked is theirs). State lives on `queue`.
final class ScreenLockGuard: @unchecked Sendable {
  private static let returnKey: UInt16 = 36
  private static let wakePollMs = 100, wakeTimeoutMs = 5000, pollMs = 1000
  // The password field appears a moment after the Mac is woken; keys typed before it are lost.
  private static let settleMs = 1000, keyGapMs = 30, resultTimeoutMs = 6000, resultPollMs = 250

  private let queue: DispatchQueue
  private let system: ScreenLockSystem
  private let send: (ControlMessage) -> Void
  private var timer: DispatchSourceTimer?
  private var locked: Bool?
  private var unlocking = false
  private var unlockedHere = false
  /// The Mac was unlocked, here or from the viewer. Called on `queue`.
  var onUnlocked: (() -> Void)?

  init(queue: DispatchQueue, system: ScreenLockSystem = MacScreenLock(), send: @escaping (ControlMessage) -> Void) {
    self.queue = queue; self.system = system; self.send = send
  }

  /// Display sleep is independent of the session lock; capture may find no display while it wakes.
  func wakeForCapture() async {
    guard system.isDisplayAsleep else { return }
    system.declareUserActivity()
    var waited = 0
    while waited < Self.wakeTimeoutMs {
      try? await Task.sleep(for: .milliseconds(Self.wakePollMs))
      waited += Self.wakePollMs
      if !system.isDisplayAsleep { return }
    }
  }

  func watch() {
    guard timer == nil else { return }
    check()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + .milliseconds(Self.pollMs), repeating: .milliseconds(Self.pollMs))
    timer.setEventHandler { [weak self] in self?.check() }
    timer.resume()
    self.timer = timer
  }

  /// Types `password` into the lock screen and reports whether that unlocked it. Call on `queue`.
  func unlock(_ password: String) {
    guard !unlocking else { return }
    guard system.isLocked else {
      check()
      send(.unlockResult(.init(outcome: .unlocked)))
      return
    }
    unlocking = true
    let system = system
    Task {
      system.declareUserActivity()
      try? await Task.sleep(for: .milliseconds(Self.settleMs))
      for character in password {
        system.typeText(String(character))
        try? await Task.sleep(for: .milliseconds(Self.keyGapMs))
      }
      system.tapKey(Self.returnKey)
      var waited = 0
      while system.isLocked && waited < Self.resultTimeoutMs {
        try? await Task.sleep(for: .milliseconds(Self.resultPollMs))
        waited += Self.resultPollMs
      }
      let unlocked = !system.isLocked
      queue.async {
        if unlocked { self.unlockedHere = true }
        self.check()
        self.send(.unlockResult(.init(outcome: unlocked ? .unlocked : .stillLocked)))
        self.unlocking = false
      }
    }
  }

  /// Whether the Mac is locked now or locks within `withinMs`: macOS stops a display's capture at the
  /// lock, a moment before or after the session says it is locked. `then` runs on `queue`.
  func lockedSoon(withinMs: Int = 2000, _ then: @escaping (Bool) -> Void) {
    if system.isLocked { return then(true) }
    guard withinMs > 0 else { return then(false) }
    let step = min(100, withinMs)
    queue.asyncAfter(deadline: .now() + .milliseconds(step)) { [weak self] in
      guard let self else { return }
      self.lockedSoon(withinMs: withinMs - step, then)
    }
  }

  /// Reads the lock now, rather than at the next poll.
  func checkNow() { check() }

  func close() {
    timer?.cancel()
    timer = nil
    if unlockedHere && !system.isLocked { system.lock() }
    unlockedHere = false
  }

  private func check() {
    let now = system.isLocked
    guard now != locked else { return }
    let wasLocked = locked == true
    locked = now
    if now {
      unlockedHere = false
      system.declareUserActivity()
    }
    send(.screenLock(.init(locked: now)))
    if wasLocked && !now { onUnlocked?() }
  }
}
