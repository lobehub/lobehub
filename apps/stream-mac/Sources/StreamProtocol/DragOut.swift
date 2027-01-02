import Foundation

/// Files dragged out of the picture, on the files channel beside the files dropped on it. The viewer
/// asks (pull) when its pointer left the window with the button held; the publisher answers with the
/// files the drag on its side carries (pulled, none when there is no file drag), cancels that drag,
/// then sends each file (pull-file, then its bytes as binary frames: the only binary the publisher
/// sends on this channel) and says when all are sent (pull-done). The viewer acknowledges the bytes it
/// wrote (pull-ack) and the publisher keeps at most `window` bytes ahead.
public enum DragOutMessage: Equatable, Sendable {
  public struct Item: Equatable, Sendable {
    public var name: String
    public var size: Int
    public var folder: Bool
    public init(name: String, size: Int, folder: Bool) { self.name = name; self.size = size; self.folder = folder }
  }

  case pull(id: Int)
  case ack(id: Int, received: Int)
  case cancel(id: Int)
  /// The dragged files and folders, as the drag carries them; their contents follow.
  case pulled(id: Int, items: [Item])
  /// One file, or one folder (no bytes), at `path` under where the drag's items land.
  case file(id: Int, path: String, size: Int, folder: Bool)
  case done(id: Int, copied: Bool, error: String?)

  public static let chunkBytes = 16 * 1024
  public static let window = 256 * 1024
  public static let maxItems = 10_000

  public var id: Int {
    switch self {
    case let .pull(id), let .ack(id, _), let .cancel(id), let .pulled(id, _), let .file(id, _, _, _), let .done(id, _, _): id
    }
  }

  /// A JSON frame of this exchange: its `t` starts with "pull".
  public static func isDragOut(_ data: Data) -> Bool {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = object["t"] as? String else { return false }
    return t.hasPrefix("pull")
  }

  /// One name of a path: no separator, not . or .., no control character.
  public static func isName(_ name: String) -> Bool {
    guard !name.isEmpty, name.utf8.count <= 255, name != ".", name != ".." else { return false }
    return !name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f || $0 == "/" || $0 == ":" }
  }

  /// A relative path of names, which stays inside the folder it is put in.
  public static func isPath(_ path: String) -> Bool {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    return !parts.isEmpty && parts.count <= 64 && parts.allSatisfy(isName)
  }

  public var json: Data {
    let object: [String: Any] = switch self {
    case let .pull(id): ["t": "pull", "id": id]
    case let .ack(id, received): ["t": "pull-ack", "id": id, "received": received]
    case let .cancel(id): ["t": "pull-cancel", "id": id]
    case let .pulled(id, items):
      ["t": "pulled", "id": id, "items": items.map { ["name": $0.name, "size": $0.size, "folder": $0.folder] }]
    case let .file(id, path, size, folder): ["t": "pull-file", "id": id, "path": path, "size": size, "folder": folder]
    case let .done(id, copied, error):
      error.map { ["t": "pull-done", "id": id, "copied": copied, "error": $0] } ?? ["t": "pull-done", "id": id, "copied": copied]
    }
    return (try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys)) ?? Data()
  }

  public static func parse(_ data: Data) -> DragOutMessage? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let t = object["t"] as? String, let id = count(object["id"]), id <= Int(Int32.max) else { return nil }
    switch t {
    case "pull": return .pull(id: id)
    case "pull-ack": return count(object["received"]).map { .ack(id: id, received: $0) }
    case "pull-cancel": return .cancel(id: id)
    case "pulled":
      guard let raw = object["items"] as? [[String: Any]], raw.count <= maxItems else { return nil }
      var items: [Item] = []
      for entry in raw {
        guard let name = entry["name"] as? String, isName(name), let size = count(entry["size"]),
              let folder = entry["folder"] as? Bool else { return nil }
        items.append(.init(name: name, size: size, folder: folder))
      }
      return .pulled(id: id, items: items)
    case "pull-file":
      guard let path = object["path"] as? String, isPath(path), let size = count(object["size"]),
            let folder = object["folder"] as? Bool else { return nil }
      return .file(id: id, path: path, size: folder ? 0 : size, folder: folder)
    case "pull-done":
      guard let copied = object["copied"] as? Bool else { return nil }
      let error = (object["error"] as? String).map { String($0.prefix(512)) }
      return .done(id: id, copied: copied, error: error)
    default: return nil
    }
  }

  /// A count as the wire carries it: a whole, non-negative number, never a JSON true or false.
  private static func count(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let int = number.int64Value
    guard int >= 0, Double(int) == number.doubleValue else { return nil }
    return Int(int)
  }
}
