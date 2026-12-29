import CoreGraphics
import Foundation
import Testing
@testable import StreamPublisher

@Test func theButtonsAreToldFromTheWindowsTopLeft() {
  let window = CGRect(x: 100, y: 50, width: 800, height: 600)
  #expect(TitleBarButtons.relative(CGRect(x: 120, y: 70, width: 52, height: 14), in: window) == CGRect(x: 20, y: 20, width: 52, height: 14))
  // Buttons outside the window (it is in full screen, they slid away) are not drawn over.
  #expect(TitleBarButtons.relative(CGRect(x: 120, y: 30, width: 52, height: 14), in: window) == nil)
}

@Test func theBadgesBackgroundIsTakenBesideTheButtons() {
  let left = TitleBarButtons.sampleRect(buttons: CGRect(x: 20, y: 26, width: 52, height: 14), windowWidth: 800)
  #expect(left.maxX <= 20 - 6 + 2 && left.minX >= 2 && left.midY == 33)
  // At the very edge: to the right of them.
  let right = TitleBarButtons.sampleRect(buttons: CGRect(x: 2, y: 4, width: 52, height: 14), windowWidth: 800)
  #expect(right.minX >= 54)
}

@Test func theCornersRadiusIsReadAlongTheDiagonal() {
  // A 40×40 point corner at 2× of a window rounded by 12 points: transparent outside the circle.
  let side = 80, radius = 24.0
  var pixels = [UInt8](repeating: 0, count: side * side * 4)
  for y in 0..<side { for x in 0..<side {
    let dx = max(0, radius - Double(x) - 0.5), dy = max(0, radius - Double(y) - 0.5)
    if (dx * dx + dy * dy).squareRoot() <= radius { pixels[(y * side + x) * 4 + 3] = 255 }
  } }
  let provider = CGDataProvider(data: Data(pixels) as CFData)!
  let image = CGImage(width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: side * 4,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                      provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
  let measured = TitleBarButtons.cornerRadius(image, pixelsPerPoint: 2)!
  #expect(abs(measured - 12) < 1)
}

@Test func coloursAreSentAsHex() {
  #expect(TitleBarButtons.hex(red: 1, green: 0.5, blue: 0) == "#ff8000")
}

// Electron's LobeHub puts its buttons at (11, 12); while captured macOS moves them to (8, 8).
@Test func theCapturesDefaultIsTakenForWhereTheAppPutsThemWhenItsKnown() {
  let own = CGRect(x: 11, y: 12, width: 62, height: 16)
  #expect(TitleBarButtons.choose(read: TitleBarButtons.captureDefault, remembered: own) == own)
  #expect(TitleBarButtons.choose(read: TitleBarButtons.captureDefault, remembered: nil) == TitleBarButtons.captureDefault)
  // Read anywhere else, they are where they are.
  #expect(TitleBarButtons.choose(read: CGRect(x: 18, y: 18, width: 62, height: 16), remembered: own) == CGRect(x: 18, y: 18, width: 62, height: 16))
}

@Test func whereAnAppPutsItsButtonsIsRememberedButNeverTheCapturesDefault() throws {
  let defaults = try #require(UserDefaults(suiteName: "TitleBarButtonsTests-\(UUID().uuidString)"))
  let own = CGRect(x: 11, y: 12, width: 62, height: 16)
  TitleBarButtons.remember(own, for: "com.lobehub", defaults: defaults)
  TitleBarButtons.remember(TitleBarButtons.captureDefault, for: "com.lobehub", defaults: defaults)
  #expect(TitleBarButtons.remembered("com.lobehub", defaults: defaults) == own)
  #expect(TitleBarButtons.remembered("com.other", defaults: defaults) == nil)
}
