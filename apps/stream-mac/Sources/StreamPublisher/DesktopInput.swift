import Foundation
import MacMediaFacade
import StreamProtocol

/// Where a publisher's pointer and keyboard input goes: the Mac's session, or a test's recorder.
public protocol PointerKeyboard: AnyObject, Sendable {
  func move(x: Double, y: Double)
  func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double)
  /// `phase` and `momentum` are a trackpad's; both nil for a mouse wheel.
  func wheel(dx: Double, dy: Double, x: Double, y: Double, phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?)
  func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double)
  func key(_ keyCode: UInt16, down: Bool)
  func close()
}

/// The Mac's own session (CGEventPost); needs Accessibility.
public final class SystemInput: PointerKeyboard, @unchecked Sendable {
  private let input: LHDisplayInput

  /// `globalPoints`: points are global (a window's input); otherwise 0..1 of the main display.
  public init(globalPoints: Bool) { input = LHDisplayInput(globalPoints: globalPoints) }

  public static var hasAccessibilityAccess: Bool { LHDisplayInput.hasAccessibilityAccess }
  public static func requestAccessibilityAccess() -> Bool { LHDisplayInput.requestAccessibilityAccess() }

  public func move(x: Double, y: Double) { input.moveTo(x: x, y: y) }
  public func button(_ button: InputMessage.Mouse.Button, down: Bool, x: Double, y: Double) {
    let index = switch button { case .left: 0; case .right: 1; case .middle: 2 }
    input.button(index, down: down, x: x, y: y)
  }
  public func wheel(dx: Double, dy: Double, x: Double, y: Double,
                    phase: InputMessage.Wheel.Phase?, momentum: InputMessage.Wheel.Momentum?) {
    input.wheel(dx: dx, dy: dy, x: x, y: y, phase: Self.phase(phase), momentum: Self.momentum(momentum))
  }
  public func gesture(_ gesture: InputMessage.Gesture, x: Double, y: Double) {
    let kind: LHGestureKind
    switch gesture.kind {
    case .magnify: kind = .magnify
    case .rotate: kind = .rotate
    case .smartMagnify: kind = .smartMagnify
    case .swipe: kind = .swipe
    case .spaceSwipe, .spaceLeft, .spaceRight, .missionControl, .appExpose:
      DockActions.perform(gesture)
      return
    }
    let phase: LHInputPhase = switch gesture.phase {
    case .began: .began
    case .changed: .changed
    case .ended: .ended
    case .cancelled: .cancelled
    case nil: .none
    }
    input.gesture(kind, phase: phase, value: gesture.value ?? 0, swipeX: gesture.dx ?? 0, swipeY: gesture.dy ?? 0, x: x, y: y)
  }
  private static func phase(_ phase: InputMessage.Wheel.Phase?) -> LHInputPhase {
    switch phase {
    case .began: .began
    case .changed: .changed
    case .ended: .ended
    case .cancelled: .cancelled
    case .mayBegin: .mayBegin
    case nil: .none
    }
  }
  private static func momentum(_ momentum: InputMessage.Wheel.Momentum?) -> LHMomentumPhase {
    switch momentum {
    case .began: .began
    case .changed: .changed
    case .ended: .ended
    case nil: .none
    }
  }
  public func key(_ keyCode: UInt16, down: Bool) { input.key(keyCode, down: down) }
  public func close() { input.close() }
}

/// host/displayInputBridge.ts: a validated viewer input onto a PointerKeyboard. A one-finger touch
/// drives the left button; Simulator hardware buttons mean nothing on a Mac. `map` turns the
/// picture's 0..1 into the input's points (a window's, globally) and returns nil to drop the event.
enum InputBridge {
  static func apply(_ message: InputMessage, to input: PointerKeyboard,
                    map: (Double, Double) -> (x: Double, y: Double)?, onPress: () -> Void = {}) {
    switch message {
    case let .mouse(m):
      guard let point = map(m.x, m.y) else { return }
      if m.phase == .down { onPress() }
      input.button(m.button, down: m.phase == .down, x: point.x, y: point.y)
    case let .mouseMove(m):
      if let point = map(m.x, m.y) { input.move(x: point.x, y: point.y) }
    case let .wheel(w):
      if let point = map(w.x, w.y) { input.wheel(dx: w.dx, dy: w.dy, x: point.x, y: point.y, phase: w.phase, momentum: w.momentum) }
    case let .gesture(g):
      if let point = map(g.x, g.y) { input.gesture(g, x: point.x, y: point.y) }
    case let .key(k):
      if let code = KeyCodes.mac(for: k.code) { input.key(code, down: k.phase == .down) }
    case let .touch(t):
      guard let first = t.points.first, let point = map(first.x, first.y) else { return }
      switch t.phase {
      case .move: input.move(x: point.x, y: point.y)
      case .down:
        onPress()
        input.button(.left, down: true, x: point.x, y: point.y)
      case .up: input.button(.left, down: false, x: point.x, y: point.y)
      }
    case .button: break
    }
  }

  /// The watcher's last frame may predate a resize or a move onto the virtual display.
  static func windowPoint(id: UInt32, _ x: Double, _ y: Double) -> (x: Double, y: Double)? {
    var frame = CGRect.zero
    return LHWindows.frameOfWindow(id, frame: &frame, title: nil) ? windowPoint(frame, x, y) : nil
  }

  /// host/windowInput.ts: 0..1 of a window's picture onto the global point where the window is now;
  /// the far edge minus one point, since the edge belongs to whatever is next to the window.
  static func windowPoint(_ frame: CGRect, _ x: Double, _ y: Double) -> (x: Double, y: Double) {
    let clamp = { (value: Double) in Swift.min(1, Swift.max(0, value)) }
    return (frame.minX + clamp(x) * (frame.width - 1), frame.minY + clamp(y) * (frame.height - 1))
  }
}

extension String {
  /// At most `limit` UTF-16 code units, as the viewer's schema counts them, cut between characters.
  func prefix(utf16 limit: Int) -> String {
    guard utf16.count > limit else { return self }
    var out = ""
    for character in self {
      if out.utf16.count + String(character).utf16.count > limit { break }
      out.append(character)
    }
    return out
  }
}
