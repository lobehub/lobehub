import CoreGraphics
import Foundation
import MacMediaFacade

/// Where streamed windows live (design "虚拟显示器"): on a virtual display of their own, laid out
/// side by side so hovering and scrolling reach the right one and the real screen stays as it was;
/// each goes back where it was when it stops being streamed. Without a virtual display (or when a
/// window cannot be moved) windows stay put and the one getting input is raised first.
final class WindowPlacement {
  enum Mode: Equatable { case virtual, inPlace }

  /// Moves windows; the accessibility one outside tests.
  struct Mover {
    var frame: (UInt32) -> CGRect?
    var setFrame: (UInt32, CGRect) -> Bool
    /// Between looks at where a moved window landed: the window list reports a move late.
    var wait: () -> Void = { usleep(25_000) }

    static var accessibility: Mover { Mover(
      frame: { id in
        var frame = CGRect.zero
        return LHWindows.frameOfWindow(id, frame: &frame, title: nil) ? frame : nil
      },
      setFrame: { LHWindows.setFrame(ofWindow: $0, frame: $1) }) }
  }

  /// A display of these points (twice the pixels); room for several windows side by side.
  static let displaySize = CGSize(width: 2560, height: 1600)
  static let gap: CGFloat = 24

  private let mover: Mover
  private let makeDisplay: () -> CGRect?
  private let closeDisplay: () -> Void
  private var area: CGRect?
  private var tried = false
  private(set) var mode: Mode = .virtual
  /// Where each moved window was, and where it went.
  private var original: [UInt32: CGRect] = [:]
  private var placed: [UInt32: CGRect] = [:]
  /// How far each adopted window is from where the viewer thinks it is (where it was).
  private var offsets: [UInt32: CGVector] = [:]

  /// `makeDisplay` brings up the display and gives its bounds (nil: none could be made).
  init(mover: Mover, makeDisplay: @escaping () -> CGRect?, closeDisplay: @escaping () -> Void) {
    self.mover = mover
    self.makeDisplay = makeDisplay
    self.closeDisplay = closeDisplay
  }

  /// With a real virtual display, made on first use.
  static func live() -> WindowPlacement {
    var display: LHVirtualDisplay?
    return WindowPlacement(
      mover: .accessibility,
      makeDisplay: {
        // A locked screen's accessibility moves no window: no display, the windows stream in place.
        guard !Self.screenLocked else { return nil }
        display = LHVirtualDisplay(width: UInt(displaySize.width), height: UInt(displaySize.height), name: "LobeHub Stream")
        guard let display else { return nil }
        // The window server lists it a moment after it is made.
        for _ in 0..<40 where display.bounds.isNull || display.bounds.isEmpty { usleep(25_000) }
        return display.bounds.isEmpty ? nil : display.bounds
      },
      closeDisplay: {
        display?.close()
        display = nil
      })
  }

  static var screenLocked: Bool {
    (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false
  }

  /// Takes a window streamed from now on: onto the virtual display, in the first free spot. Its
  /// frame there, or nil when it stays where it is.
  func adopt(_ windowId: UInt32, parent: UInt32? = nil) -> CGRect? {
    // AppKit owns a popup's position. Its host may not be the window under most of it.
    if let parent {
      offsets[windowId] = offsets[parent]
      return nil
    }
    if !tried {
      tried = true
      area = makeDisplay()
      if area == nil { mode = .inPlace }
    }
    guard let area, let frame = mover.frame(windowId), original[windowId] == nil else { return nil }
    // A streamed window may have grown since adoption. A stale free spot puts the
    // new window over it, so hovering or scrolling would reach the wrong app.
    for id in placed.keys {
      if let current = mover.frame(id) { placed[id] = current }
    }
    // Already there (a child window its parent took along): it goes back with its parent too.
    if area.intersects(frame) {
      placed[windowId] = frame
      // It moved with the window it sits on: it is off by as much.
      let host = placed.filter { $0.key != windowId && original[$0.key] != nil }.max { a, b in
        a.value.intersection(frame).area < b.value.intersection(frame).area
      }
      offsets[windowId] = host.flatMap { offsets[$0.key] } ?? .zero
      return frame
    }
    let spot = Self.freeSpot(for: frame.size, in: area, taken: Array(placed.values))
    let target = CGRect(origin: spot, size: frame.size)
    guard mover.setFrame(windowId, target), let landed = landing(windowId, in: area) else {
      // Accessibility could not move it (a locked screen, an app that refuses): it streams in place,
      // where it was.
      _ = mover.setFrame(windowId, frame)
      FileHandle.standardError.write(Data("[stream-helper] window \(windowId) stays in place: \(frame) → \(target) landed \(mover.frame(windowId).map { "\($0)" } ?? "nowhere") on \(area)\n".utf8))
      mode = .inPlace
      return nil
    }
    original[windowId] = frame
    placed[windowId] = landed
    offsets[windowId] = CGVector(dx: frame.minX - landed.minX, dy: frame.minY - landed.minY)
    return landed
  }

  /// A window's frame as the viewer knows it: an adopted one where it was, moved as it moves here.
  func reported(_ windowId: UInt32, _ frame: CGRect) -> CGRect {
    guard let offset = offsets[windowId] else { return frame }
    return frame.offsetBy(dx: offset.dx, dy: offset.dy)
  }

  /// Where a moved window landed on the display, once the window list says so (up to half a second).
  private func landing(_ windowId: UInt32, in area: CGRect) -> CGRect? {
    for look in 0..<20 {
      if look > 0 { mover.wait() }
      if let landed = mover.frame(windowId), area.intersects(landed) { return landed }
    }
    return nil
  }

  /// The window stopped being streamed: back where it was. The display goes once it is empty.
  func release(_ windowId: UInt32) {
    placed[windowId] = nil
    offsets[windowId] = nil
    if let frame = original.removeValue(forKey: windowId) { _ = mover.setFrame(windowId, frame) }
    if placed.isEmpty, area != nil {
      closeDisplay()
      area = nil
      tried = false
      mode = .virtual
    }
  }

  func releaseAll() {
    for id in Array(original.keys) { release(id) }
    if area != nil { release(0) }
  }

  /// The top-left-most spot where `size` overlaps nothing taken, scanning rows; the area's corner
  /// when nothing is free (it then overlaps).
  static func freeSpot(for size: CGSize, in area: CGRect, taken: [CGRect]) -> CGPoint {
    let step: CGFloat = 16
    var y = area.minY + gap
    while y + size.height <= area.maxY {
      var x = area.minX + gap
      while x + size.width <= area.maxX {
        let candidate = CGRect(x: x, y: y, width: size.width, height: size.height)
        if let blocker = taken.first(where: { $0.insetBy(dx: -gap / 2, dy: -gap / 2).intersects(candidate) }) {
          x = max(x + step, blocker.maxX + gap)
          continue
        }
        return candidate.origin
      }
      y += step
    }
    return CGPoint(x: area.minX, y: area.minY)
  }
}

private extension CGRect {
  var area: CGFloat { isNull ? 0 : width * height }
}
