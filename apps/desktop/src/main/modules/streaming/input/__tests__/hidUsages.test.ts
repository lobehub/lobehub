import { describe, expect, it } from 'vitest';

import { hidUsageForCode } from '../hidUsages';

describe('hidUsageForCode', () => {
  it('maps letters, digits and the editing keys to USB HID keyboard usages', () => {
    expect(hidUsageForCode('KeyA')).toBe(0x04);
    expect(hidUsageForCode('KeyZ')).toBe(0x1d);
    expect(hidUsageForCode('Digit1')).toBe(0x1e);
    expect(hidUsageForCode('Digit0')).toBe(0x27);
    expect(hidUsageForCode('Enter')).toBe(0x28);
    expect(hidUsageForCode('Backspace')).toBe(0x2a);
    expect(hidUsageForCode('Space')).toBe(0x2c);
    expect(hidUsageForCode('ArrowUp')).toBe(0x52);
  });

  it('maps modifiers on both sides, including Command as GUI', () => {
    expect(hidUsageForCode('ShiftLeft')).toBe(0xe1);
    expect(hidUsageForCode('MetaRight')).toBe(0xe7);
  });

  it('returns undefined for keys a Simulator keyboard does not have', () => {
    expect(hidUsageForCode('MediaPlayPause')).toBeUndefined();
    expect(hidUsageForCode('constructor')).toBeUndefined();
  });
});
