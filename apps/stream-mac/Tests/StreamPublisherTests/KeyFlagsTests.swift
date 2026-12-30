import CoreGraphics
import MacMediaFacade
import Testing

/// A key the viewer sends carries the flags the keyboard would have given it: global shortcuts on the
/// streamed Mac (a screenshot tool on F1) are recorded, and matched, with them.
@Test func functionKeysCarryTheFnFlagAsTheKeyboardGivesThem() {
  func flags(_ keyCode: UInt16) -> CGEventFlags { CGEventFlags(rawValue: LHDisplayInput.hardwareFlags(forKeyCode: keyCode)) }
  #expect(flags(122) == .maskSecondaryFn) // F1
  #expect(flags(111) == .maskSecondaryFn) // F12
  #expect(flags(117) == .maskSecondaryFn) // Forward Delete
  #expect(flags(115) == .maskSecondaryFn) // Home
  #expect(flags(123) == [.maskSecondaryFn, .maskNumericPad]) // Left
  #expect(flags(126) == [.maskSecondaryFn, .maskNumericPad]) // Up
  #expect(flags(83) == .maskNumericPad) // Keypad 1
  #expect(flags(0) == []) // A
  #expect(flags(36) == []) // Return
}
