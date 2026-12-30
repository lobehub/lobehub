import Foundation
import StreamProtocol

/// What a viewer's input becomes on a phone (host/androidInputBridge.ts, androidStream.ts): touches as
/// fingers, its hardware buttons, physical keys with the modifiers held, the wheel as scrolling, as
/// scrcpy control messages for the picture's current size. Pure: the stream writes what it returns.
struct AndroidControl {
  /// Wheel pixels the viewer reports per click; Android scrolls in clicks.
  static let wheelPixelsPerClick = 100.0
  private static let fingers = [Scrcpy.genericFinger, Scrcpy.virtualFinger]
  private var meta = AndroidKeycodes.MetaState()
  private var touching = 0
  private var clipboardSequence: UInt64 = 0

  mutating func messages(for message: InputMessage, width: Int, height: Int) -> [Data] {
    func at(_ x: Double, _ y: Double) -> Scrcpy.Position { .init(width: width, height: height, x: x * Double(width), y: y * Double(height)) }
    switch message {
    case let .touch(touch):
      guard width > 0 else { return [] }
      let points = Array(touch.points.prefix(Self.fingers.count))
      switch touch.phase {
      case .move:
        return points.enumerated().map { Scrcpy.touch(.move, pointer: Self.fingers[$0], at: at($1.x, $1.y), pressure: 1) }
      case .down:
        // A second finger joining is its own down; the server makes it a pointer of the same gesture.
        let downs = points.enumerated().filter { $0.offset >= touching }
          .map { Scrcpy.touch(.down, pointer: Self.fingers[$0.offset], at: at($0.element.x, $0.element.y), pressure: 1) }
        touching = max(touching, points.count)
        return downs
      case .up:
        touching = 0
        return points.enumerated().map { Scrcpy.touch(.up, pointer: Self.fingers[$0], at: at($1.x, $1.y), pressure: 0) }
      }
    case let .button(button):
      guard let code = AndroidKeycodes.button(button.name) else { return [] }
      return [Scrcpy.keycode(button.phase == .down ? .down : .up, code)]
    case let .key(key):
      let state = meta.update(key.code, down: key.phase == .down)
      guard let code = AndroidKeycodes.key(key.code) else { return [] }
      return [Scrcpy.keycode(key.phase == .down ? .down : .up, code, meta: state)]
    case let .wheel(wheel):
      guard width > 0 else { return [] }
      return [Scrcpy.scroll(at: at(wheel.x, wheel.y), horizontal: -wheel.dx / Self.wheelPixelsPerClick,
                            vertical: -wheel.dy / Self.wheelPixelsPerClick)]
    default:
      return []
    }
  }

  /// Puts text on the phone's clipboard; `paste` also pastes it into the focused field.
  mutating func clipboard(_ text: String, paste: Bool) -> Data {
    clipboardSequence += 1
    return Scrcpy.setClipboard(sequence: clipboardSequence, text: text, paste: paste)
  }
}
