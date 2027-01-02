import StreamProtocol
import AppKit
import CoreGraphics
import Foundation

public enum KeyTapStart: Equatable, Sendable {
  case started
  /// `inputMonitoring` or `accessibility` still to allow.
  case refused(missing: String)
}

/// Where the keys macOS keeps for itself come from: a session event tap. Behind a protocol so the
/// hand-over logic is tested without taking anyone's keyboard.
public protocol KeyTap: AnyObject {
  /// Takes every key down and up from the system while `target` is the frontmost app and hands it
  /// to `target`; with `gestures`, the Dock's swipes too (DockSwipeReader), told to onGesture.
  func start(target: pid_t, gestures: Bool) -> KeyTapStart
  var onGesture: ((InputMessage.Gesture) -> Void)? { get set }
  func stop()
  /// Asks macOS for whichever permission is missing; this also lists LobeHub in System Settings.
  func requestAccess()
}

/// The system shortcuts (⌘Tab, ⌘Space, Mission Control, screenshots) for the viewer window in
/// front, as Screen Sharing does. The tap is started on behalf of LobeHub, so one grant covers every
/// viewer and proxy app (their own ad-hoc identities would each need theirs). macOS tells a running
/// process about Input Monitoring only when it restarts, so each try is a new process and a refused
/// window keeps trying: the keys arrive moments after the person allows them, with no restart.
public final class SystemKeys {
  public enum Answer: Equatable, Sendable {
    case taken
    case refused(missing: String)
  }

  /// A later answer for a window still waiting (the permission was allowed, or another is missing).
  public var onChange: ((AnyHashable, Answer) -> Void)?
  /// A Dock swipe taken for the window holding the keys (in full screen).
  public var onGesture: ((AnyHashable, InputMessage.Gesture) -> Void)?

  private let tap: KeyTap
  private let retryEvery: TimeInterval
  private let after: (TimeInterval, @escaping () -> Void) -> Void
  private var holder: AnyHashable?
  private var waiting: (owner: AnyHashable, pid: pid_t, gestures: Bool, missing: String)?
  private var asked = false
  private var generation = 0

  public init(tap: KeyTap, retryEvery: TimeInterval = 2,
              after: @escaping (TimeInterval, @escaping () -> Void) -> Void = { DispatchQueue.main.asyncAfter(deadline: .now() + $0, execute: $1) }) {
    self.tap = tap; self.retryEvery = retryEvery; self.after = after
    tap.onGesture = { [weak self] gesture in
      guard let self, let holder = self.holder else { return }
      self.onGesture?(holder, gesture)
    }
  }

  /// A live viewer window came to the front and wants the keys; in full screen, the Dock's swipes too.
  public func want(owner: AnyHashable, pid: pid_t, gestures: Bool = false) -> Answer {
    if holder != nil { tap.stop(); holder = nil }
    waiting = nil
    generation += 1
    switch tap.start(target: pid, gestures: gestures) {
    case .started:
      holder = owner
      return .taken
    case let .refused(missing):
      if !asked { asked = true; tap.requestAccess() }
      waiting = (owner, pid, gestures, missing)
      scheduleRetry()
      return .refused(missing: missing)
    }
  }

  /// The window went to the back, stopped streaming or closed.
  public func release(owner: AnyHashable) {
    if waiting?.owner == owner { waiting = nil; generation += 1 }
    guard holder == owner else { return }
    holder = nil
    tap.stop()
  }

  private func scheduleRetry() {
    let current = generation
    after(retryEvery) { [weak self] in
      guard let self, current == self.generation, let waiting = self.waiting else { return }
      switch self.tap.start(target: waiting.pid, gestures: waiting.gestures) {
      case .started:
        self.waiting = nil
        self.holder = waiting.owner
        self.onChange?(waiting.owner, .taken)
      case let .refused(missing):
        if missing != waiting.missing {
          self.waiting?.missing = missing
          self.onChange?(waiting.owner, .refused(missing: missing))
        }
        self.scheduleRetry()
      }
    }
  }
}

