import AppKit
import Testing
@testable import StreamViewerApp

@Test func thePublishersPlatformPicksItsLogo() {
  #expect(PlatformLogo.kind(platform: "win32", known: true) == .windows)
  // Macs that predate the field send none.
  #expect(PlatformLogo.kind(platform: nil, known: true) == .mac)
  #expect(PlatformLogo.kind(platform: "darwin", known: true) == .mac)
  // Nothing until the publisher has said what it is, and nothing for what we have no logo for.
  #expect(PlatformLogo.kind(platform: nil, known: false) == nil)
  #expect(PlatformLogo.kind(platform: "linux", known: true) == nil)
}

@Test func everyLogoDrawsAsATemplate() {
  for kind in PlatformLogo.Kind.allCases {
    let image = PlatformLogo.image(kind)
    #expect(image.isTemplate, "\(kind)")
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 28, pixelsHigh: 28, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(x: 0, y: 0, width: 28, height: 28))
    NSGraphicsContext.restoreGraphicsState()
    var ink = 0
    for x in 0..<28 { for y in 0..<28 where (rep.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.1 { ink += 1 } }
    #expect(ink > 60, "\(kind)")
  }
}
