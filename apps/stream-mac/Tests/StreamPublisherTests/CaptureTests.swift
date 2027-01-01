import Foundation
import Testing
@testable import StreamPublisher

private final class Frames: @unchecked Sendable {
  private let lock = NSLock()
  private var frames: [ScreenCapture.Frame] = []
  func add(_ frame: ScreenCapture.Frame) { lock.withLock { frames.append(frame) } }
  var all: [ScreenCapture.Frame] { lock.withLock { frames } }
}

private func eventually(_ seconds: Double, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(20))
  }
}

/// H.264 NAL types of an AVCC access unit.
private func h264Types(_ data: Data) -> [UInt8] {
  var types: [UInt8] = []
  var offset = data.startIndex
  while offset + 4 < data.endIndex {
    let length = data[offset..<offset + 4].reduce(0) { $0 << 8 | Int($1) }
    types.append(data[offset + 4] & 0x1f)
    offset += 4 + length
  }
  return types
}

// Needs Screen Recording for the process running the tests (the terminal); skipped without it.
@Test(.enabled(if: ScreenCapture.hasScreenRecordingAccess, "this process has no Screen Recording permission"))
func theMainDisplayEncodesToKeyframesOnRequest() async throws {
  let frames = Frames()
  let capture = try ScreenCapture(target: .display, width: 1280, height: 800, codec: .h264, bitrate: 6_000_000,
                                  onFrame: { frames.add($0) }, onStopped: { _ in })
  defer { capture.close() }

  try await eventually(5) { frames.all.contains { $0.key } }
  let first = try #require(frames.all.first { $0.key })
  #expect(first.paramSets.count == 2) // SPS, PPS
  #expect(h264Types(first.data).contains(5))
  #expect(first.width == 1280 && first.height == 800)
  #expect(first.encodedUs >= first.captureUs)

  // A still screen produces nothing new: the request alone must bring the next keyframe.
  let before = frames.all.filter(\.key).count
  capture.requestKeyframe()
  try await eventually(3) { frames.all.filter(\.key).count > before }
}

@Test(.enabled(if: ScreenCapture.hasScreenRecordingAccess, "this process has no Screen Recording permission"))
func aClosedCaptureDeliversNothingMore() async throws {
  let frames = Frames()
  let capture = try ScreenCapture(target: .display, width: 640, height: 400, codec: .h265, bitrate: 2_000_000,
                                  onFrame: { frames.add($0) }, onStopped: { _ in })
  try await eventually(5) { !frames.all.isEmpty }
  #expect(frames.all.first?.paramSets.count == 3) // VPS, SPS, PPS
  capture.close()
  let count = frames.all.count
  capture.requestKeyframe()
  try await Task.sleep(for: .milliseconds(300))
  #expect(frames.all.count == count)
}

@Test func aWindowThatDoesNotExistFailsToOpen() {
  #expect(throws: ScreenCapture.Failure.self) {
    _ = try ScreenCapture(target: .window(0xFFFF_FFF0), width: 640, height: 400, codec: .h264, bitrate: 1_000_000,
                          onFrame: { _ in }, onStopped: { _ in })
  }
}