/// The tap in a child process: this executable run with `--key-tap <pid>`. A new process reads the
/// permissions as they are now, where this long-running helper would keep its first answer.
public final class ChildKeyTap: KeyTap, @unchecked Sendable {
  private let executable: URL
  private let queue: DispatchQueue
  private var child: Process?
  private var input: Pipe?
  public var onGesture: ((InputMessage.Gesture) -> Void)?

  /// `queue`: where onGesture is called.
  public init(executable: URL, queue: DispatchQueue = .main) { self.executable = executable; self.queue = queue }

  public func start(target: pid_t, gestures: Bool) -> KeyTapStart {
    stop()
    let process = Process()
    let output = Pipe()
    let input = Pipe()
    process.executableURL = executable
    process.arguments = ["--key-tap", String(target)] + (gestures ? ["--gestures"] : [])
    process.standardOutput = output
    process.standardInput = input
    do { try process.run() } catch { return .refused(missing: "accessibility") }
    // The child answers at once: ok, or the permission it lacks.
    let line = String(data: output.fileHandleForReading.availableLine(timeout: 2), encoding: .utf8)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard line == "ok" else {
      process.terminate()
      return .refused(missing: line.hasPrefix("missing ") ? String(line.dropFirst(8)) : "accessibility")
    }
    child = process
    self.input = input
    // After "ok" each line is a swipe the child took: "gesture " and the gesture as JSON.
    let reader = output.fileHandleForReading
    Thread.detachNewThread { [weak self, queue] in
      while let line = reader.nextLine() {
        guard let text = String(data: line, encoding: .utf8) else { continue }
        guard text.hasPrefix("gesture "),
              let gesture = try? JSONDecoder().decode(InputMessage.Gesture.self, from: Data(text.dropFirst(8).utf8)) else { continue }
        queue.async { [weak self] in
          guard let self, self.child === process else { return }
          self.onGesture?(gesture)
        }
      }
    }
    return .started
  }

  public func stop() {
    // Closing its stdin ends the child; terminate in case it does not notice.
    try? input?.fileHandleForWriting.close()
    child?.terminate()
    child = nil
    input = nil
  }

  public func requestAccess() {
    let process = Process()
    process.executableURL = executable
    process.arguments = ["--key-tap-request"]
    try? process.run()
  }

  /// The child's side: answers on stdout, then keeps the keys until its stdin closes. With
  /// `gestures` it takes the Dock's swipes too and writes each as a line.
  public static func runChild(target: pid_t, gestures: Bool = false) -> Never {
    let out = FileHandle.standardOutput
    guard CGPreflightListenEventAccess() else { out.write(Data("missing inputMonitoring\n".utf8)); exit(1) }
    guard CGPreflightPostEventAccess() else { out.write(Data("missing accessibility\n".utf8)); exit(1) }
    let tap = SessionKeyTap()
    if gestures {
      tap.onGesture = { gesture in
        guard let json = try? JSONEncoder().encode(gesture) else { return }
        out.write(Data("gesture ".utf8) + json + Data("\n".utf8))
      }
    }
    guard tap.start(target: target, gestures: gestures) else { out.write(Data("missing accessibility\n".utf8)); exit(1) }
    out.write(Data("ok\n".utf8))
    // The helper gone or done: stdin closes.
    _ = FileHandle.standardInput.readDataToEndOfFile()
    tap.stop()
    exit(0)
  }

  public static func requestFromChild() -> Never {
    if !CGPreflightListenEventAccess() { CGRequestListenEventAccess() }
    if !CGPreflightPostEventAccess() { CGRequestPostEventAccess() }
    exit(0)
  }
}

