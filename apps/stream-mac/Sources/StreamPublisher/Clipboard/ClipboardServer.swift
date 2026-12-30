import Foundation
import MacMediaFacade

/// A clipboard the publisher reads and writes: the Mac's own, or a private one in tests.
protocol ClipboardBackend: Sendable {
  func read() throws -> ClipboardContent?
  func write(_ content: ClipboardContent) throws
}

/// A Mac's clipboard as sync uses it (clipboard/sync.ts SyncPasteboard).
protocol SyncPasteboard: Sendable {
  var changeCount: Int { get }
  /// nil when it holds nothing that may be passed on without anyone asking.
  func readSyncable() -> ClipboardContent?
  var readsSilently: Bool { get }
  func writeSynced(_ content: ClipboardContent) throws
}

struct ClipboardFailure: Error, CustomStringConvertible { var description: String }

/// clipboard/backends.ts macClipboard + macSyncPasteboard over a pasteboard (nil: the Mac's clipboard).
public struct MacPasteboard: ClipboardBackend, SyncPasteboard, @unchecked Sendable {
  private let pasteboard: LHPasteboard
  public init(name: String? = nil) { pasteboard = LHPasteboard(name: name) }

  private static func content(_ data: Data?, _ mime: NSString?) -> ClipboardContent? {
    guard let data, let mime = (mime as String?).flatMap(ClipboardMime.init) else { return nil }
    return ClipboardContent(bytes: data, mime: mime)
  }

  public func read() throws -> ClipboardContent? {
    var mime: NSString?
    return Self.content(pasteboard.read(mime: &mime), mime)
  }

  public func write(_ content: ClipboardContent) throws {
    guard pasteboard.write(content.bytes, mime: content.mime.rawValue, currentHostOnly: false) else {
      throw ClipboardFailure(description: "The clipboard did not take these contents.")
    }
  }

  var changeCount: Int { pasteboard.changeCount }
  public var readsSilently: Bool { pasteboard.readsSilently }

  public func readSyncable() -> ClipboardContent? {
    var mime: NSString?
    return Self.content(pasteboard.readSyncable(mime: &mime), mime)
  }

  /// Two Macs of one Apple ID share a Universal Clipboard, which would carry it back to where it was
  /// copied and replace the original there with this plainer version.
  public func writeSynced(_ content: ClipboardContent) throws {
    guard pasteboard.write(content.bytes, mime: content.mime.rawValue, currentHostOnly: true) else {
      throw ClipboardFailure(description: "The clipboard did not take these contents.")
    }
  }
}

/// clipboard/endpoints.ts ClipboardServer: puts what the viewer sends on the clipboard of what is
/// streamed and sends it back when asked; nothing moves on its own unless the viewer switched sync
/// on. Runs on `queue`.
final class ClipboardServer {
  private var receiver = ClipboardReceiver()
  private let backend: () -> ClipboardBackend?
  private let send: (ClipboardWire) -> Void
  /// For a guest: what it sends is put here to be pasted, and nothing copied here goes to it.
  private let writeOnly: Bool
  let sync: PublisherClipboardSync?

  init(backend: @escaping () -> ClipboardBackend?, send: @escaping (ClipboardWire) -> Void, writeOnly: Bool = false,
       sync: PublisherClipboardSync?) {
    self.backend = backend; self.send = send; self.writeOnly = writeOnly; self.sync = sync
  }

  func close() { sync?.close() }

  func onMessage(_ data: Data, binary: Bool) {
    guard let received = receiver.push(data, binary: binary) else { return }
    switch received {
    case .invalid: return
    case let .content(content, id, visit): write(id, content, bySync: visit != nil)
    case let .message(.get(id)) where writeOnly, let .message(.sync(id, _, _)) where writeOnly:
      reply(.error(id: id, message: "The clipboard of this Mac was not shared with you."))
    case let .message(.get(id)): read(id)
    case let .message(.sync(id, active, visit)):
      guard let sync else { return }
      do {
        try sync.setActive(active, visit: visit)
        reply(.ok(id: id))
      } catch {
        reply(.error(id: id, message: "\(error)"))
      }
    case .message: return
    }
  }

  private func currentBackend() throws -> ClipboardBackend {
    guard let current = backend() else { throw ClipboardFailure(description: "Nothing is being streamed yet.") }
    return current
  }

  private func write(_ id: Int, _ content: ClipboardContent, bySync: Bool) {
    do {
      if bySync, let sync { try sync.write(content) } else { try currentBackend().write(content) }
      reply(.ok(id: id))
    } catch {
      reply(.error(id: id, message: "\(error)"))
    }
  }

  private func read(_ id: Int) {
    do {
      guard let content = try currentBackend().read() else {
        reply(.empty(id: id))
        return
      }
      guard content.bytes.count <= Clipboard.maxBytes else {
        throw ClipboardFailure(description: "Clipboard contents over 10 MB cannot be sent.")
      }
      encodeContent(id, content).forEach(send)
    } catch {
      reply(.error(id: id, message: "\(error)"))
    }
  }

  private func reply(_ message: ClipboardMessage) { send(ClipboardWire(data: message.json, binary: false)) }
}

/// clipboard/sync.ts PublisherClipboardSync: while the viewer is in the stream, what is copied here
/// goes to it; what was copied before, or while nobody was in it, stays here. Runs on `queue`.
final class PublisherClipboardSync {
  private static let pollMs = 250
  private let queue: DispatchQueue
  private let allowed: () -> Bool
  private let pasteboard: SyncPasteboard
  private let send: (ClipboardWire) -> Void
  private var seen: Int?
  private var nextId = 1
  private var timer: DispatchSourceTimer?
  private var visit = 0

  init(queue: DispatchQueue, allowed: @escaping () -> Bool, pasteboard: SyncPasteboard, send: @escaping (ClipboardWire) -> Void) {
    self.queue = queue; self.allowed = allowed; self.pasteboard = pasteboard; self.send = send
  }

  func setActive(_ active: Bool, visit: Int) throws {
    guard active else {
      // Something copied right before leaving is what the viewer left with.
      if timer != nil { check() }
      close()
      return
    }
    guard pasteboard.readsSilently else {
      throw ClipboardFailure(description: "macOS does not let LobeHub read the clipboard of the streamed Mac.")
    }
    self.visit = visit
    guard timer == nil else { return }
    seen = pasteboard.changeCount
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + .milliseconds(Self.pollMs), repeating: .milliseconds(Self.pollMs))
    timer.setEventHandler { [weak self] in self?.check() }
    timer.resume()
    self.timer = timer
  }

  /// Puts what the viewer copied on this Mac's clipboard.
  func write(_ content: ClipboardContent) throws {
    guard allowed() else { throw ClipboardFailure(description: "Only the clipboard of a desktop is synced.") }
    try pasteboard.writeSynced(content)
    seen = pasteboard.changeCount
  }

  func close() {
    timer?.cancel()
    timer = nil
  }

  private func check() {
    guard allowed() else {
      seen = pasteboard.changeCount
      return
    }
    let count = pasteboard.changeCount
    guard count != seen else { return }
    seen = count
    guard let content = pasteboard.readSyncable() else { return }
    let id = nextId
    nextId += 1
    if content.bytes.count > Clipboard.maxBytes {
      send(ClipboardWire(data: ClipboardMessage.tooLarge(id: id, visit: visit).json, binary: false))
      return
    }
    encodeContent(id, content, visit: visit).forEach(send)
  }
}
