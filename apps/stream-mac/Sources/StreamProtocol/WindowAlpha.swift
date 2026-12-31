import Compression
import Foundation

/// A popup's opacity travels on the reliable control channel. Bound both the
/// wire payload and the expansion before allocating anything from peer input.
public enum WindowAlpha {
  public static let maxBytes = 24_576

  public static func fits(_ width: Int, _ height: Int) -> Bool {
    width > 0 && height > 0 && width <= 2_097_152 / height
  }

  public static func pack(_ pixels: [UInt8]) -> Data? {
    guard fits(pixels.count, 1) else { return nil }
    var output = [UInt8](repeating: 0, count: maxBytes)
    let count = compression_encode_buffer(&output, maxBytes, pixels, pixels.count, nil, COMPRESSION_LZFSE)
    guard count > 0 else { return nil }
    return Data(output.prefix(count))
  }

  public static func unpack(_ data: Data, width: Int, height: Int) -> [UInt8]? {
    guard fits(width, height), !data.isEmpty, data.count <= maxBytes else { return nil }
    let size = width * height
    // One extra byte distinguishes a complete mask from a truncated decode.
    var output = [UInt8](repeating: 0, count: size + 1)
    let count = compression_decode_buffer(&output, size + 1, Array(data), data.count, nil, COMPRESSION_LZFSE)
    guard count == size else { return nil }
    output.removeLast()
    return output
  }
}
