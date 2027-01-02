import Foundation
import StreamProtocol

/// Why the viewer's clipboard sync could not do its part (clipboard/sync.ts ClipboardSyncFailure).
public enum ClipboardSyncFailure: String, Sendable { case failed, outdated, tooLarge = "too-large" }

/// The streamed Mac did not answer a sync request: it runs a version without clipboard sync.
public struct ClipboardSyncOutdated: Error {}

/// Something that finishes later, once, with success or failure; waiters added after it finished are
/// called at once. All on the owner's queue.
public final class Delivery {
  private var result: Bool?
  private var waiters: [(Bool) -> Void] = []
  public init() {}
  public func settle(_ ok: Bool) {
    guard result == nil else { return }
    result = ok
    let waiting = waiters
    waiters = []
    waiting.forEach { $0(ok) }
  }
  public func wait(_ waiter: @escaping (Bool) -> Void) {
    if let result { waiter(result) } else { waiters.append(waiter) }
  }
}

/// The viewer's end of the clipboard channel (clipboard/endpoints.ts ClipboardClient): sends this
/// Mac's clipboard, fetches the other's, and switches sync. Everything runs on `queue`.
public final class ClipboardClient {
  public var onSynced: ((ClipboardContent?, _ visit: Int) -> Void)?
  private let queue: DispatchQueue
  private let send: (ClipboardWire) -> Void
  private let timeout: TimeInterval
  private var receiver = ClipboardReceiver()
  private var nextId = 1
  private struct Waiting { var done: (Result<ClipboardContent?, Error>) -> Void; var timer: DispatchWorkItem }
  private var waiting: [Int: Waiting] = [:]

  public init(queue: DispatchQueue, timeout: TimeInterval = 60, send: @escaping (ClipboardWire) -> Void) {
    self.queue = queue; self.timeout = timeout; self.send = send
  }

  /// Puts `content` on the clipboard of what is streamed; `done` once it is there.
  public func put(_ content: ClipboardContent, visit: Int? = nil, done: @escaping (Error?) -> Void) {
    guard content.bytes.count <= Clipboard.maxBytes else {
      done(ClipboardFailure(description: "Clipboard contents over 10 MB cannot be sent."))
      return
    }
    let id = take()
    wait(id) { result in if case let .failure(error) = result { done(error) } else { done(nil) } }
    for wire in encodeContent(id, content, visit: visit) { send(wire) }
  }

  /// Asks the streamed Mac to send what is copied there during `visit`, or to stop.
  public func setSync(_ active: Bool, visit: Int, done: @escaping (Error?) -> Void) {
    let id = take()
    wait(id, timeout: active ? 10 : timeout, timeoutError: active ? ClipboardSyncOutdated() : nil) { result in
      if case let .failure(error) = result { done(error) } else { done(nil) }
    }
    send(ClipboardWire(data: ClipboardMessage.sync(id: id, active: active, visit: visit).json, binary: false))
  }

  /// The clipboard of what is streamed; nil when it holds nothing that can be sent.
  public func get(done: @escaping (Result<ClipboardContent?, Error>) -> Void) {
    let id = take()
    wait(id, done)
    send(ClipboardWire(data: ClipboardMessage.get(id: id).json, binary: false))
  }

  public func onMessage(_ data: Data, binary: Bool) {
    guard let received = receiver.push(data, binary: binary) else { return }
    switch received {
    case .invalid: return
    case let .content(content, id, visit):
      if let visit { onSynced?(content, visit) } else { settle(id, .success(content)) }
    case let .message(message):
      switch message {
      case let .ok(id), let .empty(id): settle(id, .success(nil))
      case let .error(id, text): settle(id, .failure(ClipboardFailure(description: text)))
      case let .tooLarge(_, visit): onSynced?(nil, visit)
      default: break
      }
    }
  }

  /// The session ended: whatever is pending fails.
  public func close() {
    for id in Array(waiting.keys) { settle(id, .failure(ClipboardFailure(description: "The stream ended."))) }
  }

  private func take() -> Int { defer { nextId += 1 }; return nextId }

  private func wait(_ id: Int, timeout: TimeInterval? = nil, timeoutError: Error? = nil,
                    _ done: @escaping (Result<ClipboardContent?, Error>) -> Void) {
    let timer = DispatchWorkItem { [weak self] in
      self?.settle(id, .failure(timeoutError ?? ClipboardFailure(description: "The streamed device did not answer.")))
    }
    waiting[id] = Waiting(done: done, timer: timer)
    queue.asyncAfter(deadline: .now() + (timeout ?? self.timeout), execute: timer)
  }

  private func settle(_ id: Int, _ result: Result<ClipboardContent?, Error>) {
    guard let entry = waiting.removeValue(forKey: id) else { return }
    entry.timer.cancel()
    entry.done(result)
  }
}

