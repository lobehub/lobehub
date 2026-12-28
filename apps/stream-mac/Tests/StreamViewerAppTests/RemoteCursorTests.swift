import AppKit
import StreamProtocol
import Testing
@testable import StreamViewerApp

private func cursor(id: String = "i-beam", png: String? = nil, width: Double = 18, height: Double = 36, hotX: Double = 9, hotY: Double = 18,
                    sourceWidth: Double = 1440) -> ControlMessage.Cursor {
  .init(height: height, hotX: hotX, hotY: hotY, id: id, png: png, sourceWidth: sourceWidth, width: width)
}

/// A 2×2 PNG, base64: what the host sends the first time it shows a shape.
private let tinyPNG: String = {
  let image = NSImage(size: NSSize(width: 2, height: 2))
  image.lockFocus(); NSColor.black.setFill(); NSRect(x: 0, y: 0, width: 2, height: 2).fill(); image.unlockFocus()
  let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
  return rep.representation(using: .png, properties: [:])!.base64EncodedString()
}()

@Test func theCursorKeepsThisMacsSizeHoweverLargeThePictureIs() {
  // A cursor is a cursor of this Mac: the size it has in points, not the picture's scale (macOS
  // applies this Mac's pointer size setting on top).
  #expect(RemoteCursorMath.placement(cursor()) == .init(width: 18, height: 36, hotX: 9, hotY: 18))
}

@Test func aHugeCursorIsCappedAndItsHotSpotStaysInside() {
  let placed = RemoteCursorMath.placement(cursor(width: 400, height: 400, hotX: 400, hotY: 400, sourceWidth: 1000))
  #expect(placed.width == 128 && placed.height == 128)
  #expect(placed.hotX == 127 && placed.hotY == 127)
}

@MainActor
@Test func aShapeSentOnceIsReusedByItsId() {
  let cursors = RemoteCursors()
  #expect(cursors.cursor(for: cursor(png: tinyPNG)) != nil)
  // The host sends the picture only the first time; the id alone brings it back.
  #expect(cursors.cursor(for: cursor(png: nil)) != nil)
  #expect(cursors.cursor(for: cursor(id: "never-seen", png: nil)) == nil)
}

@MainActor
@Test func aPoppedOutWindowShowsTheOtherMacsCursor() {
  let controller = FusionCursors()
  let view = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  controller.show(cursor(png: tinyPNG), in: [view])
  #expect(view.remoteCursor != nil)
  // A window popped out later starts with the shape already shown.
  let later = RemoteView(frame: .init(x: 0, y: 0, width: 100, height: 100))
  controller.apply(to: later)
  #expect(later.remoteCursor != nil)
}
