import AppKit
import MacMediaFacade
import StreamProtocol
import Testing
@testable import StreamPublisher

/// Windows of our own (LobeHubTestWindows) to act on, never the person's.
private final class TestWindows: @unchecked Sendable {
  let process = Process()
  private(set) var ids: [Int] = []

  init(count: Int) throws {
    process.executableURL = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent(".build/debug/LobeHubTestWindows")
    process.arguments = ["--count", "\(count)"]
    let output = Pipe()
    process.standardOutput = output
    process.standardInput = Pipe()
    try process.run()
    let object = try JSONSerialization.jsonObject(with: output.fileHandleForReading.availableData) as? [String: Any]
    ids = ((object?["windows"] as? [[String: Any]]) ?? []).compactMap { $0["id"] as? Int }
  }

  func stop() { process.terminate() }
}

private func frame(_ id: Int) -> CGRect? {
  var frame = CGRect.zero
  return LHWindows.frameOfWindow(UInt32(id), frame: &frame, title: nil) ? frame : nil
}

private func eventually(_ seconds: Double = 5, _ done: () -> Bool) async throws {
  let deadline = Date().addingTimeInterval(seconds)
  while !done() {
    if Date() > deadline { throw CancellationError() }
    try await Task.sleep(for: .milliseconds(50))
  }
}

/// A locked session's accessibility answers with the app where its windows should be.
private var screenLocked: Bool {
  (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
}

@Test(.enabled(if: AXIsProcessTrusted() && !screenLocked, "needs Accessibility and an unlocked screen"))
func aStreamedWindowIsResizedAndClosedThroughAccessibility() async throws {
  let windows = try TestWindows(count: 1)
  defer { windows.stop() }
  let id = try #require(windows.ids.first)
  // The window server can assign an ID before Accessibility exposes the new window.
  try await eventually { frame(id) != nil }
  let before = try #require(frame(id))

  #expect(WindowControl.resize(.init(windowId: id, width: 620, height: 410)))
  try await eventually { frame(id).map { abs($0.width - 620) < 1 && abs($0.height - 410) < 1 } ?? false }
  let after = try #require(frame(id))
  let point = try #require(InputBridge.windowPoint(id: UInt32(id), 0.75, 0.25))
  #expect(point.x == before.minX + 619 * 0.75 && point.y == before.minY + 409 * 0.25)
  #expect(after.minX == before.minX && after.minY == before.minY) // the top left corner stays

  #expect(WindowControl.perform(.init(windowId: id, action: .close)))
  try await eventually { frame(id) == nil }
}

@Test func aRunningAppLaunchServicesDoesNotKnowStillHasAnIcon() async throws {
  // A bundle of our own test windows under a fresh id, started from a temporary folder.
  let dir = FileManager.default.temporaryDirectory.appendingPathComponent("lh-icon-\(UUID().uuidString.prefix(6))")
  let app = dir.appendingPathComponent("Icon Probe.app")
  let id = "com.lobehub.test.icon-probe-\(UUID().uuidString.prefix(6).lowercased())"
  try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: dir) }
  try FileManager.default.copyItem(at: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent(".build/debug/LobeHubTestWindows"), to: app.appendingPathComponent("Contents/MacOS/Icon Probe"))
  (["CFBundleExecutable": "Icon Probe", "CFBundleIdentifier": id, "CFBundlePackageType": "APPL"] as NSDictionary)
    .write(to: app.appendingPathComponent("Contents/Info.plist"), atomically: true)
  let process = Process()
  process.executableURL = app.appendingPathComponent("Contents/MacOS/Icon Probe")
  process.arguments = ["--count", "1"]
  process.standardInput = Pipe()
  process.standardOutput = Pipe()
  try process.run()
  defer { process.terminate() }
  try await eventually { !NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty }
  #expect(WindowControl.icon(bundleId: id) != nil)
}

@Test func anAppsIconComesAsASmallPng() throws {
  let png = try #require(WindowControl.icon(bundleId: "com.apple.finder"))
  let data = try #require(Data(base64Encoded: png))
  #expect(data.count < 524_288)
  #expect(NSImage(data: data)?.size.width == 256)
  #expect(WindowControl.icon(bundleId: "com.lobehub.not-installed") == nil)
}

@Test(.enabled(if: ScreenCapture.hasScreenRecordingAccess && AXIsProcessTrusted() && !screenLocked,
               "needs Screen Recording, Accessibility and an unlocked screen"))
func aWindowCaptureChangesFormatAndKeepsSendingFrames() async throws {
  final class Received: @unchecked Sendable {
    private let lock = NSLock()
    private var frames: [ScreenCapture.Frame] = []
    func add(_ frame: ScreenCapture.Frame) { lock.withLock { frames.append(frame) } }
    var all: [ScreenCapture.Frame] { lock.withLock { frames } }
  }
  let windows = try TestWindows(count: 1)
  defer { windows.stop() }
  let id = try #require(windows.ids.first)
  let received = Received()
  let capture = try ScreenCapture(target: .window(UInt32(id)), width: 480, height: 328, codec: .h265,
                                  bitrate: 2_000_000, onFrame: { received.add($0) }, onStopped: { _ in })
  defer { capture.close() }
  try await eventually { received.all.contains { $0.key } }
  for (width, height) in [(720, 400), (420, 600)] {
    #expect(WindowControl.resize(.init(windowId: id, width: Double(width), height: Double(height))))
    let applied = await withCheckedContinuation { result in
      capture.resizeWindow(.init(width: width, height: height)) { result.resume(returning: $0) }
    }
    #expect(applied)
    try await eventually { received.all.filter { $0.width == width && $0.height == height }.count >= 3 }
    let first = try #require(received.all.first { $0.width == width && $0.height == height })
    #expect(first.key && !first.paramSets.isEmpty)
  }
}
