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

  /// The cursor at the size it has in points, whatever the picture's scale: it is this Mac's pointer,
  /// and macOS applies this Mac's pointer size on top.
  public static func placement(_ cursor: ControlMessage.Cursor) -> Placement {
    let factor = min(1, maxPoints / max(1, max(cursor.width, cursor.height)))
    let width = max(1, Int((cursor.width * factor).rounded()))
    let height = max(1, Int((cursor.height * factor).rounded()))
    return Placement(width: width, height: height, hotX: min(width - 1, Int((cursor.hotX * factor).rounded())),
                     hotY: min(height - 1, Int((cursor.hotY * factor).rounded())))
  }
}

/// The shapes seen so far, by id, and the NSCursor for one. Main thread.
public final class RemoteCursors {
  private var images: [String: NSImage] = [:]

  public init() {}

  /// Nil for a shape whose picture never arrived (the arrow stands in).
  public func cursor(for message: ControlMessage.Cursor) -> NSCursor? {
    if let png = message.png, let data = Data(base64Encoded: png), let image = NSImage(data: data) { images[message.id] = image }
    guard let image = images[message.id] else { return nil }
    let placed = RemoteCursorMath.placement(message)
    let sized = NSImage(size: NSSize(width: placed.width, height: placed.height))
    sized.addRepresentations(image.representations)
    return NSCursor(image: sized, hotSpot: NSPoint(x: placed.hotX, y: placed.hotY))
  }
}

/// The other Mac's cursor over its popped-out windows: one pointer for all of them, and a window
/// popped out later starts with the shape shown now. Main thread.
public final class FusionCursors {
  private let cursors = RemoteCursors()
  private var current: NSCursor?

  public init() {}

  public func show(_ message: ControlMessage.Cursor, in views: [RemoteView]) {
    current = cursors.cursor(for: message)
    views.forEach(apply)
  }

  public func apply(to view: RemoteView) { view.remoteCursor = current }
}
