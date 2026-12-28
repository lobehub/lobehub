import CoreGraphics
import Foundation
import StreamProtocol
import StreamPublisher

/// Where the remote picture sits in the view (aspect fit) and how local pointer and keys become
/// wire input: coordinates as 0..1 of the picture, keys as KeyboardEvent.code.
public struct InputMapper: Sendable {
  public var picture: CGSize
  public var view: CGSize
  /// Where the picture is drawn when the view decides it (a device's screen inside its body).
  public var screen: CGRect?

  public init(picture: CGSize, view: CGSize, screen: CGRect? = nil) { self.picture = picture; self.view = view; self.screen = screen }

  /// The picture's rectangle in view coordinates (origin bottom-left, as AppKit's).
  public var pictureRect: CGRect {
    if let screen { return screen }
    guard picture.width > 0, picture.height > 0, view.width > 0, view.height > 0 else { return .zero }
    let scale = min(view.width / picture.width, view.height / picture.height)
    let size = CGSize(width: picture.width * scale, height: picture.height * scale)
    return CGRect(x: (view.width - size.width) / 2, y: (view.height - size.height) / 2, width: size.width, height: size.height)
  }

  /// A view point (AppKit, bottom-left origin) as 0..1 of the picture with a top-left origin, clamped;
  /// nil outside the picture when `clamp` is false.
  public func normalized(_ point: CGPoint, clamp: Bool = true) -> CGPoint? {
    let rect = pictureRect
    guard rect.width > 0 else { return nil }
    var x = (point.x - rect.minX) / rect.width
    var y = 1 - (point.y - rect.minY) / rect.height
    if !clamp, !(0...1).contains(x) || !(0...1).contains(y) { return nil }
    x = min(1, max(0, x)); y = min(1, max(0, y))
    return CGPoint(x: x, y: y)
  }

  /// KeyboardEvent.code for a macOS virtual key code (the inverse of the publisher's table).
  public static func code(forKeyCode keyCode: UInt16) -> String? { codes[keyCode] }

  private static let codes: [UInt16: String] = Dictionary(KeyCodes.mac.map { ($0.value, $0.key) }, uniquingKeysWith: { a, _ in a })
}
