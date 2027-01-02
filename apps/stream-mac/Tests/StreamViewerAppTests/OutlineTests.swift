import CoreGraphics
import StreamProtocol
import AppKit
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

@Test func theFrontWindowWeighsMostAndEachOneBelowLess() {
  #expect(OutlineLayout.weight(depth: 0) == 1)
  #expect(OutlineLayout.weight(depth: 1) < OutlineLayout.weight(depth: 0))
  #expect(OutlineLayout.weight(depth: 2) < OutlineLayout.weight(depth: 1))
  #expect(OutlineLayout.weight(depth: 20) == 0.3)
}

@Test func aWindowsHeaderSitsAlongItsTopWhenNothingCoversIt() {
  let rect = CGRect(x: 100, y: 100, width: 400, height: 300)
  #expect(OutlineLayout.header(in: rect, above: [], height: 28, minWidth: 140) == CGRect(x: 100, y: 372, width: 400, height: 28))
}

@Test func aHeaderTakesTheWidestFreePartOfTheTopBesideAWindowAbove() {
  let rect = CGRect(x: 100, y: 100, width: 400, height: 300)
  // A window above covers the left 250 points of its top.
  let above = CGRect(x: 0, y: 300, width: 350, height: 200)
  #expect(OutlineLayout.header(in: rect, above: [above], height: 28, minWidth: 140) == CGRect(x: 350, y: 372, width: 150, height: 28))
}

@Test func aHeaderMovesDownBelowAWindowThatCoversTheWholeTop() {
  let rect = CGRect(x: 100, y: 100, width: 400, height: 300)
  let above = CGRect(x: 0, y: 320, width: 600, height: 200)
  let header = OutlineLayout.header(in: rect, above: [above], height: 28, minWidth: 140, step: 4)
  #expect(header == CGRect(x: 100, y: 292, width: 400, height: 28))
}

@Test func aWindowCoveredAllTheWayDownHasNoHeader() {
  let rect = CGRect(x: 100, y: 100, width: 400, height: 300)
  #expect(OutlineLayout.header(in: rect, above: [rect.insetBy(dx: -10, dy: -10)], height: 28, minWidth: 140) == nil)
}

@Test func aPointGoesToTheFrontmostWindowThatHoldsIt() {
  let front = CGRect(x: 0, y: 0, width: 100, height: 100), back = CGRect(x: 50, y: 50, width: 200, height: 200)
  #expect(OutlineLayout.hit(CGPoint(x: 60, y: 60), in: [front, back]) == 0)
  #expect(OutlineLayout.hit(CGPoint(x: 150, y: 150), in: [front, back]) == 1)
  #expect(OutlineLayout.hit(CGPoint(x: 400, y: 400), in: [front, back]) == nil)
}

private let screen = WindowFrame(x: 0, y: 0, width: 1000, height: 600)
private let whole = CGRect(x: 0, y: 0, width: 1000, height: 600)
// Front first: Ghostty top left, Safari to the right. y is down on the other Mac, up in the view.
private let layered = [
  WindowEntry(app: "Ghostty", id: 1, title: "zsh", bundleId: "com.mitchellh.ghostty", frame: WindowFrame(x: 50, y: 50, width: 300, height: 200)),
  WindowEntry(app: "Safari", id: 2, title: "LobeHub", bundleId: "com.apple.Safari", frame: WindowFrame(x: 500, y: 100, width: 400, height: 400)),
]
private let inGhostty = CGPoint(x: 100, y: 500), inSafari = CGPoint(x: 700, y: 300), onTheDesktop = CGPoint(x: 400, y: 50)

@MainActor @Test func holdingTheChordOutlinesOnlyTheWindowUnderThePointer() {
  let overlay = OutlineOverlay(frame: whole)
  overlay.show(layered, display: screen, picture: whole, mode: .pointer, at: inSafari)
  #expect(overlay.outlined == [2])
  #expect(overlay.subviews.filter { !$0.isHidden }.count == 2) // Safari's name and Pop Out
  overlay.point(at: inGhostty)
  #expect(overlay.outlined == [1])
  overlay.point(at: onTheDesktop)
  #expect(overlay.outlined.isEmpty)
  #expect(overlay.subviews.filter { !$0.isHidden }.isEmpty)
  // Clicks away from Pop Out go on to the picture underneath.
  #expect(overlay.hitTest(inGhostty) == nil)
}

@MainActor @Test func theToolbarsAllWindowsOutlinesEveryWindowAndHoldsTheClicks() {
  let overlay = OutlineOverlay(frame: whole)
  overlay.show(layered, display: screen, picture: whole, mode: .all, at: onTheDesktop)
  #expect(overlay.outlined == [1, 2])
  overlay.point(at: inGhostty)
  #expect(overlay.outlined == [1, 2])
  #expect(overlay.hitTest(inGhostty) === overlay)
}
