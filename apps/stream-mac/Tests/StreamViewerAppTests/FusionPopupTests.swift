import AppKit
import StreamLink
import StreamProtocol
import Testing
@testable import StreamViewerApp

@MainActor @Test func noEmptyMenuAppearsWhileWaitingForVideo() async throws {
  _ = NSApplication.shared
  let parent = FusionWindow(windowId: 811, title: "Test")
  let child = FusionWindow(windowId: 812, title: "Menu")
  defer { child.close(); parent.close() }
  parent.follow(.init(x: 100, y: 100, width: 440, height: 300))
  parent.window.orderFront(nil)
  child.attach(to: parent)
  child.follow(.init(x: 430, y: 270, width: 200, height: 100))
  #expect(!child.window.isVisible)
  #expect(child.window.parent == nil)
  // A malformed keyframe cannot be displayed. The main window's placeholder
  // timeout should never order an empty popup in front either.
  child.show(.init(codec: .h264, key: true, timestamp: 0, nalUnits: []))
  try await Task.sleep(for: .milliseconds(1600))
  #expect(!child.window.isVisible)
}

@MainActor @Test func closingAProxyWindowAlsoRetiresPendingMenus() async throws {
  _ = NSApplication.shared
  let path = "/tmp/lh-menu-\(UUID().uuidString).sock"
  var peer: FrameSocket?
  let server = try FrameServer(path: path, queue: .main, admit: { _ in true }) { peer = $0 }
  defer { peer?.close(); server.close() }
  let link = try #require(ViewerLinkClient(socketPath: path))
  defer { link.close() }
  let bundle = "test.menu", device = UUID().uuidString
  defer { UserDefaults.standard.removeObject(forKey: FusionPlacement(deviceId: device, bundleId: bundle).key) }
  let proxy = ProxyAppController(link: link, deviceId: device, bundleId: bundle, relayOnly: false, windows: [])
  defer { withExtendedLifetime(proxy) {} }
  func windows() -> [FusionWindow] {
    NSApp.windows.compactMap { $0.delegate as? FusionWindow }.filter { $0.window.title == device }
  }
  let frame = WindowFrame(x: 100, y: 100, width: 400, height: 200)
  for id in 820...822 {
    let entry = WindowEntry(app: "Test", id: id, title: device, bundleId: bundle)
    link.onControl?(.windowOpened(.init(window: entry, frame: frame, parentId: id == 820 ? nil : id - 1)))
    link.onControl?(.windowFrame(.init(windowId: id, frame: frame)))
  }
  await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
  #expect(windows().count == 3)
  link.onControl?(.windowClosed(.init(windowId: 820)))
  await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
  #expect(windows().isEmpty)
  for window in windows() { window.close() }
}

@MainActor @Test func menuAppearsAfterItsFirstPictureAndDetachesOnClose() async throws {
  _ = NSApplication.shared
  let parent = FusionWindow(windowId: 813, title: "Test")
  let child = FusionWindow(windowId: 814, title: "Menu")
  defer { child.close(); parent.close() }
  child.attach(to: parent)
  // A synthetic 200x100 solid navy H.264 frame (SPS, PPS, IDR from VideoToolbox).
  let units = ["J2QAC6xWKDT+WdA=", "KO48sA==",
               "JbggH94I48b/gsY4mJ01nvtRrVlkbaA4EH9Iqvp6RQmuRsZ1O9FsEbAAA14CfJem+A=="]
  let picture = ViewerLinkVideo(codec: .h264, key: true, timestamp: 0, nalUnits: units.compactMap { Data(base64Encoded: $0) })
  child.show(picture)
  child.follow(.init(x: 430, y: 270, width: 200, height: 100))
  if #available(macOS 14.4, *) {
    for _ in 0..<100 where !child.view.display.isReadyForDisplay { try await Task.sleep(for: .milliseconds(20)) }
    #expect(child.view.display.isReadyForDisplay)
  }
  #expect(!child.window.isVisible)
  parent.follow(.init(x: 100, y: 100, width: 440, height: 300))
  parent.show(picture)
  for _ in 0..<100 where !child.window.isVisible { try await Task.sleep(for: .milliseconds(20)) }
  #expect(child.window.isVisible)
  #expect(child.window.parent === parent.window)
  child.close()
  #expect(!child.window.isVisible)
  #expect(child.window.parent == nil)
}

@MainActor @Test func menuOpacityFollowsTheCroppedVideoAndClearsOnOpaqueFrames() throws {
  _ = NSApplication.shared
  let parent = FusionWindow(windowId: 815, title: "Test")
  let child = FusionWindow(windowId: 816, title: "Menu")
  defer { child.close(); parent.close() }
  child.attach(to: parent)
  child.pictureInsets = NSEdgeInsets(top: 5, left: 5, bottom: 5, right: 5)
  let packed = try #require(WindowAlpha.pack([0, 128, 255, 0]))
  var stream = ControlMessage.WindowStream(windowId: 816, ssrc: 1, codec: .h264, width: 2, height: 2, alpha: packed)
  child.applyAlpha(stream)
  child.view.frame.size = CGSize(width: 110, height: 70)
  child.view.layoutSubtreeIfNeeded()
  let mask = try #require(child.view.display.mask)
  #expect(mask.frame.size == CGSize(width: 120, height: 80))
  let image = try #require(mask.contents as! CGImage?)
  let data = try #require(image.dataProvider?.data) as Data
  #expect([data[3], data[7], data[11], data[15]] == [0, 128, 255, 0])
  stream.alpha = nil
  child.applyAlpha(stream)
  #expect(child.view.display.mask == nil)
}
