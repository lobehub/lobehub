import { describe, expect, it } from 'vitest';

import { qualityChange } from '../quality';

describe('qualityChange', () => {
  const none = {};

  it('reopens the desktop or a window for a new resolution, and only then', () => {
    expect(qualityChange('display', none, { maxShortSide: 1080 })).toBe('reopen');
    expect(qualityChange('window', { maxShortSide: 720 }, none)).toBe('reopen');
    expect(qualityChange('display', { maxShortSide: 720 }, { maxShortSide: 720 })).toBe('none');
  });

  it('reopens the desktop or a window for a new pixel density', () => {
    expect(qualityChange('display', none, { scale: 1 })).toBe('reopen');
    expect(qualityChange('window', { scale: 2 }, none)).toBe('reopen');
    expect(qualityChange('simulator', none, { scale: 1 })).toBe('none');
  });

  it('retunes a running Mac encoder for a new bitrate', () => {
    expect(qualityChange('display', none, { maxBitrate: 5_000_000 })).toBe('retune');
    expect(qualityChange('simulator', { maxBitrate: 5_000_000 }, none)).toBe('retune');
  });

  it("leaves a Simulator's picture alone when only the resolution changes", () => {
    expect(qualityChange('simulator', none, { maxShortSide: 720 })).toBe('none');
  });

  it('restarts a phone, whose encoder keeps the bitrate it started with', () => {
    expect(qualityChange('android', none, { maxBitrate: 5_000_000 })).toBe('reopen');
    expect(qualityChange('android', none, { maxShortSide: 720 })).toBe('none');
  });
});
