import Foundation

// clipboard/transfer.ts: JSON control messages, and contents as a JSON `data` header followed by
// exactly `size` bytes in binary messages on the reliable, ordered clipboard channel.

public enum ClipboardMime: String, Sendable { case png = "image/png", text = "text/plain" }

public struct ClipboardContent: Equatable, Sendable {
  public var bytes: Data
  public var mime: ClipboardMime
  public init(bytes: Data, mime: ClipboardMime) { self.bytes = bytes; self.mime = mime }
}

enum Clipboard {
  static let maxBytes = 10 * 1024 * 1024
  /** Small enough for any SCTP peer's maximum message size. */
  static let chunkBytes = 16 * 1024
  static let maxErrorLength = 500
}

enum ClipboardMessage: Equatable {
  case get(id: Int)
  case sync(id: Int, active: Bool, visit: Int)
  case data(id: Int, mime: ClipboardMime, size: Int, visit: Int?)
  case tooLarge(id: Int, visit: Int)
  case ok(id: Int)
  case empty(id: Int)
  case error(id: Int, message: String)

  /// The peer's message, or nil when it does not follow the protocol.
  static func parse(_ text: String) -> ClipboardMessage? {
    guard let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
          let t = object["t"] as? String, let id = WireNumber.count(object["id"]) else { return nil }
    switch t {
    case "get": return .get(id: id)
    case "sync":
      guard let active = object["active"] as? Bool, let visit = WireNumber.count(object["visit"]) else { return nil }
      return .sync(id: id, active: active, visit: visit)
    case "data":
      guard let mime = (object["mime"] as? String).flatMap(ClipboardMime.init), let size = WireNumber.count(object["size"]),
            size <= Clipboard.maxBytes else { return nil }
      if object["visit"] != nil, WireNumber.count(object["visit"]) == nil { return nil }
      return .data(id: id, mime: mime, size: size, visit: WireNumber.count(object["visit"]))
    case "too-large":
      guard let visit = WireNumber.count(object["visit"]) else { return nil }
      return .tooLarge(id: id, visit: visit)
    case "ok": return .ok(id: id)
    case "empty": return .empty(id: id)
    case "error":
      guard let message = object["message"] as? String, message.utf16.count <= Clipboard.maxErrorLength else { return nil }
      return .error(id: id, message: message)
    default: return nil
    }
  }

  var json: Data {
    var object: [String: Any]
    switch self {
    case let .get(id): object = ["id": id, "t": "get"]
    case let .sync(id, active, visit): object = ["active": active, "id": id, "t": "sync", "visit": visit]
    case let .data(id, mime, size, visit):
      object = ["id": id, "mime": mime.rawValue, "size": size, "t": "data"]
      if let visit { object["visit"] = visit }
    case let .tooLarge(id, visit): object = ["id": id, "t": "too-large", "visit": visit]
    case let .ok(id): object = ["id": id, "t": "ok"]
    case let .empty(id): object = ["id": id, "t": "empty"]
    case let .error(id, message): object = ["id": id, "message": message.prefix(utf16: Clipboard.maxErrorLength), "t": "error"]
    }
    return try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  }
}

/// One message on the clipboard channel: text (JSON) or a binary chunk.
public struct ClipboardWire: Equatable, Sendable {
  public var data: Data
  public var binary: Bool
}

/// The channel messages that carry `content` as transfer `id`.
func encodeContent(_ id: Int, _ content: ClipboardContent, visit: Int? = nil) -> [ClipboardWire] {
  var wires = [ClipboardWire(data: ClipboardMessage.data(id: id, mime: content.mime, size: content.bytes.count, visit: visit).json,
                             binary: false)]
  var offset = content.bytes.startIndex
  while offset < content.bytes.endIndex {
    let end = Swift.min(offset + Clipboard.chunkBytes, content.bytes.endIndex)
    wires.append(ClipboardWire(data: content.bytes.subdata(in: offset..<end), binary: true))
    offset = end
  }
  return wires
}

enum ReceivedClipboard: Equatable {
  case message(ClipboardMessage)
  case content(ClipboardContent, id: Int, visit: Int?)
  /// Something the peer sent does not follow the protocol; whatever was in progress is dropped.
  case invalid(String)
}

/// Parses control messages and reassembles contents from their header and chunks; anything
/// malformed is reported and dropped, as the peer's input is never trusted.
struct ClipboardReceiver {
  private var pending: (buffer: Data, size: Int, id: Int, mime: ClipboardMime, visit: Int?)?

  mutating func push(_ data: Data, binary: Bool) -> ReceivedClipboard? {
    guard binary else { return onText(String(decoding: data, as: UTF8.self)) }
    guard var current = pending else { return .invalid("clipboard bytes without a header") }
    guard current.buffer.count + data.count <= current.size else {
      pending = nil
      return .invalid("more clipboard bytes than announced")
    }
    current.buffer.append(data)
    pending = current
    return completeIfDone()
  }

  private mutating func onText(_ text: String) -> ReceivedClipboard? {
    guard let message = ClipboardMessage.parse(text) else { return .invalid("unknown clipboard message") }
    guard case let .data(id, mime, size, visit) = message else { return .message(message) }
    if pending != nil {
      pending = nil
      return .invalid("a clipboard transfer started before the last one ended")
    }
    pending = (Data(capacity: size), size, id, mime, visit)
    return completeIfDone()
  }

  private mutating func completeIfDone() -> ReceivedClipboard? {
    guard let current = pending, current.buffer.count >= current.size else { return nil }
    pending = nil
    return .content(ClipboardContent(bytes: current.buffer, mime: current.mime), id: current.id, visit: current.visit)
  }
}

/// Wire numbers as zod checks them: finite integers, here also non-negative.
enum WireNumber {
  static func count(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double >= 0, double.rounded() == double, double <= 9_007_199_254_740_991 else { return nil }
    return Int(double)
  }

  static func unit(_ value: Any?) -> Double? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    return double.isFinite && (0...1).contains(double) ? double : nil
  }
}