/// The viewer's half of clipboard sync (clipboard/sync.ts ViewerClipboardSync). Entering the stream
/// brings along what was copied on this Mac; while in it, what is copied there arrives here. Each
/// time in the stream is a numbered visit; only contents of a visit that began here, with nothing
/// newer copied here since, are written.
public final class ViewerClipboardSync {
  /// The delivery under way, for a paste that must not overtake it.
  public private(set) var delivery: Delivery?
  public var onFailed: ((ClipboardSyncFailure, String?) -> Void)?

  private let client: ClipboardClient
  private let pasteboard: SyncPasteboard
  private let readForPaste: () -> ClipboardContent?
  private var active = false
  private var seen: Int?
  private var countOnLeaving: Int?
  private var localCount: Int?
  private var oldestExpected = 1
  private var reported: Set<ClipboardSyncFailure> = []
  private var visit = 0

  init(client: ClipboardClient, pasteboard: SyncPasteboard, readForPaste: @escaping () -> ClipboardContent?) {
    self.client = client; self.pasteboard = pasteboard; self.readForPaste = readForPaste
    client.onSynced = { [weak self] content, visit in self?.receive(content, visit: visit) }
  }

  /// This Mac's own clipboard.
  public convenience init(client: ClipboardClient, pasteboard: MacPasteboard = MacPasteboard()) {
    self.init(client: client, pasteboard: pasteboard, readForPaste: { try? pasteboard.read() })
  }

  /// Whether the viewer is in the stream, with sync switched on.
  public func setActive(_ next: Bool) {
    guard next != active else { return }
    active = next
    if !next {
      countOnLeaving = pasteboard.changeCount
      let left = visit
      client.setSync(false, visit: left) { [weak self] _ in
        guard let self, left == self.visit else { return }
        self.oldestExpected = left + 1
      }
      return
    }
    visit += 1
    if copiedSinceLeaving { oldestExpected = visit }
    client.setSync(true, visit: visit) { [weak self] error in
      guard let error else { return }
      if error is ClipboardSyncOutdated { self?.reportOnce(.outdated) } else { self?.reportOnce(.failed, "\(error)") }
    }
    deliverCopied()
  }

  /// Snapshot at ⌘V, before a dictation tool restores the local clipboard; the returned delivery
  /// puts it on the streamed Mac. nil: nothing to wait for.
  public func preparePaste() -> (() -> Delivery)? {
    guard active else { return nil }
    let count = pasteboard.changeCount
    // A remote ⌘C → ⌘V uses the remote clipboard even before its next sync poll reaches us.
    if count == localCount { return nil }
    guard pasteboard.readsSilently else {
      onFailed?(.failed, "macOS does not let LobeHub read the clipboard of this Mac.")
      return { Self.failed() }
    }
    guard let content = readForPaste() else { return nil }
    guard content.bytes.count <= Clipboard.maxBytes else {
      onFailed?(.tooLarge, nil)
      return { Self.failed() }
    }
    seen = pasteboard.changeCount
    localCount = count
    let at = visit
    return { [weak self] in
      let delivery = Delivery()
      self?.client.put(content, visit: at) { error in
        guard let self else { delivery.settle(error == nil); return }
        if let error {
          self.seen = nil
          if self.localCount == count { self.localCount = nil }
          self.onFailed?(.failed, "\(error)")
        }
        delivery.settle(error == nil)
      }
      return delivery
    }
  }

  /// Something copied on the streamed Mac during `visit`; nil: it was too large to send.
  func receive(_ content: ClipboardContent?, visit received: Int) {
    guard received >= oldestExpected, received <= visit else { return }
    if !active && copiedSinceLeaving { return }
    guard let content else { onFailed?(.tooLarge, nil); return }
    do {
      try pasteboard.writeSynced(content)
      seen = pasteboard.changeCount
      localCount = pasteboard.changeCount
    } catch {
      onFailed?(.failed, "\(error)")
    }
    if !active { countOnLeaving = pasteboard.changeCount }
  }

  private var copiedSinceLeaving: Bool { countOnLeaving != pasteboard.changeCount }

  private func deliverCopied() {
    guard pasteboard.readsSilently else {
      reportOnce(.failed, "macOS does not let LobeHub read the clipboard of this Mac.")
      return
    }
    let count = pasteboard.changeCount
    guard count != seen else { return }
    seen = count
    guard let content = pasteboard.readSyncable() else { return }
    guard content.bytes.count <= Clipboard.maxBytes else { onFailed?(.tooLarge, nil); return }
    localCount = count
    let delivery = Delivery()
    self.delivery = delivery
    client.put(content, visit: visit) { [weak self] error in
      if let self, let error {
        self.seen = nil
        if self.localCount == count { self.localCount = nil }
        self.reportOnce(.failed, "\(error)")
      }
      if self?.delivery === delivery { self?.delivery = nil }
      delivery.settle(error == nil)
    }
  }

