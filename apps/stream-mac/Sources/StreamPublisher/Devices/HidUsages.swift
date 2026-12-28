import StreamProtocol

/// USB HID Usage Tables, keyboard page 0x07, keyed by KeyboardEvent.code (input/hidUsages.ts).
enum HidUsages {
  private static let named: [String: UInt16] = [
    "AltLeft": 0xe2, "AltRight": 0xe6, "ArrowDown": 0x51, "ArrowLeft": 0x50, "ArrowRight": 0x4f, "ArrowUp": 0x52,
    "Backquote": 0x35, "Backslash": 0x31, "Backspace": 0x2a, "BracketLeft": 0x2f, "BracketRight": 0x30,
    "CapsLock": 0x39, "Comma": 0x36, "ControlLeft": 0xe0, "ControlRight": 0xe4, "Delete": 0x4c, "End": 0x4d,
    "Enter": 0x28, "Equal": 0x2e, "Escape": 0x29, "Home": 0x4a, "MetaLeft": 0xe3, "MetaRight": 0xe7, "Minus": 0x2d,
    "PageDown": 0x4e, "PageUp": 0x4b, "Period": 0x37, "Quote": 0x34, "Semicolon": 0x33, "ShiftLeft": 0xe1,
    "ShiftRight": 0xe5, "Slash": 0x38, "Space": 0x2c, "Tab": 0x2b,
  ]

  static func usage(for code: String) -> UInt16? {
    if code.count == 4, code.hasPrefix("Key"), let letter = code.unicodeScalars.last, ("A"..."Z").contains(letter) {
      return 0x04 + UInt16(letter.value - 65)
    }
    if code.count == 6, code.hasPrefix("Digit"), let digit = code.last?.wholeNumberValue {
      // Usages run 1…9 then 0.
      return digit == 0 ? 0x27 : 0x1e + UInt16(digit - 1)
    }
    if code.hasPrefix("F"), let n = Int(code.dropFirst()), (1...12).contains(n), code.count <= 3 { return 0x3a + UInt16(n - 1) }
    return named[code]
  }

  /// HID consumer-page usages the Simulator's HID service takes for hardware buttons.
  static func simulatorButton(_ name: InputMessage.DeviceButton.Name) -> UInt16? {
    switch name {
    case .home: 0x40
    case .lock: 0x30
    case .siri: 0xcf
    case .volumeDown: 0xea
    case .volumeUp: 0xe9
    // Android's; a Simulator has no such buttons.
    case .back, .appSwitch: nil
    }
  }
}
