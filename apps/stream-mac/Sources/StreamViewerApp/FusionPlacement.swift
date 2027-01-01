import AppKit
import StreamProtocol

/// Window IDs change on relaunch. Remember the last document window in the viewer's
/// coordinates, relative to the usable top left of the display it was on.
struct FusionPlacement {
  let key: String
  private let defaults: UserDefaults

  init(deviceId: String, bundleId: String, defaults: UserDefaults = .standard) {
    key = "LHFusionFrame.\(deviceId.utf8.count).\(deviceId).\(bundleId)"
    self.defaults = defaults
  }

  private struct Saved: Codable {
    let display: UInt32?
    let frame: WindowFrame
  }

  private func number(_ screen: NSScreen) -> UInt32? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
  }

  func save(_ window: NSWindow) {
    guard let screen = window.screen ?? NSScreen.main else { return }
    save(window.frame, relativeTo: screen.visibleFrame, display: number(screen))
  }

  func save(_ frame: CGRect, relativeTo screen: CGRect, display: UInt32?) {
    guard !frame.isEmpty, frame.intersects(screen) else { return }
    let local = WindowFrame(x: frame.minX - screen.minX, y: screen.maxY - frame.maxY, width: frame.width, height: frame.height)
    if let data = try? JSONEncoder().encode(Saved(display: display, frame: local)) {
      defaults.set(data, forKey: key)
    }
  }

  func restoredFrame() -> CGRect? {
    restoredFrame { display in
      (NSScreen.screens.first { number($0) == display } ?? NSScreen.main)?.visibleFrame
    }
  }

  func restoredFrame(screen: (UInt32?) -> CGRect?) -> CGRect? {
    guard let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(Saved.self, from: data),
          let visible = screen(saved.display), saved.frame.width > 0, saved.frame.height > 0 else { return nil }
    return FusionWindow.localFrame(saved.frame, screen: visible)
  }
}
