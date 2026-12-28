import AppKit
import Testing
@testable import StreamViewerApp

@Test func svgPathsReadTheirCommandsAndArcs() {
  let rect = SVGPath.parse("M3 5h10a2 2 0 0 1 2 2v6H3z")
  #expect(rect.boundingBoxOfPath.minX == 3)
  #expect(rect.boundingBoxOfPath.maxX == 15)
  #expect(rect.boundingBoxOfPath.minY == 5)
  #expect(rect.boundingBoxOfPath.maxY == 13)
  // A half circle of radius 8 from (4,16) to (20,16) through the top: reaches y = 8.
  let arc = SVGPath.parse("M4 16a8 8 0 0 1 16 0")
  #expect(abs(arc.boundingBoxOfPath.minY - 8) < 0.01)
  #expect(abs(arc.boundingBoxOfPath.maxX - 20) < 0.01)
}

private func pixels(_ image: NSImage, appearance: NSAppearance.Name = .aqua) -> (ink: Int, colored: Int) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 36, pixelsHigh: 36, bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  NSAppearance(named: appearance)!.performAsCurrentDrawingAppearance {
    image.draw(in: NSRect(x: 0, y: 0, width: 36, height: 36))
  }
  NSGraphicsContext.restoreGraphicsState()
  var ink = 0, colored = 0
  for x in 0..<36 { for y in 0..<36 {
    guard let c = rep.colorAt(x: x, y: y), c.alphaComponent > 0.1 else { continue }
    ink += 1
    if c.blueComponent - c.redComponent > 0.3 { colored += 1 }
  } }
  return (ink, colored)
}

@Test func everyGlyphDrawsAndOnlyItsOnStateIsColoured() {
  for glyph in ToolbarGlyph.allCases {
    let off = ToolbarGlyphs.image(glyph, on: false)
    #expect(off.isTemplate, "\(glyph)")
    #expect(pixels(off).ink > 40, "\(glyph)")
    #expect(pixels(off).colored == 0, "\(glyph)")
    let on = ToolbarGlyphs.image(glyph, on: true)
    #expect(!on.isTemplate, "\(glyph)")
    #expect(pixels(on).colored > 30, "\(glyph)")
  }
}

@Test func theFrontWindowCutsThroughTheOneBehindIt() {
  // Where the two screens overlap, the back one's outline does not show through the front one's tint.
  let image = ToolbarGlyphs.image(.window, on: false)
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 24, pixelsHigh: 24, bitsPerSample: 8, samplesPerPixel: 4,
                             hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  image.draw(in: NSRect(x: 0, y: 0, width: 24, height: 24))
  NSGraphicsContext.restoreGraphicsState()
  // (12, 14.2) in the glyph's top-left space: on the back screen's bottom edge, inside the front screen.
  let alpha = rep.colorAt(x: 12, y: 14)?.alphaComponent ?? 1
  #expect(alpha < 0.4)
}
