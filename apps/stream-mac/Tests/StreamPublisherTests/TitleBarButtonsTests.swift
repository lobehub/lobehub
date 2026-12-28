import CoreGraphics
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

@Test func coloursAreSentAsHex() {
  #expect(TitleBarButtons.hex(red: 1, green: 0.5, blue: 0) == "#ff8000")
}
