import { describe, expect, it } from 'vitest';

import { macKeyCodeForCode, MAPPED_KEY_CODES } from '../keycodes';

describe('macKeyCodeForCode', () => {
  it('maps physical keys to their ANSI-layout key codes', () => {
    // kVK_ANSI_A, kVK_ANSI_Q, kVK_ANSI_Z: positions, so an AZERTY viewer's A key still sends KeyQ.
    expect(macKeyCodeForCode('KeyA')).toBe(0x00);
    expect(macKeyCodeForCode('KeyQ')).toBe(0x0c);
    expect(macKeyCodeForCode('KeyZ')).toBe(0x06);
    expect(macKeyCodeForCode('Digit1')).toBe(0x12);
    expect(macKeyCodeForCode('Digit0')).toBe(0x1d);
    expect(macKeyCodeForCode('Enter')).toBe(0x24);
    expect(macKeyCodeForCode('Backspace')).toBe(0x33);
    expect(macKeyCodeForCode('Delete')).toBe(0x75);
    expect(macKeyCodeForCode('ArrowUp')).toBe(0x7e);
    expect(macKeyCodeForCode('F1')).toBe(0x7a);
    expect(macKeyCodeForCode('NumpadEnter')).toBe(0x4c);
  });

  it('maps both sides of every modifier to the codes the native side treats as modifiers', () => {
    expect(macKeyCodeForCode('MetaLeft')).toBe(55);
    expect(macKeyCodeForCode('MetaRight')).toBe(54);
    expect(macKeyCodeForCode('ShiftLeft')).toBe(56);
    expect(macKeyCodeForCode('ShiftRight')).toBe(60);
    expect(macKeyCodeForCode('AltLeft')).toBe(58);
    expect(macKeyCodeForCode('AltRight')).toBe(61);
    expect(macKeyCodeForCode('ControlLeft')).toBe(59);
    expect(macKeyCodeForCode('ControlRight')).toBe(62);
  });

  it('gives every key its own code', () => {
    const codes = MAPPED_KEY_CODES.map((code) => macKeyCodeForCode(code));
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('has no code for keys the Mac lacks or for inherited object properties', () => {
    expect(macKeyCodeForCode('AudioVolumeUp')).toBeUndefined();
    expect(macKeyCodeForCode('F24')).toBeUndefined();
    expect(macKeyCodeForCode('toString')).toBeUndefined();
  });
});
