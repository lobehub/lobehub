import Darwin
import Foundation

// files/protocol.ts, files/downloads.ts and files/receiver.ts: the viewer offers one file at a time
// as JSON, then sends exactly `size` bytes once it was accepted. A file is hidden under a temporary
// name until it is whole, and never replaces another one.

enum ViewerFileMessage: Equatable {
  case offer(batch: Int?, id: Int, name: String, size: Int)
  case cancel(id: Int)
  case reveal(id: Int)
  /// Drop the saved files of a batch into whatever is at this point (0..1) of the picture, or of that
  /// streamed window's picture.
  case place(batch: Int, x: Double, y: Double, windowId: Int? = nil)

  static func parse(_ text: String) -> ViewerFileMessage? {
    guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
          let t = object["t"] as? String else { return nil }
    switch t {
    case "offer":
      guard let id = WireNumber.count(object["id"]), let name = object["name"] as? String,
            (1...1024).contains(name.utf16.count), let size = WireNumber.count(object["size"]) else { return nil }
      if object["batch"] != nil, WireNumber.count(object["batch"]) == nil { return nil }
      return .offer(batch: WireNumber.count(object["batch"]), id: id, name: name, size: size)
    case "cancel": return WireNumber.count(object["id"]).map { .cancel(id: $0) }
    case "reveal": return WireNumber.count(object["id"]).map { .reveal(id: $0) }
    case "place":
      guard let batch = WireNumber.count(object["batch"]), let x = WireNumber.unit(object["x"]),
            let y = WireNumber.unit(object["y"]) else { return nil }
      if object["windowId"] != nil, WireNumber.count(object["windowId"]).map({ $0 > 0 && $0 <= Int(UInt32.max) }) != true { return nil }
      return .place(batch: batch, x: x, y: y, windowId: WireNumber.count(object["windowId"]))
    default: return nil
    }
  }
}

enum PublisherFileMessage {
  enum Code: String { case downloadsDenied = "downloads_denied", notAllowed = "not_allowed",
                           tooLargeForRelay = "too_large_for_relay", writeFailed = "write_failed" }
  case accept(id: Int)
  case ack(id: Int, received: Int)
  case done(id: Int, name: String)
  case placed(batch: Int, dropped: Bool, app: String?)
  case error(id: Int, code: Code, message: String)

  var json: Data {
    let object: [String: Any] = switch self {
    case let .accept(id): ["id": id, "t": "accept"]
    case let .ack(id, received): ["id": id, "received": received, "t": "ack"]
    case let .done(id, name): ["id": id, "name": name.prefix(utf16: 1024), "t": "done"]
    case let .placed(batch, dropped, app):
      app.map { ["app": $0.prefix(utf16: 256), "batch": batch, "dropped": dropped, "t": "placed"] }
        ?? ["batch": batch, "dropped": dropped, "t": "placed"]
    case let .error(id, code, message): ["code": code.rawValue, "id": id, "message": message.prefix(utf16: 500), "t": "error"]
    }
    return try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }
}

public struct DropOutcome: Equatable, Sendable {
  public var dropped: Bool
  public var app: String?
  public init(dropped: Bool, app: String? = nil) { self.dropped = dropped; self.app = app }
}

enum Downloads {
  private static let maxNameBytes = 240
  private static let maxAttempts = 1000

  /// A name safe to save under: no path separators or control characters, at most 240 bytes.
  static func safeFileName(_ name: String) -> String {
    let flat = String(name.unicodeScalars.map { scalar -> Character in
      scalar == "/" || scalar == ":" || scalar == "\\" || scalar.value < 0x20 || scalar.value == 0x7F ? "_" : Character(scalar)
    }).trimmingCharacters(in: .whitespacesAndNewlines)
    if flat.isEmpty || flat == "." || flat == ".." { return "file" }
    if flat.utf8.count <= maxNameBytes { return flat }
    let ext = (flat as NSString).pathExtension.isEmpty ? "" : "." + String((flat as NSString).pathExtension.prefix(19))
    var stem = (flat as NSString).deletingPathExtension
    while (stem + ext).utf8.count > maxNameBytes { stem.removeLast() }
    return stem + ext
  }

  static func partialPath(in directory: URL) -> URL {
    directory.appendingPathComponent(".lobehub-\(UUID().uuidString.lowercased()).part")
  }

  /// Moves a whole file to its name, as "name 2.ext" when that is taken: an exclusive clone, which
  /// unlike rename() cannot replace a file created meanwhile, and on APFS costs no copy.
  static func keep(_ partial: URL, in directory: URL, untrustedName: String) throws -> URL {
    let name = safeFileName(untrustedName)
    let ext = (name as NSString).pathExtension
    let stem = (name as NSString).deletingPathExtension
    for attempt in 1...maxAttempts {
      let candidate = attempt == 1 ? name : "\(stem) \(attempt)\(ext.isEmpty ? "" : "." + ext)"
      let target = directory.appendingPathComponent(candidate)
      if copyfile(partial.path, target.path, nil, copyfile_flags_t(COPYFILE_ALL | COPYFILE_EXCL | COPYFILE_CLONE)) == 0 {
        try? FileManager.default.removeItem(at: partial)
        return target
      }
      guard errno == EEXIST else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }
    throw POSIXError(.EEXIST)
  }
}

