import Foundation

// The viewer's side of the files channel (files/sender.ts): one file at a time, offered as JSON and
// sent in 16 KB binary chunks once accepted, never more than 256 KB ahead of what the other side
// wrote (every DataChannel shares one SCTP association, so a file's queue is in front of the next
// key press). Files dropped together are placed together once each is settled.

extension ViewerFileMessage {
  var json: Data {
    let object: [String: Any] = switch self {
    case let .offer(batch, id, name, size):
      batch.map { ["batch": $0, "id": id, "name": name, "size": size, "t": "offer"] } ?? ["id": id, "name": name, "size": size, "t": "offer"]
    case let .cancel(id): ["id": id, "t": "cancel"]
    case let .reveal(id): ["id": id, "t": "reveal"]
    case let .place(batch, x, y, windowId):
      windowId.map { ["batch": batch, "t": "place", "windowId": $0, "x": x, "y": y] } ?? ["batch": batch, "t": "place", "x": x, "y": y]
    }
    return try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }
}

extension PublisherFileMessage {
  static func parse(_ text: String) -> PublisherFileMessage? {
    guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
          let t = object["t"] as? String else { return nil }
    switch t {
    case "accept": return WireNumber.count(object["id"]).map { .accept(id: $0) }
    case "ack":
      guard let id = WireNumber.count(object["id"]), let received = WireNumber.count(object["received"]) else { return nil }
      return .ack(id: id, received: received)
    case "done":
      guard let id = WireNumber.count(object["id"]), let name = object["name"] as? String else { return nil }
      return .done(id: id, name: name)
    case "placed":
      guard let batch = WireNumber.count(object["batch"]), let dropped = object["dropped"] as? Bool else { return nil }
      return .placed(batch: batch, dropped: dropped, app: object["app"] as? String)
    case "error":
      guard let id = WireNumber.count(object["id"]), let raw = object["code"] as? String, let code = Code(rawValue: raw) else { return nil }
      return .error(id: id, code: code, message: object["message"] as? String ?? "")
    default: return nil
    }
  }
}

public enum FileTransferUpdate: Equatable, Sendable {
  case sending(id: Int, sent: Int, size: Int)
  case done(id: Int, savedAs: String, placedIn: String?)
  /// `reason`: cancelled, ended, folder, unreadable, outdated, or the Mac's error code.
  case failed(id: Int, reason: String, message: String?)
}

public final class FileSender {
  public static let chunkBytes = 16 * 1024
  public static let windowBytes = 256 * 1024

  public var onUpdate: ((FileTransferUpdate) -> Void)?
  private let queue: DispatchQueue
  private let available: () -> Bool
  private let send: (Data, _ binary: Bool) -> Void

  private final class Outgoing {
    let id: Int
    let url: URL
    let batch: Int?
    var handle: FileHandle?
    var size = 0
    var sent = 0
    var acked = 0
    var offered = false
    var accepted = false
    init(id: Int, url: URL, batch: Int?) { self.id = id; self.url = url; self.batch = batch }
  }

  private var pending: [Outgoing] = []
  private var current: Outgoing?
  private var placements: [Int: (x: Double, y: Double, windowId: Int?)] = [:]
  private var arrived: [Int: [(id: Int, savedAs: String)]] = [:]
  private var placing: [Int: [(id: Int, savedAs: String)]] = [:]
  private var lastProgress = Date.distantPast

  /// `available`: false when the streamed Mac runs a version without the files channel.
  public init(queue: DispatchQueue, available: @escaping () -> Bool, send: @escaping (Data, Bool) -> Void) {
    self.queue = queue; self.available = available; self.send = send
  }

  public func add(id: Int, url: URL, batch: Int? = nil) {
    pending.append(Outgoing(id: id, url: url, batch: batch))
    if current == nil { next() }
  }

  /// Drops the batch at this point (0..1) of the picture once each of its files is settled.
  /// `windowId`: a point of that streamed window's picture rather than the selected source's.
  public func place(batch: Int, x: Double, y: Double, windowId: Int? = nil) {
    placements[batch] = (x, y, windowId)
    flushPlacement(batch)
  }

