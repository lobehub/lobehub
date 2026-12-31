import AppKit
import MacMediaFacade
import StreamProtocol

/// What a viewer that streams windows may do to them and their apps on this Mac (protocol
/// Windowing): resize, close, minimize, zoom, launch and quit apps, and fetch an app's icon.
enum WindowControl {
  /// Resizes a window to the viewer's size in points, keeping its top left corner.
  static func resize(_ request: ControlMessage.ResizeWindow) -> Bool {
    var frame = CGRect.zero
    let id = UInt32(request.windowId)
    guard LHWindows.frameOfWindow(id, frame: &frame, title: nil) else { return false }
    return LHWindows.setFrame(ofWindow: id, frame: CGRect(x: frame.minX, y: frame.minY, width: request.width, height: request.height))
  }

  static func perform(_ request: ControlMessage.WindowAction) -> Bool {
    let action = switch request.action {
    case .close: 0
    case .minimize: 1
    case .zoom: 2
    }
    return LHWindows.perform(action, onWindow: UInt32(request.windowId))
  }

  /// ScreenCaptureKit may still report the previous process's windows just after it exits.
  static func runningPIDs(bundleId: String) -> Set<pid_t> {
    Set(NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
      .filter { !$0.isTerminated }.map(\.processIdentifier))
  }

  /// Reopening a running app with no windows delivers the normal macOS reopen event.
  static func launch(bundleId: String, completion: @escaping @Sendable (ControlMessage.Windows.LaunchFailure?) -> Void) {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.bundleURL
    guard let url = [running, NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)]
      .compactMap({ $0 }).first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
      completion(.missing)
      return
    }
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    NSWorkspace.shared.openApplication(at: url, configuration: configuration) { app, error in
      completion(app != nil && error == nil ? nil : .failed)
    }
  }

  static func quit(bundleId: String) {
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleId) { app.terminate() }
  }

  /// The app's icon as a 256-point PNG, base64, for its proxy app on the viewer's Mac. A running
  /// copy's bundle comes first: Launch Services may not know an app run from elsewhere.
  static func icon(bundleId: String) -> String? {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.bundleURL
    guard let url = running ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return nil }
    let icon = NSWorkspace.shared.icon(forFile: url.path)
    let side = 256
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
                                     hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
    else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    icon.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]), png.count <= 380_000 else { return nil }
    return png.base64EncodedString()
  }
}
