import CoreGraphics
import Testing
@testable import StreamViewerApp

@Test func theLocalButtonsSitWhereTheRemoteOnesAre() {
  // Chrome's buttons, 20 points in and 26 down, in a window shown at its own size.
  let layout = TrafficLightsLayout.layout(buttons: CGRect(x: 20, y: 26, width: 52, height: 14), scale: 1, height: 700,
                                          buttonSize: CGSize(width: 14, height: 16))
  #expect(layout.buttons.map(\.minX) == [20, 39, 58])
  #expect(layout.buttons.allSatisfy { $0.midY == 700 - 33 })
  // The cover reaches past the badge on every side.
  #expect(layout.cover.minX == 14 && layout.cover.maxX == 78)
  #expect(layout.cover.contains(CGRect(x: 20, y: 700 - 40, width: 52, height: 14)))
}

@Test func theButtonsScaleWithTheWindow() {
  let layout = TrafficLightsLayout.layout(buttons: CGRect(x: 20, y: 26, width: 52, height: 14), scale: 0.5, height: 350,
                                          buttonSize: CGSize(width: 14, height: 16))
  #expect(layout.buttons[0].minX == 10)
  // Shrunk below their own size, they still do not overlap.
  #expect(layout.buttons[1].minX - layout.buttons[0].minX == 16)
}

@Test func theCoverTakesTheTitleBarsColour() {
  #expect(TrafficLightsLayout.color(hex: "#ff8000")?.redComponent == 1)
  #expect(TrafficLightsLayout.color(hex: "nope") == nil)
}
