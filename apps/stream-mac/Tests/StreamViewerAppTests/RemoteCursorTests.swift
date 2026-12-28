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

@Test func theCursorIsScaledLikeThePicture() {
  // Shown at half its size: the cursor halves too, hot spot included.
  #expect(RemoteCursorMath.placement(cursor(), shownWidth: 720) == .init(width: 9, height: 18, hotX: 5, hotY: 9))
}

@Test func aHugeCursorIsCappedAndItsHotSpotStaysInside() {
  let placed = RemoteCursorMath.placement(cursor(width: 400, height: 400, hotX: 400, hotY: 400, sourceWidth: 1000), shownWidth: 1000)
  #expect(placed.width == 128 && placed.height == 128)
  #expect(placed.hotX == 127 && placed.hotY == 127)
}

@MainActor
@Test func aShapeSentOnceIsReusedByItsId() {
  let cursors = RemoteCursors()
  #expect(cursors.cursor(for: cursor(png: tinyPNG), shownWidth: 1440) != nil)
  // The host sends the picture only the first time; the id alone brings it back.
  #expect(cursors.cursor(for: cursor(png: nil), shownWidth: 1440) != nil)
  #expect(cursors.cursor(for: cursor(id: "never-seen", png: nil), shownWidth: 1440) == nil)
}
