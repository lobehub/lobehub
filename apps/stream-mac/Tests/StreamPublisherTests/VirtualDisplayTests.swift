import CoreGraphics
import Foundation
import MacMediaFacade
import Testing

private func activeDisplays() -> [CGDirectDisplayID] {
  var ids = [CGDirectDisplayID](repeating: 0, count: 16)
  var count: UInt32 = 0
  CGGetActiveDisplayList(16, &ids, &count)
  return Array(ids.prefix(Int(count)))
}

private func eventually(_ seconds: Double = 5, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(50))
  }
}

@Test func aVirtualDisplayComesUpHiDPIAndGoesAwayWhenClosed() async throws {
  let display = try #require(LHVirtualDisplay(width: 1600, height: 1000, name: "LobeHub Stream (test)"))
  let id = display.displayId
  try await eventually { activeDisplays().contains(id) }
  #expect(display.bounds.width == 1600 && display.bounds.height == 1000)
  #expect(display.pixels.width == 3200) // sharp: two pixels a point
  display.close()
  try await eventually { !activeDisplays().contains(id) }
}
