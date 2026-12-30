import { describe, expect, it, vi } from 'vitest';

import { raiseHostTimerResolution } from '../timerResolution';

const windowsAddon = (overrides: Record<string, unknown> = {}) => ({
  isSupported: () => true,
  raiseTimerResolution: vi.fn(() => true),
  ...overrides,
});

describe('raiseHostTimerResolution', () => {
  it('asks Windows for a 1 ms timer, so the video pacer can send its whole budget', () => {
    const addon = windowsAddon();

    expect(raiseHostTimerResolution('win32', addon)).toBe(true);
    expect(addon.raiseTimerResolution).toHaveBeenCalledOnce();
  });

  it('leaves the timer alone on other platforms', () => {
    const addon = windowsAddon();

    expect(raiseHostTimerResolution('darwin', addon)).toBe(false);
    expect(raiseHostTimerResolution('linux', addon)).toBe(false);
    expect(addon.raiseTimerResolution).not.toHaveBeenCalled();
  });

  it('does nothing when the Windows addon did not load', () => {
    const addon = windowsAddon({ isSupported: () => false });

    expect(raiseHostTimerResolution('win32', addon)).toBe(false);
    expect(addon.raiseTimerResolution).not.toHaveBeenCalled();
  });

  it('does nothing with an addon that predates the timer export', () => {
    expect(
      raiseHostTimerResolution('win32', {
        isSupported: () => true,
        raiseTimerResolution: undefined,
      }),
    ).toBe(false);
  });
});
