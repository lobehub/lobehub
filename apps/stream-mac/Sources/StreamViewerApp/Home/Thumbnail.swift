import AppKit
import CoreImage
import CoreVideo

/// A computer's picture for LobeHub Remote's home page: the stream's last frame, scaled down.
enum Thumbnail {
  private static let context = CIContext(options: [.cacheIntermediates: false])

  /// A JPEG whose longest side is at most `maxSide` pixels; nil when the frame cannot be read.
  static func jpeg(from buffer: CVPixelBuffer, maxSide: CGFloat = 640, quality: Double = 0.7) -> Data? {
    let image = CIImage(cvPixelBuffer: buffer)
    let longest = max(image.extent.width, image.extent.height)
    guard longest > 0 else { return nil }
    let scale = min(1, maxSide / longest)
    let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    let extent = CGRect(x: 0, y: 0, width: (image.extent.width * scale).rounded(), height: (image.extent.height * scale).rounded())
    guard let picture = context.createCGImage(scaled, from: extent) else { return nil }
    return NSBitmapImageRep(cgImage: picture).representation(using: .jpeg, properties: [.compressionFactor: quality])
  }
}
