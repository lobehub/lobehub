import Foundation

/// A message from the peer is untrusted input: it is acted on only once it decodes and passes the
/// same limits the TypeScript schemas enforce.
protocol Validated {
  var isValid: Bool { get }
}

extension String {
  /// Length as JavaScript counts it (UTF-16 code units), so limits match the zod schemas.
  func within(_ max: Int, atLeast min: Int = 0) -> Bool { (min...max).contains(utf16.count) }
}

/// 0..1 of the streamed picture.
func isUnit(_ value: Double) -> Bool { value.isFinite && (0...1).contains(value) }

/// Points of a device body or screen.
func isPoints(_ value: Double, positive: Bool = false) -> Bool {
  value.isFinite && (0...8192).contains(value) && (!positive || value > 0)
}

struct AnyKey: CodingKey {
  let stringValue: String
  var intValue: Int? { nil }
  init(_ string: String) { stringValue = string }
  init?(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

extension StreamProtocol {
  static func parse<T: Decodable & Validated>(_ type: T.Type, _ data: Data) -> T? {
    guard let value = try? JSONDecoder().decode(T.self, from: data), value.isValid else { return nil }
    return value
  }

  public static func encode<T: Encodable>(_ value: T) -> Data {
    // Every message is plain JSON values; encoding cannot fail.
    try! JSONEncoder().encode(value)
  }
}
