import { describe, expect, it } from 'vitest';

import { windowsScanCodeForCode } from '../windowsScanCodes';

describe('windowsScanCodeForCode', () => {
  it('maps letters by their place on the keyboard, not alphabetically', () => {
    expect(windowsScanCodeForCode('KeyQ')).toBe(0x10);
    expect(windowsScanCodeForCode('KeyP')).toBe(0x19);
    expect(windowsScanCodeForCode('KeyA')).toBe(0x1e);
    expect(windowsScanCodeForCode('KeyL')).toBe(0x26);
    expect(windowsScanCodeForCode('KeyZ')).toBe(0x2c);
    expect(windowsScanCodeForCode('KeyM')).toBe(0x32);
  });

  it('maps the digit row with 0 after 9', () => {
    expect(windowsScanCodeForCode('Digit1')).toBe(0x02);
    expect(windowsScanCodeForCode('Digit9')).toBe(0x0a);
    expect(windowsScanCodeForCode('Digit0')).toBe(0x0b);
  });

  it('maps F1–F10 in a run and F11, F12 apart', () => {
    expect(windowsScanCodeForCode('F1')).toBe(0x3b);
    expect(windowsScanCodeForCode('F10')).toBe(0x44);
    expect(windowsScanCodeForCode('F11')).toBe(0x57);
    expect(windowsScanCodeForCode('F12')).toBe(0x58);
  });

  it('marks the extended keys with the 0xE0 prefix', () => {
    expect(windowsScanCodeForCode('ArrowUp')).toBe(0xe048);
    expect(windowsScanCodeForCode('Delete')).toBe(0xe053);
    expect(windowsScanCodeForCode('ControlRight')).toBe(0xe01d);
    expect(windowsScanCodeForCode('AltRight')).toBe(0xe038);
    expect(windowsScanCodeForCode('MetaLeft')).toBe(0xe05b);
    expect(windowsScanCodeForCode('NumpadEnter')).toBe(0xe01c);
  });

  it('maps the left-hand modifiers and editing keys without a prefix', () => {
    expect(windowsScanCodeForCode('ControlLeft')).toBe(0x1d);
    expect(windowsScanCodeForCode('ShiftLeft')).toBe(0x2a);
    expect(windowsScanCodeForCode('ShiftRight')).toBe(0x36);
    expect(windowsScanCodeForCode('AltLeft')).toBe(0x38);
    expect(windowsScanCodeForCode('Space')).toBe(0x39);
    expect(windowsScanCodeForCode('Enter')).toBe(0x1c);
    expect(windowsScanCodeForCode('Backspace')).toBe(0x0e);
  });

  it('has no code for keys a PC keyboard lacks or that are not keys', () => {
    expect(windowsScanCodeForCode('Fn')).toBeUndefined();
    expect(windowsScanCodeForCode('KeyAA')).toBeUndefined();
    expect(windowsScanCodeForCode('toString')).toBeUndefined();
  });
});
