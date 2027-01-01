import Darwin
import Foundation

/// The Dock's "Automatically hide and show the Dock". CoreDock is private, and what System Settings
/// calls: the Dock slides in or out at once, without a restart or a permission to ask for. While a
/// full screen app is in front it ignores `set` and reports no error, so read back what was set.
public struct DockAutoHide: Sendable {
  public var get: @Sendable () -> Bool
  public var set: @Sendable (Bool) -> Void
  public init(get: @escaping @Sendable () -> Bool, set: @escaping @Sendable (Bool) -> Void) { self.get = get; self.set = set }

  /// nil on a macOS without these calls.
  public static let system: DockAutoHide? = {
    typealias Get = @convention(c) () -> Bool
    typealias Set = @convention(c) (Bool) -> Void
    guard let services = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY),
          let get = dlsym(services, "CoreDockGetAutoHideEnabled"), let set = dlsym(services, "CoreDockSetAutoHideEnabled") else { return nil }
    let read = unsafeBitCast(get, to: Get.self), write = unsafeBitCast(set, to: Set.self)
    return DockAutoHide(get: { read() }, set: { write($0) })
  }()
}

/// One loan of the Dock: shown from `begin` to `end`, when it hides by itself again. A file says so
/// for as long as it lasts, so a loan nobody ended (its process was killed, the Mac lost power) is
/// settled by whoever opens the file next. The file's lock keeps two processes from lending at once.
public final class DockLoan {
  private let dock: DockAutoHide
  private let file: Int32

  /// `wait`: until another process has ended its loan; otherwise nil while one is under way.
  public init?(file path: String, dock: DockAutoHide, wait: Bool) {
    let file = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
    guard file >= 0 else { return nil }
    guard flock(file, LOCK_EX | (wait ? 0 : LOCK_NB)) == 0 else { close(file); return nil }
    self.file = file
    self.dock = dock
  }

  deinit { close(file) }

  private var owed: Bool { lseek(file, 0, SEEK_END) > 0 }

  /// Shows the Dock. False when it does not hide by itself: nothing to do, nothing to give back.
  public func begin() -> Bool {
    guard owed || dock.get() else { return false }
    // Written down first: dying between the two leaves a note too many, never a changed setting.
    guard owed || (pwrite(file, "1", 1, 0) == 1 && fsync(file) == 0) else { return false }
    show()
    return true
  }

  /// False while the Dock does not listen (a full screen app is in front): to be tried again.
  @discardableResult public func show() -> Bool { apply(hides: false) }

  /// The Dock hides by itself again; nothing when no loan is owed. False while the Dock does not
  /// listen: the loan stays owed, to be ended later.
  @discardableResult public func end() -> Bool {
    guard owed else { return true }
    guard apply(hides: true) else { return false }
    ftruncate(file, 0)
    return true
  }

  private func apply(hides: Bool) -> Bool {
    if dock.get() != hides { dock.set(hides) }
    return dock.get() == hides
  }
}

/// Keeps this Mac's Dock shown while a viewer that asked for it has the desktop, and puts the
/// person's setting back after the last one. A child process holds the loan and ends it when its
/// stdin closes, which also happens when this helper crashes or is killed.
public final class DockKeeper: @unchecked Sendable {
  private let lock = NSLock()
  /// Starts holding; what it returns lets go.
  private let hold: () -> (() -> Void)?
  private var wanting: Set<UUID> = []
  private var release: (() -> Void)?

  public init(hold: @escaping () -> (() -> Void)?) { self.hold = hold }

  /// One viewer's say: whether it wants the Dock shown now.
  public func viewer() -> @Sendable (Bool) -> Void {
    let id = UUID()
    return { [self] wanted in
      lock.withLock {
        if wanted { wanting.insert(id) } else { wanting.remove(id) }
        if wanting.isEmpty {
          release?()
          release = nil
        } else if release == nil {
          release = hold()
        }
      }
    }
  }

  /// Holds in a child of `executable` (run with `--keep-dock <file>`). Should the child itself be
  /// killed, its loan is settled here.
  public static func child(executable: URL, file: String) -> () -> (() -> Void)? {
    {
      let process = Process()
      let input = Pipe()
      process.executableURL = executable
      process.arguments = ["--keep-dock", file]
      process.standardInput = input
      process.standardOutput = FileHandle.nullDevice
      process.terminationHandler = { _ in settle(file: file) }
      do { try process.run() } catch { return nil }
      return { try? input.fileHandleForWriting.close() }
    }
  }

  /// How often a Dock that does not listen is asked again.
  private static let retry: TimeInterval = 0.5

  /// Ends a loan left behind, if any and if nobody holds it now; later, if the Dock does not listen.
  public static func settle(file: String) {
    guard let dock = DockAutoHide.system, !settled(file: file, dock: dock) else { return }
    DispatchQueue.global().asyncAfter(deadline: .now() + retry) { settle(file: file) }
  }

  /// True too when somebody else holds the loan: it is theirs to end. The lock is let go on return,
  /// so a viewer that comes back between two tries takes the loan over.
  private static func settled(file: String, dock: DockAutoHide) -> Bool {
    guard access(file, F_OK) == 0, let loan = DockLoan(file: file, dock: dock, wait: false) else { return true }
    return loan.end()
  }

  /// The child's side.
  public static func runChild(file: String) -> Never {
    let over = DispatchSemaphore(value: 0)
    // Asked to quit (the person logs out): the same as stdin closing.
    signal(SIGTERM, SIG_IGN)
    let asked = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
    asked.setEventHandler { over.signal() }
    asked.resume()
    guard let dock = DockAutoHide.system else { exit(0) }
    var loan = DockLoan(file: file, dock: dock, wait: true)
    guard loan?.begin() == true else { exit(0) }
    Thread.detachNewThread {
      _ = FileHandle.standardInput.readDataToEndOfFile()
      over.signal()
    }
    // Until the Dock listened once: after that, the person may change the setting as they like.
    var ended = false
    while !ended, loan?.show() == false { ended = over.wait(timeout: .now() + retry) == .success }
    if !ended { over.wait() }
    loan?.end()
    loan = nil
    while !settled(file: file, dock: dock) { Thread.sleep(forTimeInterval: retry) }
    exit(0)
  }
}
