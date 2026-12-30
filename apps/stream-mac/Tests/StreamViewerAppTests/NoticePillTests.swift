import AppKit
import Testing
@testable import StreamViewerApp

/// The notice about someone at the other Mac sat over the picture and took the clicks under it.
@MainActor
@Test func aNoticeNeverTakesTheClicksUnderIt() {
  let view = NSView(frame: .init(x: 0, y: 0, width: 400, height: 300))
  let pill = NoticePill()
  pill.frame = .init(x: 10, y: 10, width: 300, height: 30)
  view.addSubview(pill)
  pill.show("Someone is using that Mac")
  #expect(view.hitTest(NSPoint(x: 50, y: 20)) === view)
}