/// files/receiver.ts FileReceiver, on its own serial queue so writes keep the channel's order.
final class FileReceiver: @unchecked Sendable {
  private struct Incoming {
    var batch: Int?
    var handle: FileHandle
    var id: Int
    var name: String
    var partial: URL
    var received: Int
    var size: Int
  }

  private let queue = DispatchQueue(label: "lobehub.stream.files")
  private let directory: URL
  private let allowed: @Sendable () -> Bool
  private let maxBytes: @Sendable () -> Int?
  private let place: (@Sendable ([URL], (x: Double, y: Double), Int?) async -> DropOutcome)?
  private let reveal: @Sendable (URL) -> Void
  private let send: @Sendable (Data) -> Void
  private var current: Incoming?
  private var saved: [Int: URL] = [:]
  private var batches: [Int: [URL]] = [:]
  private var closed = false

  init(directory: URL, allowed: @escaping @Sendable () -> Bool, maxBytes: @escaping @Sendable () -> Int?,
       place: (@Sendable ([URL], (x: Double, y: Double), Int?) async -> DropOutcome)?, reveal: @escaping @Sendable (URL) -> Void,
       send: @escaping @Sendable (Data) -> Void) {
    self.directory = directory; self.allowed = allowed; self.maxBytes = maxBytes; self.place = place
    self.reveal = reveal; self.send = send
  }

  func onMessage(_ data: Data, binary: Bool) {
    queue.async { [self] in
      guard !closed else { return }
      if binary { write(data); return }
      switch ViewerFileMessage.parse(String(decoding: data, as: UTF8.self)) {
      case let .offer(batch, id, name, size): accept(batch: batch, id: id, name: name, size: size)
      case let .cancel(id) where id == current?.id: abandon()
      case let .place(batch, x, y, windowId): placeBatch(batch, x, y, windowId)
      case let .reveal(id) where allowed(): if let file = saved[id] { reveal(file) }
      default: break
      }
    }
  }

  /// Synchronous: the partial file is gone when it returns.
  func close() {
    queue.sync {
      closed = true
      abandon()
    }
  }

  private func accept(batch: Int?, id: Int, name: String, size: Int) {
    abandon()
    guard allowed() else { reply(.error(id: id, code: .notAllowed, message: "")); return }
    if let limit = maxBytes(), size > limit {
      reply(.error(id: id, code: .tooLargeForRelay, message: String(limit)))
      return
    }
    let partial = Downloads.partialPath(in: directory)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      guard FileManager.default.createFile(atPath: partial.path, contents: nil, attributes: [.posixPermissions: 0o600]),
            let handle = FileHandle(forWritingAtPath: partial.path) else {
        throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
      }
      current = Incoming(batch: batch, handle: handle, id: id, name: name, partial: partial, received: 0, size: size)
      reply(.accept(id: id))
      if size == 0 { finish() }
    } catch {
      try? FileManager.default.removeItem(at: partial)
      fail(id, error)
    }
  }

  private func write(_ bytes: Data) {
    // What was on its way when a file failed or was cancelled still arrives.
    guard var incoming = current else { return }
    do {
      guard incoming.received + bytes.count <= incoming.size else {
        throw ClipboardFailure(description: "More bytes than announced")
      }
      try incoming.handle.write(contentsOf: bytes)
      incoming.received += bytes.count
      current = incoming
      reply(.ack(id: incoming.id, received: incoming.received))
      if incoming.received == incoming.size { finish() }
    } catch {
      fail(incoming.id, error)
    }
  }

  private func finish() {
    guard let incoming = current else { return }
    current = nil
    try? incoming.handle.close()
    do {
      let file = try Downloads.keep(incoming.partial, in: directory, untrustedName: incoming.name)
      saved[incoming.id] = file
      if let batch = incoming.batch { batches[batch, default: []].append(file) }
      reply(.done(id: incoming.id, name: file.lastPathComponent))
    } catch {
      try? FileManager.default.removeItem(at: incoming.partial)
      fail(incoming.id, error)
    }
  }

  private func placeBatch(_ batch: Int, _ x: Double, _ y: Double, _ windowId: Int?) {
    let files = batches.removeValue(forKey: batch) ?? []
    // Dropping acts on the Mac's apps as a mouse would, so only for a viewer still at its desktop.
    guard !files.isEmpty, let place, allowed() else {
      reply(.placed(batch: batch, dropped: false, app: nil))
      return
    }
    let send = send
    Task {
      let outcome = await place(files, (x, y), windowId)
      send(PublisherFileMessage.placed(batch: batch, dropped: outcome.dropped, app: outcome.app).json)
    }
  }

  private func fail(_ id: Int, _ error: Error) {
    abandon()
    let code = (error as? POSIXError)?.code
    reply(.error(id: id, code: code == .EPERM || code == .EACCES ? .downloadsDenied : .writeFailed, message: "\(error)"))
  }

  private func abandon() {
    guard let incoming = current else { return }
    current = nil
    try? incoming.handle.close()
    try? FileManager.default.removeItem(at: incoming.partial)
  }

  private func reply(_ message: PublisherFileMessage) {
    if !closed { send(message.json) }
  }
}
