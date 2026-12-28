import CoreGraphics
import Testing
@testable import StreamViewerApp

private let black = PictureProbe.Color(red: 0, green: 0, blue: 0)
private let grey = PictureProbe.Color(red: 0.93, green: 0.93, blue: 0.93)

/// A picture of a window rounded `radius` points, drawn at `scale` pixels per point.
private func rounded(radius: Double, scale: Double) -> (Int, Int) -> PictureProbe.Color {
  { x, y in
    let r = radius * scale, px = Double(x) + 0.5, py = Double(y) + 0.5
    guard px < r, py < r else { return grey }
    let dx = r - px, dy = r - py
    return dx * dx + dy * dy <= r * r ? grey : black
  }
}

@Test func aMenusCornerIsReadWhereTheMenuStartsInItsPicture() throws {
  // The picture has 75 points of black room around the menu (macOS 27's room for its shadow).
  let menu = rounded(radius: 13, scale: 2)
  let shifted = { (x: Int, y: Int) in x < 150 || y < 150 ? black : menu(x - 150, y - 150) }
  let read = try #require(PictureProbe.cornerRadius(size: (742, 844), pixelsPerPoint: 2, from: (150, 150), pixel: shifted))
  #expect(abs(read - 13) <= 1.5)
}

@Test func theCornerRadiusIsReadOffThePicturesBlackCorner() throws {
  for (radius, scale) in [(26.0, 2.0), (16.0, 2.0), (10.0, 1.0)] {
    let read = try #require(PictureProbe.cornerRadius(size: (400, 300), pixelsPerPoint: scale, pixel: rounded(radius: radius, scale: scale)))
    #expect(abs(read - radius) <= 1.5, "read \(read) for \(radius) at \(scale)x")
  }
}

@Test func aSquareWindowHasNoRadius() {
  #expect(PictureProbe.cornerRadius(size: (400, 300), pixelsPerPoint: 2, pixel: { _, _ in grey }) == nil)
}

@Test func theBackgroundIsTakenLeftOfTheBadge() {
  let strip = PictureProbe.sampleRect(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), windowWidth: 740)
  #expect(strip.maxX <= PictureProbe.cover(buttons: CGRect(x: 18, y: 18, width: 62, height: 16)).minX)
  #expect(strip.minX >= 0)
}

@Test func theBackgroundIsTakenRightOfABadgeAtTheEdge() {
  let buttons = CGRect(x: 6, y: 6, width: 62, height: 16)
  let strip = PictureProbe.sampleRect(buttons: buttons, windowWidth: 740)
  #expect(strip.minX >= PictureProbe.cover(buttons: buttons).maxX)
}

@Test func aDarkTitleBarMakesADarkWindow() {
  // Ghostty with Catppuccin Mocha, and a light window's title bar.
  #expect(PictureProbe.isDark(PictureProbe.Color(red: 0.12, green: 0.12, blue: 0.18)))
  #expect(!PictureProbe.isDark(PictureProbe.Color(red: 0.95, green: 0.95, blue: 0.95)))
}

@Test func theAverageIsOfThePixelsInTheRect() {
  let color = PictureProbe.average(CGRect(x: 0, y: 0, width: 4, height: 2)) { x, _ in x < 2 ? black : PictureProbe.Color(red: 1, green: 1, blue: 1) }
  #expect(color == PictureProbe.Color(red: 0.5, green: 0.5, blue: 0.5))
}
