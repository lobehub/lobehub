import AppKit
import CoreGraphics
import Foundation
import MacMediaFacade
import os
import ScreenCaptureKit
import StreamProtocol

/// A streamed window's close, minimize and zoom buttons, for the viewer to draw its own over: macOS
/// shows a screen-sharing badge in their place while the window is captured.
enum TitleBarButtons {
  static let log = Logger(subsystem: "com.lobehub.stream", category: "window-buttons")

  /// Where they are from the window's top left, in points; nil when it has none, or they are not
  /// inside it.
  static func find(windowId: UInt32, frame: CGRect) -> CGRect? {
    var buttons = CGRect.zero
    guard LHWindows.buttons(ofWindow: windowId, frame: &buttons) else { return nil }
    return relative(buttons, in: frame)
  }

  /// Where macOS puts a plain window's buttons, and where it moves a window's to while the window
  /// is captured: an app that places its own (Electron's trafficLightPosition) has them there from
  /// the capture's start until it lays its title bar out again, after the capture too.
  static let captureDefault = CGRect(x: 8, y: 8, width: 62, height: 16)

  /// The buttons to tell the viewer about: what was read, unless that is the capture's default
  /// while the app is known to place them elsewhere.
  static func choose(read: CGRect?, remembered: CGRect?) -> CGRect? {
    guard let read else { return nil }
    if read == captureDefault, let remembered { return remembered }
    return read
  }

  /// Where each app was last seen to put its buttons (away from the capture's default), kept across
  /// launches: a window captured before keeps the default until its app lays it out again.
  static func remembered(_ bundleId: String?, defaults: UserDefaults = .standard) -> CGRect? {
    guard let bundleId, let values = (defaults.dictionary(forKey: memoryKey)?[bundleId] as? [Double]), values.count == 4 else { return nil }
    return CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
  }

  static func remember(_ buttons: CGRect?, for bundleId: String?, defaults: UserDefaults = .standard) {
    guard let bundleId, let buttons, buttons != captureDefault else { return }
    var all = defaults.dictionary(forKey: memoryKey) ?? [:]
    all[bundleId] = [buttons.minX, buttons.minY, buttons.width, buttons.height]
    defaults.set(all, forKey: memoryKey)
  }

  private static let memoryKey = "LHTitleBarButtons"

  static func relative(_ buttons: CGRect, in frame: CGRect) -> CGRect? {
    let local = buttons.offsetBy(dx: -frame.minX, dy: -frame.minY)
    guard local.minX >= 0, local.minY >= 0, local.maxX <= frame.width, local.maxY <= frame.height else { return nil }
    return local
  }

  /// A strip of title bar beside them, the badge's background: left of them, or right when they sit
  /// at the edge.
  static func sampleRect(buttons: CGRect, windowWidth: CGFloat) -> CGRect {
    let y = buttons.midY - 2
    if buttons.minX >= 8 { return CGRect(x: 2, y: y, width: min(6, buttons.minX - 6), height: 4) }
    return CGRect(x: min(buttons.maxX + 10, windowWidth - 6), y: y, width: 4, height: 4)
  }

  static func hex(red: Double, green: Double, blue: Double) -> String {
    func byte(_ v: Double) -> String { String(format: "%02x", Int((min(max(v, 0), 1) * 255).rounded())) }
    return "#" + byte(red) + byte(green) + byte(blue)
  }

  /// The average colour of `rect` (window points) of the window, as #rrggbb; nil when it cannot be
  /// captured. Calls back on any queue.
  static func sampleColor(windowId: UInt32, rect: CGRect, done: @escaping @Sendable (String?) -> Void) {
    Task {
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == windowId }) else { done(nil); return }
        let configuration = SCStreamConfiguration()
        configuration.sourceRect = rect
        configuration.width = max(1, Int(rect.width * 2))
        configuration.height = max(1, Int(rect.height * 2))
        configuration.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window),
                                                               configuration: configuration)
        done(average(image))
      } catch {
        log.error("sampling window \(windowId) failed: \(error.localizedDescription, privacy: .public)")
        done(nil)
      }
    }
  }

  /// How round the window's corners are, in points: the first opaque pixel along the top left
  /// corner's diagonal is d points in, and a circle of radius r leaves d = r (1 − 1/√2) there. Calls
  /// back on any queue; nil when it cannot be captured.
  static func measureCornerRadius(windowId: UInt32, done: @escaping @Sendable (Double?) -> Void) {
    Task {
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == windowId }) else { done(nil); return }
        let configuration = SCStreamConfiguration()
        let side = 40.0
        configuration.sourceRect = CGRect(x: 0, y: 0, width: side, height: side)
        configuration.width = Int(side * 2)
        configuration.height = Int(side * 2)
        configuration.showsCursor = false
        configuration.ignoreShadowsSingleWindow = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window),
                                                               configuration: configuration)
        done(cornerRadius(image, pixelsPerPoint: 2))
      } catch {
        done(nil)
      }
    }
  }

  static func cornerRadius(_ image: CGImage, pixelsPerPoint: Double) -> Double? {
    let width = image.width, height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    guard let context = CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    // Row 0 of the buffer is the image's top.
    for i in 0..<min(width, height) where pixels[(i * width + i) * 4 + 3] > 127 {
      return Double(i) / pixelsPerPoint / (1 - 1 / 2.0.squareRoot())
    }
    return nil
  }

  static func average(_ image: CGImage) -> String? {
    var pixel = [UInt8](repeating: 0, count: 4)
    guard let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    context.interpolationQuality = .medium
    context.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    guard pixel[3] > 0 else { return nil }
    let alpha = Double(pixel[3]) / 255
    return hex(red: Double(pixel[0]) / 255 / alpha, green: Double(pixel[1]) / 255 / alpha, blue: Double(pixel[2]) / 255 / alpha)
  }
}
