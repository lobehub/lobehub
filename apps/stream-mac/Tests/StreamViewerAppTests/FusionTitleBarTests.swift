import CoreGraphics
import Testing
@testable import StreamViewerApp

// The remote buttons as macOS 27 reports them: 16-point frames, 20 apart in a plain window and 23
// beside a sidebar (System Settings).
@Test func aPlainTitleBarsButtonsGetThePlainTitleBar() {
  #expect(FusionTitleBar.style(buttons: CGRect(x: 8, y: 8, width: 56, height: 16), scale: 1) == .plain)
}

@Test func lowerButtonsGetATitleBarTallEnoughToHoldThem() {
  // System Settings' end 34 points down: the 40-point title bar holds them.
  #expect(FusionTitleBar.style(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 1) == .compact)
  #expect(FusionTitleBar.style(buttons: CGRect(x: 18, y: 30, width: 62, height: 16), scale: 1) == .unified)
  #expect(FusionTitleBar.style(buttons: CGRect(x: 11, y: 12, width: 62, height: 16), scale: 1) == .plain)
}

@Test func theHeightIsJudgedAtTheLocalSize() {
  // Buttons 26 points down on a window shown at half size are 13 down here.
  #expect(FusionTitleBar.style(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 0.5) == .plain)
}

@Test func eachButtonGoesWhereTheRemoteOneIsSpacedAsItIs() {
  // System Settings: close, minimize and zoom centred 26, 49 and 72 points in, 26 down.
  #expect(FusionTitleBar.centers(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 1)
          == [CGPoint(x: 26, y: 26), CGPoint(x: 49, y: 26), CGPoint(x: 72, y: 26)])
  // A plain window's, 20 apart, on a window shown at half size.
  #expect(FusionTitleBar.centers(buttons: CGRect(x: 8, y: 8, width: 56, height: 16), scale: 0.5)
          == [CGPoint(x: 8, y: 8), CGPoint(x: 18, y: 8), CGPoint(x: 28, y: 8)])
}
