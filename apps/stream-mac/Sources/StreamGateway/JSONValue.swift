import Foundation

/// Any JSON value: stream signal payloads (SDP, candidates, reject reasons) pass through as-is.
public enum JSONValue: Codable, Equatable, Sendable {
  case string(String)
  case number(Double)
  case bool(Bool)
  case null
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let v = try? c.decode(Bool.self) { self = .bool(v) }
    else if let v = try? c.decode(Double.self) { self = .number(v) }
    else if let v = try? c.decode(String.self) { self = .string(v) }
    else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
    else { self = .object(try c.decode([String: JSONValue].self)) }
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case let .string(v): try c.encode(v)
    case let .number(v): try c.encode(v)
    case let .bool(v): try c.encode(v)
    case .null: try c.encodeNil()
    case let .array(v): try c.encode(v)
    case let .object(v): try c.encode(v)
    }
  }

  public subscript(key: String) -> JSONValue? {
    if case let .object(object) = self { return object[key] }
    return nil
  }

  public var string: String? {
    if case let .string(value) = self { return value }
    return nil
  }
}
