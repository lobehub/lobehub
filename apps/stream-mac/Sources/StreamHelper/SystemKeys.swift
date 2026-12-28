import AppKit
import CoreGraphics
import Foundation

/// Where the keys macOS keeps for itself come from: a session event tap, and the two permissions it
/// needs. Behind a protocol so the hand-over logic is tested without taking anyone's keyboard.
public protocol KeyTap: AnyObject {
  var hasListenAccess: Bool { get }
  var hasPostAccess: Bool { get }
  /// Asks macOS for whichever is missing; this also lists the app in System Settings.
  func requestAccess()
  /// Takes every key down and up from the system while `target` is the frontmost app and hands it
  /// to `target`. False when the tap cannot be made.
  func start(target: pid_t) -> Bool
  func stop()
}

/// The system shortcuts (⌘Tab, ⌘Space, Mission Control, screenshots) for the viewer window in
/// front, as Screen Sharing does. The tap lives here, in the helper LobeHub starts, so macOS counts
/// the permissions against LobeHub: one grant covers every viewer and proxy app, whose own ad-hoc
/// identities would each need their own and lose it whenever their template changes.
public final class SystemKeys {
  public enum Answer: Equatable, Sendable {
    case taken
    /// `inputMonitoring` or `accessibility` still to allow, or `restart` when both read as allowed
    /// but the tap still cannot be made (a grant made while LobeHub runs counts after a restart).
    case refused(missing: String)
  }

  private let tap: KeyTap
  private var holder: AnyHashable?
  private var asked = false

  public init(tap: KeyTap) { self.tap = tap }

  /// A live viewer window came to the front and wants the keys.
  public func want(owner: AnyHashable, pid: pid_t) -> Answer {
    guard tap.hasListenAccess, tap.hasPostAccess else {
      if !asked { asked = true; tap.requestAccess() }
      return .refused(missing: tap.hasListenAccess ? "accessibility" : "inputMonitoring")
    }
    if holder != nil { tap.stop(); holder = nil }
    guard tap.start(target: pid) else { return .refused(missing: "restart") }
    holder = owner
    return .taken
  }

  /// The window went to the back, stopped streaming or closed.
  public func release(owner: AnyHashable) {
    guard holder == owner else { return }
    holder = nil
    tap.stop()
  }
}

/// The real tap: on its own thread, so a busy helper queue never times it out and stalls typing.
public final class SessionKeyTap: KeyTap, @unchecked Sendable {
  /// Stamped on the copies handed to the viewer, so the tap lets them through.
  static let mark: Int64 = 0x4c4f4245 // 'LOBE'

  private let lock = NSLock()
  private var target: pid_t = 0
  private var tap: CFMachPort?
  private var loop: CFRunLoop?
  private var thread: Thread?

  public init() {}

  public var hasListenAccess: Bool { CGPreflightListenEventAccess() }
  public var hasPostAccess: Bool { CGPreflightPostEventAccess() }

  public func requestAccess() {
    if !CGPreflightListenEventAccess() { CGRequestListenEventAccess() }
    if !CGPreflightPostEventAccess() { CGRequestPostEventAccess() }
  }

  public func start(target: pid_t) -> Bool {
    stop()
    lock.withLock { self.target = target }
    let ready = DispatchSemaphore(value: 0)
    var made = false
    let thread = Thread { [self] in
      let mask = CGEventMask(1 << CGEventType.keyDown.rawValue) | CGEventMask(1 << CGEventType.keyUp.rawValue)
      guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                         eventsOfInterest: mask, callback: sessionKeyTapCallback,
                                         userInfo: Unmanaged.passUnretained(self).toOpaque()) else {
        ready.signal()
        return
      }
      let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0)
      let loop = CFRunLoopGetCurrent()
      CFRunLoopAddSource(loop, source, .commonModes)
      CGEvent.tapEnable(tap: port, enable: true)
      lock.withLock { self.tap = port; self.loop = loop }
      made = true
      ready.signal()
      while !Thread.current.isCancelled { CFRunLoopRunInMode(.defaultMode, 0.25, false) }
      CGEvent.tapEnable(tap: port, enable: false)
      CFRunLoopRemoveSource(loop, source, .commonModes)
      CFMachPortInvalidate(port)
    }
    thread.name = "lobehub.stream.system-keys"
    thread.start()
    ready.wait()
    if made { lock.withLock { self.thread = thread } } else { thread.cancel() }
    return made
  }

  public func stop() {
    let (thread, loop) = lock.withLock { () -> (Thread?, CFRunLoop?) in
      defer { self.thread = nil; self.loop = nil; self.tap = nil; self.target = 0 }
      return (self.thread, self.loop)
    }
    thread?.cancel()
    if let loop { CFRunLoopStop(loop) }
  }

  fileprivate func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
    // macOS turns off a tap it finds slow; turn it back on rather than lose the keyboard silently.
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let port = lock.withLock({ tap }) { CGEvent.tapEnable(tap: port, enable: true) }
      return Unmanaged.passUnretained(event)
    }
    guard type == .keyDown || type == .keyUp, event.getIntegerValueField(.eventSourceUserData) != Self.mark else {
      return Unmanaged.passUnretained(event)
    }
    let target = lock.withLock { self.target }
    guard target != 0, NSWorkspace.shared.frontmostApplication?.processIdentifier == target,
          let copy = event.copy() else { return Unmanaged.passUnretained(event) }
    copy.setIntegerValueField(.eventSourceUserData, value: Self.mark)
    copy.postToPid(target)
    return nil
  }
}

private func sessionKeyTapCallback(_: CGEventTapProxy, type: CGEventType, event: CGEvent, info: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  guard let info else { return Unmanaged.passUnretained(event) }
  return Unmanaged<SessionKeyTap>.fromOpaque(info).takeUnretainedValue().handle(type, event)
}
