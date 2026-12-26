// USB HID Usage Tables, keyboard page 0x07, keyed by the physical-key names of KeyboardEvent.code.
const NAMED: Record<string, number> = {
  AltLeft: 0xe2,
  AltRight: 0xe6,
  ArrowDown: 0x51,
  ArrowLeft: 0x50,
  ArrowRight: 0x4f,
  ArrowUp: 0x52,
  Backquote: 0x35,
  Backslash: 0x31,
  Backspace: 0x2a,
  BracketLeft: 0x2f,
  BracketRight: 0x30,
  CapsLock: 0x39,
  Comma: 0x36,
  ControlLeft: 0xe0,
  ControlRight: 0xe4,
  Delete: 0x4c,
  End: 0x4d,
  Enter: 0x28,
  Equal: 0x2e,
  Escape: 0x29,
  Home: 0x4a,
  MetaLeft: 0xe3,
  MetaRight: 0xe7,
  Minus: 0x2d,
  PageDown: 0x4e,
  PageUp: 0x4b,
  Period: 0x37,
  Quote: 0x34,
  Semicolon: 0x33,
  ShiftLeft: 0xe1,
  ShiftRight: 0xe5,
  Slash: 0x38,
  Space: 0x2c,
  Tab: 0x2b,
};

/** The USB HID keyboard usage for a KeyboardEvent.code, or undefined when there is none. */
export const hidUsageForCode = (code: string): number | undefined => {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return 0x04 + letter[1].charCodeAt(0) - 65;
  const digit = /^Digit(\d)$/.exec(code);
  // Usages run 1…9 then 0.
  if (digit) return digit[1] === '0' ? 0x27 : 0x1e + Number(digit[1]) - 1;
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn && Number(fn[1]) >= 1 && Number(fn[1]) <= 12) return 0x3a + Number(fn[1]) - 1;
  return Object.hasOwn(NAMED, code) ? NAMED[code] : undefined;
};
