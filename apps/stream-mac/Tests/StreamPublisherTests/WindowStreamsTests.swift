import Testing
@testable import StreamPublisher

@Test func theFocusedWindowGetsTheLargestShareAndTheRestSplitWhatIsLeft() {
  let none = WindowStreams.allocate(total: 10_000_000, windows: [], focused: nil)
  #expect(none.main == 10_000_000)
  let focused = WindowStreams.allocate(total: 10_000_000, windows: [1, 2], focused: 2)
  #expect(focused.windows[2]! > focused.windows[1]! && focused.windows[2]! > focused.main)
  #expect(abs(focused.main + focused.windows.values.reduce(0, +) - 10_000_000) <= 3)
  // Nothing focused: the selected source leads.
  let unfocused = WindowStreams.allocate(total: 10_000_000, windows: [1, 2], focused: nil)
  #expect(unfocused.main > unfocused.windows[1]! && unfocused.windows[1] == unfocused.windows[2])
}
