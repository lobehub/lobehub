import Foundation
import StreamProtocol
import Testing
@testable import StreamPublisher

final class FakeLock: ScreenLockSystem, @unchecked Sendable {
  private let mutex = NSLock()
  private var _locked = false
  var locked: Bool {
    get { mutex.withLock { _locked } }
    set { mutex.withLock { _locked = newValue } }
  }
  var isLocked: Bool { locked }
  var isDisplayAsleep: Bool { false }
  func declareUserActivity() {}
  func lock() {}
  func tapKey(_: UInt16) {}
  func typeText(_: String) {}
}

// macOS 27 stops a display's capture when the Mac locks. The publisher opens it again once the Mac
// is unlocked, here or from the viewer, instead of leaving the viewer on the last picture.

@Test func unlockingIsToldOnce() {
  let queue = DispatchQueue(label: "test.lock")
  let system = FakeLock()
  let guardian = ScreenLockGuard(queue: queue, system: system) { _ in }
  var unlocked = 0
  queue.sync {
    guardian.onUnlocked = { unlocked += 1 }
    guardian.checkNow()
    system.locked = true
    guardian.checkNow()
    system.locked = false
    guardian.checkNow()
    guardian.checkNow()
  }
  #expect(unlocked == 1)
}

@Test func aCaptureStoppedJustBeforeTheLockCountsAsTheLocks() async {
  let queue = DispatchQueue(label: "test.lock")
  let system = FakeLock()
  let guardian = ScreenLockGuard(queue: queue, system: system) { _ in }
  let soon = await withCheckedContinuation { done in
    queue.async {
      guardian.lockedSoon(withinMs: 1000) { done.resume(returning: $0) }
      // The session says it is locked a moment after the capture stopped.
      queue.asyncAfter(deadline: .now() + 0.2) { system.locked = true }
    }
  }
  #expect(soon)
  system.locked = false
  let notLocked = await withCheckedContinuation { done in
    queue.async { guardian.lockedSoon(withinMs: 300) { done.resume(returning: $0) } }
  }
  #expect(!notLocked)
}

// The lock stops the display's capture (no source is showing), and the viewer then asks to unlock:
// the desktop it was shown is still what the password opens, so it is typed rather than refused.
@Test func aDesktopTheLockStoppedMayStillBeUnlocked() {
  #expect(DesktopPublisher.mayUnlock(desktopAllowed: true, showing: nil, stoppedByLock: .display, accessibility: true))
  #expect(DesktopPublisher.mayUnlock(desktopAllowed: true, showing: .display, stoppedByLock: nil, accessibility: true))
  #expect(!DesktopPublisher.mayUnlock(desktopAllowed: true, showing: nil, stoppedByLock: nil, accessibility: true))
  #expect(!DesktopPublisher.mayUnlock(desktopAllowed: false, showing: nil, stoppedByLock: .display, accessibility: true))
  #expect(!DesktopPublisher.mayUnlock(desktopAllowed: true, showing: nil, stoppedByLock: .display, accessibility: false))
}
