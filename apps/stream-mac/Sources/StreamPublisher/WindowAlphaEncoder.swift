import Accelerate
import CoreVideo
import Foundation
import StreamProtocol

/// Split a premultiplied ScreenCaptureKit popup before VideoToolbox discards
/// alpha. The input is read on the serial capture queue, output on VT's queue.
final class WindowAlphaEncoder: @unchecked Sendable {
  private var previous: [UInt8] = []
  private var packed: Data?
  private let lock = NSLock()
  private var pending: [(time: Int64, alpha: Data)] = []

  func split(_ source: CVPixelBuffer, into opaque: CVPixelBuffer, captureUs: Double) -> Bool {
    let w = CVPixelBufferGetWidth(source), h = CVPixelBufferGetHeight(source)
    guard WindowAlpha.fits(w, h), CVPixelBufferGetPixelFormatType(source) == kCVPixelFormatType_32BGRA,
          CVPixelBufferGetPixelFormatType(opaque) == kCVPixelFormatType_32BGRA,
          CVPixelBufferGetWidth(opaque) == w, CVPixelBufferGetHeight(opaque) == h,
          CVPixelBufferLockBaseAddress(source, .readOnly) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(source, .readOnly) }
    let width = vImagePixelCount(w), height = vImagePixelCount(h)
    var input = vImage_Buffer(data: CVPixelBufferGetBaseAddress(source), height: height, width: width,
                              rowBytes: CVPixelBufferGetBytesPerRow(source))
    var pixels = [UInt8](repeating: 0, count: w * h)
    let result = pixels.withUnsafeMutableBytes { bytes in
      var alpha = vImage_Buffer(data: bytes.baseAddress, height: height, width: width, rowBytes: w)
      return vImageExtractChannel_ARGB8888(&input, &alpha, 3, 0)
    }
    guard result == kvImageNoError else { return false }
    if previous != pixels {
      previous = pixels
      packed = pixels.allSatisfy { $0 == 255 } ? nil : WindowAlpha.pack(pixels)
    }
    guard let packed, CVPixelBufferLockBaseAddress(opaque, []) == kCVReturnSuccess else { return false }
    defer { CVPixelBufferUnlockBaseAddress(opaque, []) }
    var output = vImage_Buffer(data: CVPixelBufferGetBaseAddress(opaque), height: height, width: width,
                               rowBytes: CVPixelBufferGetBytesPerRow(opaque))
    // BGRA has the same alpha position as RGBA.
    var destination = output
    guard vImageUnpremultiplyData_RGBA8888(&input, &output, 0) == kvImageNoError,
          vImageOverwriteChannelsWithScalar_ARGB8888(255, &output, &destination, 1, 0) == kvImageNoError else { return false }
    lock.withLock {
      // VideoToolbox may drop inputs. Keep a bounded history for in-flight pictures.
      if pending.count >= 8 { pending.removeFirst() }
      pending.append((Int64(captureUs), packed))
    }
    return true
  }

  func take(captureUs: Int64) -> Data? {
    lock.withLock {
      defer { pending.removeAll { $0.time <= captureUs } }
      return pending.first { $0.time == captureUs }?.alpha
    }
  }
}
