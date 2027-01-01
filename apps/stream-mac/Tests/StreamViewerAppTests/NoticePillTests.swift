import AppKit
import Testing
@testable import StreamViewerApp

/// The notice about the other Mac sat over the picture and took the clicks under it.
@MainActor
@Test func aNoticeNeverTakesTheClicksUnderIt() {
  let view = NSView(frame: .init(x: 0, y: 0, width: 400, height: 300))
  let pill = NoticePill()
  pill.frame = .init(x: 10, y: 10, width: 300, height: 30)
  view.addSubview(pill)
  pill.show("That Mac is locked")
  #expect(view.hitTest(NSPoint(x: 50, y: 20)) === view)
}
