import CoreGraphics
import StreamProtocol
import Testing
@testable import StreamViewerApp

@Test func aWindowsOutlineLandsWhereItIsOnThePicture() {
  // A 1728×1117 display drawn at half size, letterboxed 20 points from the bottom.
  let display = WindowFrame(x: 0, y: 0, width: 1728, height: 1117)
  let picture = CGRect(x: 0, y: 20, width: 864, height: 558.5)
  let rect = OutlineOverlay.rect(of: WindowFrame(x: 100, y: 50, width: 400, height: 300), display: display, picture: picture)
  #expect(rect == CGRect(x: 50, y: 20 + 558.5 - 25 - 150, width: 200, height: 150))
}

@Test func aSecondDisplaysOriginIsTakenOff() {
  let display = WindowFrame(x: -1440, y: 0, width: 1440, height: 900)
  let picture = CGRect(x: 0, y: 0, width: 1440, height: 900)
  let rect = OutlineOverlay.rect(of: WindowFrame(x: -1400, y: 100, width: 200, height: 100), display: display, picture: picture)
  #expect(rect == CGRect(x: 40, y: 700, width: 200, height: 100))
}