  public func cancel(id: Int) {
    if let index = pending.firstIndex(where: { $0.id == id }) {
      let item = pending.remove(at: index)
      onUpdate?(.failed(id: id, reason: "cancelled", message: nil))
      flushPlacement(item.batch)
    } else if current?.id == id {
      fail("cancelled", nil)
    }
  }

  public func reveal(id: Int) { send(ViewerFileMessage.reveal(id: id).json, false) }

  public func onMessage(_ data: Data, binary: Bool) {
    guard !binary, let message = PublisherFileMessage.parse(String(decoding: data, as: UTF8.self)) else { return }
    if case let .placed(batch, dropped, app) = message {
      guard let files = placing.removeValue(forKey: batch), dropped else { return }
      for file in files { onUpdate?(.done(id: file.id, savedAs: file.savedAs, placedIn: app ?? "")) }
      return
    }
    guard let item = current else { return }
    switch message {
    case let .accept(id) where id == item.id:
      item.accepted = true
      pump()
    case let .ack(id, received) where id == item.id:
      item.acked = received
      pump()
    case let .done(id, name) where id == item.id:
      item.handle?.closeFile()
      if let batch = item.batch { arrived[batch, default: []].append((item.id, name)) }
      onUpdate?(.done(id: item.id, savedAs: name, placedIn: nil))
      finish(item)
    case let .error(id, code, text) where id == item.id:
      // The Mac already dropped the file: nothing left to cancel there.
      item.offered = false
      fail(code.rawValue, text)
    default: break
    }
  }

  /// The session ended: whatever is not sent yet fails.
  public func close() {
    placements = [:]; arrived = [:]; placing = [:]
    for item in pending { onUpdate?(.failed(id: item.id, reason: "ended", message: nil)) }
    pending = []
    if current != nil { fail("ended", nil) }
  }

  // MARK: -

  private func next() {
    guard current == nil, !pending.isEmpty else { return }
    let item = pending.removeFirst()
    current = item
    guard available() else { fail("outdated", nil); return }
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: item.url.path, isDirectory: &isDirectory) else { fail("unreadable", nil); return }
    if isDirectory.boolValue { fail("folder", nil); return }
    guard let handle = try? FileHandle(forReadingFrom: item.url),
          let size = (try? FileManager.default.attributesOfItem(atPath: item.url.path)[.size] as? NSNumber)?.intValue else {
      fail("unreadable", nil)
      return
    }
    item.handle = handle
    item.size = size
    item.offered = true
    send(ViewerFileMessage.offer(batch: item.batch, id: item.id, name: item.url.lastPathComponent, size: size).json, false)
  }

  private func pump() {
    guard let item = current, item.accepted, let handle = item.handle else { return }
    while item.sent < item.size, item.sent - item.acked < Self.windowBytes {
      let chunk = handle.readData(ofLength: min(Self.chunkBytes, item.size - item.sent))
      if chunk.isEmpty { fail("unreadable", "The file changed while sending"); return }
      send(chunk, true)
      item.sent += chunk.count
      if Date().timeIntervalSince(lastProgress) >= 0.1 {
        lastProgress = Date()
        onUpdate?(.sending(id: item.id, sent: item.acked, size: item.size))
      }
    }
  }

  private func fail(_ reason: String, _ message: String?) {
    guard let item = current else { return }
    if item.offered { send(ViewerFileMessage.cancel(id: item.id).json, false) }
    item.handle?.closeFile()
    onUpdate?(.failed(id: item.id, reason: reason, message: message))
    finish(item)
  }

  private func finish(_ item: Outgoing) {
    current = nil
    flushPlacement(item.batch)
    queue.async { [weak self] in self?.next() }
  }

  private func flushPlacement(_ batch: Int?) {
    guard let batch, let point = placements[batch] else { return }
    if current?.batch == batch || pending.contains(where: { $0.batch == batch }) { return }
    placements[batch] = nil
    let files = arrived.removeValue(forKey: batch) ?? []
    guard !files.isEmpty else { return }
    placing[batch] = files
    send(ViewerFileMessage.place(batch: batch, x: point.x, y: point.y, windowId: point.windowId).json, false)
  }
}