extension FileHandle {
  /// The next line, waiting as long as it takes; nil once the other end has closed.
  func nextLine() -> Data? {
    var data = Data()
    var byte: UInt8 = 0
    while Darwin.read(fileDescriptor, &byte, 1) == 1 {
      if byte == 10 { return data }
      data.append(byte)
    }
    return nil
  }

  /// The first line written, or what came before `timeout` seconds passed.
  func availableLine(timeout: TimeInterval) -> Data {
    var data = Data()
    let deadline = Date().addingTimeInterval(timeout)
    let fd = fileDescriptor
    var byte: UInt8 = 0
    while Date() < deadline {
      var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
      guard poll(&poller, 1, Int32(max(1, deadline.timeIntervalSinceNow * 1000))) > 0 else { break }
      guard Darwin.read(fd, &byte, 1) == 1 else { break }
      if byte == 10 { break }
      data.append(byte)
    }
    return data
  }
}

/// The real tap: on its own thread, so a busy loop never times it out and stalls typing.
public final class SessionKeyTap: @unchecked Sendable {
  /// Stamped on the copies handed to the viewer, so the tap lets them through.

  private let lock = NSLock()
  private var target: pid_t = 0
  private var tap: CFMachPort?
  private var loop: CFRunLoop?
  private var thread: Thread?
  /// The tap's thread only.
  private var swipes = DockSwipeReader()
  /// A Dock swipe taken (start's `gestures`); called on the tap's thread.
  public var onGesture: ((InputMessage.Gesture) -> Void)?

  public init() {}

  public func start(target: pid_t, gestures: Bool = false) -> Bool {
    stop()
    lock.withLock { self.target = target }
    let ready = DispatchSemaphore(value: 0)
    var made = false
    let thread = Thread { [self] in
      var mask = CGEventMask(1 << CGEventType.keyDown.rawValue) | CGEventMask(1 << CGEventType.keyUp.rawValue)
      // The Dock's own event types (CGS 29 and 30), which CGEventType has no names for.
      if gestures { mask |= CGEventMask(1) << DockSwipeEvent.gesture | CGEventMask(1) << DockSwipeEvent.dockControl }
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
    if Int64(type.rawValue) == DockSwipeEvent.gesture || Int64(type.rawValue) == DockSwipeEvent.dockControl {
      let target = lock.withLock { self.target }
      guard target != 0, NSWorkspace.shared.frontmostApplication?.processIdentifier == target else {
        return Unmanaged.passUnretained(event)
      }
      let (verdict, gesture) = swipes.handle(event)
      if let gesture { onGesture?(gesture) }
      return verdict
    }
    let source = event.getIntegerValueField(.eventSourceUserData)
    guard type == .keyDown || type == .keyUp, source != RepostedKey.mark, source != RepostedKey.repeatMark else {
      return Unmanaged.passUnretained(event)
    }
    let target = lock.withLock { self.target }
    guard target != 0, NSWorkspace.shared.frontmostApplication?.processIdentifier == target,
          let copy = Self.reposted(event) else { return Unmanaged.passUnretained(event) }
    copy.postToPid(target)
    return nil
  }

  /// The copy handed to the window: marked as ours, and a held key's repeat without the auto-repeat
  /// flag (AppKit drops a flagged key posted to an app) but under RepostedKey.repeatMark instead.
  static func reposted(_ event: CGEvent) -> CGEvent? {
    guard let copy = event.copy() else { return nil }
    let repeating = event.type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) != 0
    if repeating { copy.setIntegerValueField(.keyboardEventAutorepeat, value: 0) }
    copy.setIntegerValueField(.eventSourceUserData, value: repeating ? RepostedKey.repeatMark : RepostedKey.mark)
    return copy
  }
}

private func sessionKeyTapCallback(_: CGEventTapProxy, type: CGEventType, event: CGEvent, info: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  guard let info else { return Unmanaged.passUnretained(event) }
  return Unmanaged<SessionKeyTap>.fromOpaque(info).takeUnretainedValue().handle(type, event)
}