  /// Each entry into the stream tries again, so a lasting failure is told once.
  private func reportOnce(_ reason: ClipboardSyncFailure, _ message: String? = nil) {
    guard reported.insert(reason).inserted else { return }
    onFailed?(reason, message)
  }

  private static func failed() -> Delivery {
    let delivery = Delivery()
    delivery.settle(false)
    return delivery
  }
}

/// clipboard/pasteHold.ts: input and clipboard travel on separate channels, so ⌘V right after entering
/// the stream could overtake the clipboard on its way and paste what was there before. A ⌘ shortcut
/// waits for that delivery, and what follows waits behind it to keep its order. A paste snapshots the
/// clipboard and only goes through on success; overlapping pastes are refused. On the owner's queue.
public final class PasteHold {
  public static let maxHold: TimeInterval = 3

  public var onPasteTimeout: (() -> Void)?
  public var onPasteBusy: (() -> Void)?
  private let queue: DispatchQueue
  private let send: (InputMessage) -> Void
  private let delivery: () -> Delivery?
  private let preparePaste: () -> (() -> Delivery)?
  private var metaDown: Set<String> = []
  /// The keys a shortcut is held with on the publisher's system: ⌘ on a Mac, Ctrl on a PC.
  private var shortcutKeys = PasteHold.meta
  private static let meta: Set<String> = ["MetaLeft", "MetaRight"]
  /// A Windows PC pastes with Ctrl+V, and the viewer sends ⌘ there as Ctrl (KeyMapper).
  private static let control: Set<String> = ["ControlLeft", "ControlRight"]
  private var held: [Pending]?
  private var holdGeneration = 0
  private var pastePending = false

  private struct Pending {
    var input: InputMessage
    var paste: Bool
    var prepare: (() -> Delivery)?
    var ready: Delivery?
  }

  public init(queue: DispatchQueue, delivery: @escaping () -> Delivery?, preparePaste: @escaping () -> (() -> Delivery)? = { nil },
              send: @escaping (InputMessage) -> Void) {
    self.queue = queue; self.delivery = delivery; self.preparePaste = preparePaste; self.send = send
  }

  public func push(_ input: InputMessage) {
    let shortcut = isShortcut(input)
    var paste = false
    if shortcut, case let .key(key) = input { paste = key.code == "KeyV" }
    let cancelled = paste && pastePending
    if cancelled { onPasteBusy?() }
    let prepare = paste && !cancelled ? preparePaste() : nil
    let ready = prepare == nil && shortcut ? delivery() : nil
    if paste && !cancelled && (prepare != nil || ready != nil) { pastePending = true }
    if case let .key(key) = input, shortcutKeys.contains(key.code) {
      if key.phase == .down { metaDown.insert(key.code) } else { metaDown.remove(key.code) }
    }
    if cancelled { return }
    pushPrepared(Pending(input: input, paste: paste, prepare: prepare, ready: ready))
  }

  /// The publisher's platform, from its sources (`win32` for a PC; none from a Mac).
  public func setRemotePlatform(_ platform: String?) {
    let keys = platform == "win32" ? Self.control : Self.meta
    guard keys != shortcutKeys else { return }
    shortcutKeys = keys
    metaDown = []
  }

  /// The session ended: what is held goes nowhere.
  public func close() {
    held = nil
    holdGeneration += 1
    metaDown = []
    pastePending = false
  }

  private func pushPrepared(_ pending: Pending) {
    if held != nil { held!.append(pending); return }
    if pending.prepare != nil || pending.ready != nil { hold(pending); return }
    send(pending.input)
  }

  private func isShortcut(_ input: InputMessage) -> Bool {
    guard case let .key(key) = input else { return false }
    return key.phase == .down && !metaDown.isEmpty && !shortcutKeys.contains(key.code)
  }

  private func hold(_ pending: Pending) {
    held = []
    holdGeneration += 1
    let generation = holdGeneration
    var finished = false
    let finish: (Bool, Bool) -> Void = { [weak self] ready, timedOut in
      guard let self, !finished else { return }
      finished = true
      guard self.holdGeneration == generation, let queued = self.held else { return }
      self.held = nil
      if ready || !pending.paste { self.send(pending.input) } else if timedOut { self.onPasteTimeout?() }
      if pending.paste { self.pastePending = false }
      for item in queued { self.pushPrepared(item) }
    }
    queue.asyncAfter(deadline: .now() + Self.maxHold) { finish(false, true) }
    let delivery = pending.prepare?() ?? pending.ready!
    delivery.wait { [queue] ok in queue.async { finish(ok, false) } }
  }
}
