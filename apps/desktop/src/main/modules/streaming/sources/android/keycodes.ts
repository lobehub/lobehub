// Android KeyEvent codes (android.view.KeyEvent) for what the viewer sends: its hardware buttons
// and KeyboardEvent.code of the physical keys pressed in the viewer window.

export const ANDROID_BUTTON_KEYCODES = {
  appSwitch: 187,
  back: 4,
  home: 3,
  lock: 26, // POWER: locks or wakes the screen
  volumeDown: 25,
  volumeUp: 24,
} as const satisfies Record<string, number>;

const CODE_KEYCODES: Record<string, number> = {
  AltLeft: 57,
  AltRight: 58,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  ArrowUp: 19,
  Backquote: 68,
  Backslash: 73,
  Backspace: 67, // DEL
  BracketLeft: 71,
  BracketRight: 72,
  Comma: 55,
  ControlLeft: 113,
  ControlRight: 114,
  Delete: 112, // FORWARD_DEL
  End: 123,
  Enter: 66,
  Equal: 70,
  Escape: 111,
  Home: 122,
  MetaLeft: 117,
  MetaRight: 118,
  Minus: 69,
  NumpadEnter: 160,
  PageDown: 93,
  PageUp: 92,
  Period: 56,
  Quote: 75,
  Semicolon: 74,
  ShiftLeft: 59,
  ShiftRight: 60,
  Slash: 76,
  Space: 62,
  Tab: 61,
};

/** The Android keycode of a KeyboardEvent.code, or undefined for keys Android has no use for. */
export const androidKeycodeForCode = (code: string): number | undefined => {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return 29 + (letter[1].codePointAt(0)! - 65); // KEYCODE_A = 29
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return 7 + Number(digit[1]); // KEYCODE_0 = 7
  return CODE_KEYCODES[code];
};

// KeyEvent meta state flags for the modifiers held while another key is pressed.
const META_FLAGS: Record<string, number> = {
  AltLeft: 0x02 | 0x10, // META_ALT_ON | META_ALT_LEFT_ON
  AltRight: 0x02 | 0x20,
  ControlLeft: 0x10_00 | 0x20_00, // META_CTRL_ON | META_CTRL_LEFT_ON
  ControlRight: 0x10_00 | 0x40_00,
  MetaLeft: 0x1_00_00 | 0x2_00_00, // META_META_ON | META_META_LEFT_ON
  MetaRight: 0x1_00_00 | 0x4_00_00,
  ShiftLeft: 0x01 | 0x40, // META_SHIFT_ON | META_SHIFT_LEFT_ON
  ShiftRight: 0x01 | 0x80,
};

/** Tracks held modifiers so each injected key carries the meta state Android expects. */
export class MetaState {
  private held = new Set<string>();

  /** Records a key press or release; returns the meta state to send with it. */
  update(code: string, phase: 'down' | 'up'): number {
    if (code in META_FLAGS) {
      if (phase === 'down') this.held.add(code);
      else this.held.delete(code);
    }
    let state = 0;
    for (const held of this.held) state |= META_FLAGS[held];
    return state;
  }
}
