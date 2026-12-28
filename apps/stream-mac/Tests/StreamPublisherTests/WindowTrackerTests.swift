import CoreGraphics
import Testing
@testable import StreamPublisher

private func seen(_ id: UInt32, pid: pid_t = 7, layer: Int = 0, _ frame: CGRect) -> WindowTracker.Seen {
  .init(id: id, pid: pid, layer: layer, frame: frame)
}

private let main = CGRect(x: 100, y: 100, width: 800, height: 600)
private let other = CGRect(x: 1000, y: 100, width: 400, height: 300)

@Test func aNewNormalWindowOfAFollowedAppIsNews() {
  let before = [1: seen(1, main)].mapKeys
  let events = WindowTracker.diff(previous: before, current: [seen(2, CGRect(x: 50, y: 50, width: 500, height: 400)), seen(1, main)],
                                  streamed: [1: main])
  #expect(events == [.opened(seen(2, CGRect(x: 50, y: 50, width: 500, height: 400)), parent: nil)])
}

@Test func aNormalWindowSittingInsideAStreamedOneIsItsChild() {
  // A small window attached on top of the streamed one (a title badge, a toolbar overlay).
  let badge = seen(5, CGRect(x: 112, y: 104, width: 66, height: 20))
  #expect(WindowTracker.diff(previous: [:], current: [badge, seen(1, main)], streamed: [1: main]) == [.opened(badge, parent: 1)])
  // macOS's screen-sharing badge is a window of the app over its traffic lights: the viewer draws
  // its own buttons there instead.
  let sharing = seen(3, CGRect(x: main.minX + 8, y: main.minY + 10, width: 66, height: 20))
  let buttons = CGRect(x: main.minX + 13, y: main.minY + 13, width: 52, height: 14)
  #expect(WindowTracker.diff(previous: [:], current: [sharing, seen(1, main)], streamed: [1: main], buttons: [1: buttons]).isEmpty)
  // Another app's window inside it is not.
  let foreign = seen(6, pid: 8, CGRect(x: 112, y: 104, width: 66, height: 20))
  #expect(WindowTracker.diff(previous: [:], current: [foreign, seen(1, main)], streamed: [1: main]) == [.opened(foreign, parent: nil)])
}

@Test func aMenuBelongsToTheStreamedWindowItOverlapsMost() {
  let menu = seen(9, layer: 101, CGRect(x: 950, y: 150, width: 200, height: 300)) // mostly over "other"
  let events = WindowTracker.diff(previous: [:], current: [menu, seen(1, main), seen(3, other)], streamed: [1: main, 3: other])
  #expect(events == [.opened(menu, parent: 3)])
  // Over none of them: the app's frontmost streamed window.
  let tooltip = seen(10, layer: 3, CGRect(x: 0, y: 900, width: 50, height: 20))
  #expect(WindowTracker.diff(previous: [:], current: [tooltip, seen(3, other), seen(1, main)], streamed: [1: main, 3: other])
    == [.opened(tooltip, parent: 3)])
}

@Test func streamedAndAlreadyKnownWindowsAreNotNewsAndGoneOnesAre() {
  let before = [1: seen(1, main), 4: seen(4, other)].mapKeys
  let events = WindowTracker.diff(previous: before, current: [seen(1, main), seen(5, pid: 7, other)], streamed: [5: other])
  #expect(events == [.closed(4)]) // 5 is streamed already, 1 was known
}

private extension Dictionary where Key == Int, Value == WindowTracker.Seen {
  var mapKeys: [UInt32: WindowTracker.Seen] { Dictionary<UInt32, WindowTracker.Seen>(uniqueKeysWithValues: map { (UInt32($0.key), $0.value) }) }
}
