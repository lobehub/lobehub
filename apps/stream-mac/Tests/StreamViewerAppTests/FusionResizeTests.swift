import AppKit
import StreamLink
import StreamProtocol
import Testing
@testable import StreamViewerApp

@MainActor @Test func lateWindowMetadataDoesNotUndoALocalResize() throws {
  let fusion = FusionWindow(windowId: 710, title: "Resize")
  defer { fusion.close() }
  let original = WindowFrame(x: 100, y: 100, width: 600, height: 400)
  fusion.follow(original)
  var requested: [CGSize] = []
  fusion.onResized = { requested.append($0) }
  let size = CGSize(width: 900, height: 300)
  fusion.window.setFrame(CGRect(origin: fusion.window.frame.origin, size: size), display: true)
  fusion.windowDidEndLiveResize(Notification(name: NSWindow.didEndLiveResizeNotification))
  fusion.follow(original)
  #expect(requested == [size])
  #expect(fusion.window.frame.size == size)
  var sent: InputMessage?
  fusion.onInput = { sent = $0 }
  let event = try #require(NSEvent.mouseEvent(with: .mouseMoved, location: NSPoint(x: 675, y: 75),
                                             modifierFlags: [], timestamp: 0, windowNumber: fusion.window.windowNumber,
                                             context: nil, eventNumber: 0, clickCount: 0, pressure: 0))
  fusion.view.mouseMoved(with: event)
  guard case let .mouseMove(move) = sent else { Issue.record("No pointer report"); return }
  #expect(move.x == 0.75 && move.y == 0.75)
  #expect(sent?.windowId == 710)
}

@MainActor @Test func trafficLightsFollowTheStretchedPictureOnBothAxes() throws {
  let fusion = FusionWindow(windowId: 711, title: "Traffic lights")
  defer { fusion.close() }
  fusion.follow(WindowFrame(x: 100, y: 100, width: 600, height: 400))
  fusion.showButtons(WindowFrame(x: 8, y: 8, width: 56, height: 16))
  fusion.window.setFrame(CGRect(x: 100, y: 100, width: 900, height: 400), display: true)
  fusion.windowDidResize(Notification(name: NSWindow.didResizeNotification))
  let close = try #require(fusion.window.standardWindowButton(.closeButton))
  let center = fusion.view.convert(CGPoint(x: close.bounds.midX, y: close.bounds.midY), from: close)
  #expect(abs(center.x - 24) <= 1)
  #expect(abs(fusion.view.bounds.height - center.y - 16) <= 1)
  let badge = try #require(fusion.view.subviews.compactMap { $0 as? BadgeCover }.first)
  #expect(badge.frame.height == 22)

  // The app picks a different toolbar after the resize. The badge stays in the
  // capture's default position while the real buttons follow the app.
  fusion.follow(.init(windowId: 711, frame: .init(x: 100, y: 100, width: 900, height: 400),
                      buttons: .init(x: 18, y: 18, width: 62, height: 16),
                      badge: .init(x: 8, y: 8, width: 62, height: 16)))
  let zoom = try #require(fusion.window.standardWindowButton(.zoomButton))
  let updated = fusion.view.convert(CGPoint(x: zoom.bounds.midX, y: zoom.bounds.midY), from: zoom)
  #expect(abs(updated.x - 72) <= 1)
  #expect(abs(fusion.view.bounds.height - updated.y - 26) <= 1)
  #expect(badge.frame.minX == 4 && badge.frame.height == 22)
}

