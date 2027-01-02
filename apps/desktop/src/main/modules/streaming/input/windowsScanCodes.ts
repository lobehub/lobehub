// PC/AT set-1 scan codes (what SendInput takes with KEYEVENTF_SCANCODE), keyed by the physical-key
// names of KeyboardEvent.code, so the Windows keyboard layout decides what a key types, as on a
// keyboard plugged into that PC. 0xE0xx marks an extended key (KEYEVENTF_EXTENDEDKEY).
const NAMED: Record<string, number> = {
  AltLeft: 0x38,
  AltRight: 0xe038,
  ArrowDown: 0xe050,
  ArrowLeft: 0xe04b,
  ArrowRight: 0xe04d,
  ArrowUp: 0xe048,
  Backquote: 0x29,
  Backslash: 0x2b,
  Backspace: 0x0e,
  BracketLeft: 0x1a,
  BracketRight: 0x1b,
  CapsLock: 0x3a,
  Comma: 0x33,
  ContextMenu: 0xe05d,
  ControlLeft: 0x1d,
  ControlRight: 0xe01d,
  Delete: 0xe053,
  End: 0xe04f,
  Enter: 0x1c,
  Equal: 0x0d,
  Escape: 0x01,
  F11: 0x57,
  F12: 0x58,
  Home: 0xe047,
  Insert: 0xe052,
  IntlBackslash: 0x56,
  MetaLeft: 0xe05b,
  MetaRight: 0xe05c,
  Minus: 0x0c,
  NumLock: 0x45,
  Numpad0: 0x52,
  Numpad1: 0x4f,
  Numpad2: 0x50,
  Numpad3: 0x51,
  Numpad4: 0x4b,
  Numpad5: 0x4c,
  Numpad6: 0x4d,
  Numpad7: 0x47,
  Numpad8: 0x48,
  Numpad9: 0x49,
  NumpadAdd: 0x4e,
  NumpadDecimal: 0x53,
  NumpadDivide: 0xe035,
  NumpadEnter: 0xe01c,
  NumpadMultiply: 0x37,
  NumpadSubtract: 0x4a,
  PageDown: 0xe051,
  PageUp: 0xe049,
  Period: 0x34,
  Quote: 0x28,
  ScrollLock: 0x46,
  Semicolon: 0x27,
  ShiftLeft: 0x2a,
  ShiftRight: 0x36,
  Slash: 0x35,
  Space: 0x39,
  Tab: 0x0f,
};

// Letters by keyboard row, as their scan codes run.
const LETTER_ROWS: Array<[first: number, letters: string]> = [
  [0x10, 'QWERTYUIOP'],
  [0x1e, 'ASDFGHJKL'],
  [0x2c, 'ZXCVBNM'],
];

/** The set-1 scan code for a KeyboardEvent.code, or undefined when a PC keyboard has no such key. */
export const windowsScanCodeForCode = (code: string): number | undefined => {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) {
    for (const [first, letters] of LETTER_ROWS) {
      const index = letters.indexOf(letter[1]);
      if (index >= 0) return first + index;
    }
  }
  const digit = /^Digit(\d)$/.exec(code);
  // The digit row runs 1…9 then 0.
  if (digit) return digit[1] === '0' ? 0x0b : 0x01 + Number(digit[1]);
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 10) return 0x3a + Number(fn[1]);
  return Object.hasOwn(NAMED, code) ? NAMED[code] : undefined;
};
