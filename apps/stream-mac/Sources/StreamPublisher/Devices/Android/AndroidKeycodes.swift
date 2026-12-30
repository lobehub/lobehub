import StreamProtocol

/// Android KeyEvent codes for the viewer's hardware buttons and physical keys (android/keycodes.ts).
enum AndroidKeycodes {
  static func button(_ name: InputMessage.DeviceButton.Name) -> UInt32? {
    switch name {
    case .appSwitch: 187
    case .back: 4
    case .home: 3
    case .lock: 26 // POWER: locks or wakes the screen
    case .volumeDown: 25
    case .volumeUp: 24
    // Siri has no Android meaning.
    case .siri: nil
    }
  }

  private static let codes: [String: UInt32] = [
    "AltLeft": 57, "AltRight": 58, "ArrowDown": 20, "ArrowLeft": 21, "ArrowRight": 22, "ArrowUp": 19, "Backquote": 68,
    "Backslash": 73, "Backspace": 67, "BracketLeft": 71, "BracketRight": 72, "Comma": 55, "ControlLeft": 113,
    "ControlRight": 114, "Delete": 112, "End": 123, "Enter": 66, "Equal": 70, "Escape": 111, "Home": 122,
    "MetaLeft": 117, "MetaRight": 118, "Minus": 69, "NumpadEnter": 160, "PageDown": 93, "PageUp": 92, "Period": 56,
    "Quote": 75, "Semicolon": 74, "ShiftLeft": 59, "ShiftRight": 60, "Slash": 76, "Space": 62, "Tab": 61,
  ]

  static func key(_ code: String) -> UInt32? {
    if code.count == 4, code.hasPrefix("Key"), let letter = code.unicodeScalars.last, ("A"..."Z").contains(letter) {
      return 29 + letter.value - 65 // KEYCODE_A = 29
    }
    if code.count == 6, code.hasPrefix("Digit"), let digit = code.last?.wholeNumberValue { return 7 + UInt32(digit) } // KEYCODE_0 = 7
    return codes[code]
  }

  // KeyEvent meta state flags for the modifiers held while another key is pressed.
  private static let meta: [String: UInt32] = [
    "AltLeft": 0x02 | 0x10, "AltRight": 0x02 | 0x20, "ControlLeft": 0x1000 | 0x2000, "ControlRight": 0x1000 | 0x4000,
    "MetaLeft": 0x10000 | 0x20000, "MetaRight": 0x10000 | 0x40000, "ShiftLeft": 0x01 | 0x40, "ShiftRight": 0x01 | 0x80,
  ]

  /// Tracks held modifiers so each injected key carries the meta state Android expects.
  struct MetaState {
    private var held: Set<String> = []
    mutating func update(_ code: String, down: Bool) -> UInt32 {
      if AndroidKeycodes.meta[code] != nil {
        if down { held.insert(code) } else { held.remove(code) }
      }
      return held.reduce(0) { $0 | AndroidKeycodes.meta[$1]! }
    }
  }
}
