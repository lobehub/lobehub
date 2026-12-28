import CoreGraphics
import Testing
@testable import StreamViewerApp

// The remote buttons as macOS 27 reports them: 16-point frames 23 apart.
@Test func aPlainTitleBarsButtonsGetThePlainTitleBar() {
  #expect(FusionTitleBar.style(buttons: CGRect(x: 8, y: 8, width: 62, height: 16), scale: 1) == .plain)
}

@Test func aToolbarWindowsLowerButtonsGetTheUnifiedTitleBar() {
  #expect(FusionTitleBar.style(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 1) == .unified)
  #expect(FusionTitleBar.style(buttons: CGRect(x: 11, y: 12, width: 62, height: 16), scale: 1) == .compact)
}

@Test func theHeightIsJudgedAtTheLocalSize() {
  // Buttons 26 points down on a window shown at half size are 13 down here.
  #expect(FusionTitleBar.style(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 0.5) == .plain)
}

@Test func theGroupMovesSoTheCloseButtonsCentresMeet() {
  // Remote close centred 26 from the left; the local one sits 9…23 (centre 16).
  #expect(FusionTitleBar.offset(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 1, localClose: CGRect(x: 9, y: 0, width: 14, height: 14)) == 10)
  #expect(FusionTitleBar.offset(buttons: CGRect(x: 18, y: 18, width: 62, height: 16), scale: 0.5, localClose: CGRect(x: 9, y: 0, width: 14, height: 14)) == -3)
}
