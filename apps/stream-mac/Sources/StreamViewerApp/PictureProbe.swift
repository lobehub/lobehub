import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

/// Reads a fusion window's own picture (design "融合窗口"): a keyframe decoded on its own, for the
/// colour of the title bar beside the buttons (the badge macOS draws there is covered with it) and
/// for how round the remote window's corners are (outside them the picture is black). The other
/// Mac cannot take these itself while it records the window.
enum PictureProbe {
  struct Color: Equatable { var red, green, blue: Double }

  /// What the picture says, in remote points; nil fields when it does not say.
  struct Reading {
    var background: Color?
    var cornerRadius: Double?
    /// The picture's colour space, in which `background` is: the video layer shows it in that one.
    var colorSpace: CGColorSpace?

    /// `background` as the video layer shows it.
    var backgroundColor: CGColor? {
      guard let background else { return nil }
      let space = colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!
      return CGColor(colorSpace: space, components: [background.red, background.green, background.blue, 1])
    }
  }

  /// The badge's extent around the remote buttons (from the window's top left, points).
  static func cover(buttons: CGRect) -> CGRect { buttons.insetBy(dx: -4, dy: -3) }

  /// A strip of title bar beside the badge: left of it, or right when it reaches the window's edge.
  static func sampleRect(buttons: CGRect, windowWidth: CGFloat) -> CGRect {
    let badge = cover(buttons: buttons), y = buttons.midY - 2
    if badge.minX >= 10 { return CGRect(x: badge.minX - 8, y: y, width: 4, height: 4) }
    return CGRect(x: min(badge.maxX + 4, windowWidth - 6), y: y, width: 4, height: 4)
  }

  /// The average of `rect` (pixels, top left origin).
  static func average(_ rect: CGRect, pixel: (Int, Int) -> Color) -> Color? {
    let xs = Int(rect.minX.rounded())..<Int(rect.maxX.rounded()), ys = Int(rect.minY.rounded())..<Int(rect.maxY.rounded())
    guard !xs.isEmpty, !ys.isEmpty else { return nil }
    var sum = Color(red: 0, green: 0, blue: 0)
    for y in ys { for x in xs { let c = pixel(x, y); sum.red += c.red; sum.green += c.green; sum.blue += c.blue } }
    let n = Double(xs.count * ys.count)
    return Color(red: sum.red / n, green: sum.green / n, blue: sum.blue / n)
  }

  /// Points of corner radius: along the top left corner's diagonal the picture is black until the
  /// window starts d points in, and a circle of radius r leaves d = r (1 − 1/√2) there. nil when the
  /// corner is not black (a square window) or the picture is too small to tell. `from`: where the
  /// window's top left is in the picture, in pixels (a menu has room around it).
  static func cornerRadius(size: (width: Int, height: Int), pixelsPerPoint: Double, from origin: (x: Int, y: Int) = (0, 0),
                           pixel: (Int, Int) -> Color) -> Double? {
    let limit = min(size.width - origin.x, size.height - origin.y, Int(40 * pixelsPerPoint))
    func lit(_ c: Color) -> Bool { max(c.red, c.green, c.blue) > 0.06 }
    guard limit > 2, !lit(pixel(origin.x, origin.y)) else { return nil }
    for d in 1..<limit where lit(pixel(origin.x + d, origin.y + d)) {
      return (Double(d) / pixelsPerPoint) / (1 - 1 / 2.0.squareRoot())
    }
    return nil
  }

  /// Whether a title bar this colour is a dark window's: the buttons are drawn for that appearance
  /// (Ghostty sets its window's from its theme).
  static func isDark(_ color: Color) -> Bool { 0.2126 * color.red + 0.7152 * color.green + 0.0722 * color.blue < 0.5 }

  /// The radius to clip at for a measured one: the encoded picture blends the window's edge into the
  /// black around it, which reads a little short; a point more hides that fringe.
  static func clipRadius(_ measured: Double) -> Double { (measured + 1).rounded(.up) }

  /// What `buffer` (the whole remote window, `window` points wide) shows around `buttons`.
  static func read(_ buffer: CVPixelBuffer, windowWidth: CGFloat, buttons: CGRect?, inset: CGPoint = .zero) -> Reading {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return Reading() }
    let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
    let row = CVPixelBufferGetBytesPerRow(buffer)
    let bytes = base.assumingMemoryBound(to: UInt8.self)
    // BGRA
    let pixel = { (x: Int, y: Int) -> Color in
      let at = min(max(y, 0), height - 1) * row + min(max(x, 0), width - 1) * 4
      return Color(red: Double(bytes[at + 2]) / 255, green: Double(bytes[at + 1]) / 255, blue: Double(bytes[at]) / 255)
    }
    let scale = Double(width) / max(1, Double(windowWidth))
    let origin = (x: Int((inset.x * scale).rounded()), y: Int((inset.y * scale).rounded()))
    var reading = Reading(cornerRadius: cornerRadius(size: (width, height), pixelsPerPoint: scale, from: origin, pixel: pixel))
    if let attachments = CVBufferCopyAttachments(buffer, .shouldPropagate) {
      reading.colorSpace = CVImageBufferCreateColorSpaceFromAttachments(attachments)?.takeRetainedValue()
    }
    if let buttons {
      let strip = sampleRect(buttons: buttons, windowWidth: windowWidth)
      reading.background = average(CGRect(x: strip.minX * scale, y: strip.minY * scale, width: strip.width * scale, height: strip.height * scale), pixel: pixel)
    }
    return reading
  }

  /// Decodes one keyframe on its own; calls back on any queue, nil when it cannot.
  static func decode(_ sample: CMSampleBuffer, done: @escaping @Sendable (CVPixelBuffer?) -> Void) {
    guard let format = CMSampleBufferGetFormatDescription(sample) else { done(nil); return }
    var session: VTDecompressionSession?
    let attributes = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA] as CFDictionary
    guard VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil,
                                       imageBufferAttributes: attributes, outputCallback: nil, decompressionSessionOut: &session) == noErr,
          let session else { done(nil); return }
    let status = VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil) { status, _, image, _, _ in
      done(status == noErr ? image : nil)
    }
    if status != noErr { done(nil) }
    VTDecompressionSessionWaitForAsynchronousFrames(session)
    VTDecompressionSessionInvalidate(session)
  }
}
