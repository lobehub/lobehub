import CoreGraphics
import StreamProtocol
import Testing
@testable import StreamHelper

/// AppKit drops a key posted to an app with the auto-repeat flag set: a held key's repeats never
/// reached the window, so a held Backspace on a PC deleted once.
@Test func aCaughtRepeatReachesTheWindowWithoutTheFlagAppKitDrops() throws {
  let held = try #require(CGEvent(keyboardEventSource: nil, virtualKey: 51, keyDown: true))
  held.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
  let copy = try #require(SessionKeyTap.reposted(held))
  #expect(copy.getIntegerValueField(.keyboardEventAutorepeat) == 0)
  #expect(copy.getIntegerValueField(.eventSourceUserData) == RepostedKey.repeatMark)

  let first = try #require(CGEvent(keyboardEventSource: nil, virtualKey: 51, keyDown: true))
  #expect(SessionKeyTap.reposted(first)?.getIntegerValueField(.eventSourceUserData) == RepostedKey.mark)
}