@MainActor @Test func reopeningAProxyRestoresItsLocalFrameAcrossWindowIDs() async throws {
  _ = NSApplication.shared
  let path = "/tmp/lh-fusion-\(UUID().uuidString).sock"
  var peer: FrameSocket?
  let server = try FrameServer(path: path, queue: .main, admit: { _ in true }) { peer = $0 }
  defer { peer?.close(); server.close() }
  let link = try #require(ViewerLinkClient(socketPath: path))
  defer { link.close() }
  let device = UUID().uuidString
  let bundle = "test.fusion"
  defer { UserDefaults.standard.removeObject(forKey: FusionPlacement(deviceId: device, bundleId: bundle).key) }
  let proxy = ProxyAppController(link: link, deviceId: device, bundleId: bundle, relayOnly: false, windows: [])
  defer { withExtendedLifetime(proxy) {} }
  func open(_ id: Int) async throws -> FusionWindow {
    let entry = WindowEntry(app: "Test", id: id, title: device, bundleId: bundle)
    let remote = WindowFrame(x: 7000, y: 2000, width: 500, height: 400)
    link.onControl?(.windowOpened(.init(window: entry, frame: remote)))
    link.onControl?(.windowFrame(.init(windowId: id, frame: remote)))
    await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    return try #require(NSApp.windows.compactMap { $0.delegate as? FusionWindow }.first { $0.windowId == id })
  }
  let first = try await open(712)
  let screen = try #require(NSScreen.main?.visibleFrame)
  #expect(abs(first.window.frame.midX - screen.midX) <= 1)
  #expect(abs(first.window.frame.midY - screen.midY) <= 1)
  let placed = CGRect(x: screen.minX + 60, y: screen.minY + 80, width: 620, height: 410)
  first.window.setFrame(placed, display: true)
  link.onControl?(.windowClosed(.init(windowId: 712)))
  let second = try await open(713)
  defer { second.close() }
  #expect(second.window.frame == placed)
}

@MainActor @Test func resizingBackToTheOriginalSizeStillSupersedesTheFirstRequest() {
  let fusion = FusionWindow(windowId: 714, title: "Quick resize")
  defer { fusion.close() }
  let original = WindowFrame(x: 100, y: 100, width: 600, height: 400)
  fusion.follow(original)
  let local = fusion.window.frame
  var requested: [CGSize] = []
  fusion.onResized = { requested.append($0) }
  let larger = CGSize(width: 800, height: 450)
  for size in [larger, local.size] {
    fusion.window.setFrame(CGRect(origin: local.origin, size: size), display: true)
    fusion.windowDidEndLiveResize(Notification(name: NSWindow.didEndLiveResizeNotification))
  }
  #expect(requested == [larger, local.size])
  fusion.follow(WindowFrame(x: 50, y: 40, width: 800, height: 450))
  #expect(fusion.window.frame == local)
  fusion.follow(original)
  #expect(fusion.window.frame == local)
}

@MainActor @Test func aConstrainedRemoteSizeKeepsTheUsersTopLeft() async throws {
  let fusion = FusionWindow(windowId: 715, title: "Constrained")
  defer { fusion.close() }
  fusion.follow(WindowFrame(x: 100, y: 100, width: 600, height: 400))
  let local = fusion.window.frame
  fusion.onResized = { _ in }
  fusion.window.setFrame(CGRect(x: local.minX, y: local.maxY - 300, width: 300, height: 300), display: true)
  fusion.windowDidEndLiveResize(Notification(name: NSWindow.didEndLiveResizeNotification))
  fusion.follow(WindowFrame(x: 7000, y: 2000, width: 500, height: 350))
  try await Task.sleep(for: .seconds(1))
  #expect(fusion.window.frame == CGRect(x: local.minX, y: local.maxY - 350, width: 500, height: 350))
}

@Test func savedWindowsFollowTheirDisplayAndFitWhenItIsUnplugged() throws {
  let suite = "FusionPlacementTests-\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  let placement = FusionPlacement(deviceId: "a", bundleId: "mail", defaults: defaults)
  placement.save(CGRect(x: -1500, y: -100, width: 900, height: 700),
                 relativeTo: CGRect(x: -1600, y: -200, width: 1600, height: 900), display: 7)
  let moved = placement.restoredFrame { id in
    #expect(id == 7)
    return CGRect(x: 1700, y: 0, width: 1600, height: 900)
  }
  #expect(moved == CGRect(x: 1800, y: 100, width: 900, height: 700))
  let smaller = CGRect(x: 0, y: 40, width: 800, height: 600)
  #expect(placement.restoredFrame { _ in smaller } == smaller)
  #expect(FusionPlacement(deviceId: "b", bundleId: "mail", defaults: defaults).restoredFrame { _ in smaller } == nil)
  #expect(FusionPlacement(deviceId: "a", bundleId: "other", defaults: defaults).restoredFrame { _ in smaller } == nil)
}
