import AppKit
import StreamProtocol

/// The other Mac's cursor drawn here: the host leaves its own cursor out of the picture and sends
/// each shape (PNG and hot spot) once, then only its id (the Electron viewer's remoteCursor.ts).
public enum RemoteCursorMath {
  public struct Placement: Equatable, Sendable {
    public var width, height, hotX, hotY: Int
  }

  /// Larger cursors are capped, as Chromium caps them; the hot spot stays inside the image.
  static let maxPoints = 128.0

  /// The cursor at the picture's scale: `shownWidth` points across what is `sourceWidth` points there.
  public static func placement(_ cursor: ControlMessage.Cursor, shownWidth: CGFloat) -> Placement {
    let scale = Double(shownWidth) / max(1, cursor.sourceWidth)
    let fit = min(1, maxPoints / (max(cursor.width, cursor.height) * scale))
    let factor = scale * fit
    let width = max(1, Int((cursor.width * factor).rounded()))
    let height = max(1, Int((cursor.height * factor).rounded()))
    return Placement(width: width, height: height, hotX: min(width - 1, Int((cursor.hotX * factor).rounded())),
                     hotY: min(height - 1, Int((cursor.hotY * factor).rounded())))
  }
}

/// The shapes seen so far, by id, and the NSCursor for one at the current picture size. Main thread.
public final class RemoteCursors {
  private var images: [String: NSImage] = [:]

  public init() {}

  /// Nil for a shape whose picture never arrived (the arrow stands in).
  public func cursor(for message: ControlMessage.Cursor, shownWidth: CGFloat) -> NSCursor? {
    if let png = message.png, let data = Data(base64Encoded: png), let image = NSImage(data: data) { images[message.id] = image }
    guard let image = images[message.id], shownWidth > 0 else { return nil }
    let placed = RemoteCursorMath.placement(message, shownWidth: shownWidth)
    let sized = NSImage(size: NSSize(width: placed.width, height: placed.height))
    sized.addRepresentations(image.representations)
    return NSCursor(image: sized, hotSpot: NSPoint(x: placed.hotX, y: placed.hotY))
  }
}
