import { describe, expect, it } from 'vitest';

import { atDensity, captureViewport, fitDisplaySize } from '../display';

const SIX_K = { pixelHeight: 3240, pixelWidth: 5760 };

describe('fitDisplaySize', () => {
  it('caps a large display at 3840×2160', () => {
    expect(fitDisplaySize(SIX_K)).toEqual({ height: 2160, width: 3840 });
  });

  it('fits into a smaller viewer screen, keeping the aspect ratio', () => {
    expect(fitDisplaySize(SIX_K, { height: 1600, width: 2560 })).toEqual({
      height: 1440,
      width: 2560,
    });
    // A portrait viewer is bound by its width.
    expect(fitDisplaySize(SIX_K, { height: 2556, width: 1179 })).toEqual({
      height: 662,
      width: 1178,
    });
  });

  it('never scales a display above its native pixels', () => {
    expect(
      fitDisplaySize({ pixelHeight: 1080, pixelWidth: 1920 }, { height: 2160, width: 3840 }),
    ).toEqual({
      height: 1080,
      width: 1920,
    });
  });

  it("caps the shorter side at the viewer's chosen resolution", () => {
    expect(fitDisplaySize(SIX_K, undefined, 1080)).toEqual({ height: 1080, width: 1920 });
    // A tall window: 720p is its width, not its height.
    expect(fitDisplaySize({ pixelHeight: 3000, pixelWidth: 1200 }, undefined, 720)).toEqual({
      height: 1800,
      width: 720,
    });
  });

  it('treats the chosen resolution as a limit, never a size to scale up to', () => {
    const fullHd = { pixelHeight: 1080, pixelWidth: 1920 };
    expect(fitDisplaySize(fullHd, undefined, 1440)).toEqual({ height: 1080, width: 1920 });
    expect(fitDisplaySize(SIX_K, { height: 720, width: 1280 }, 1080)).toEqual({
      height: 720,
      width: 1280,
    });
  });

  it('sends the full 4K over the LAN, whatever the viewer screen', () => {
    const laptop = { height: 1664, width: 2560 };
    expect(fitDisplaySize(SIX_K, captureViewport('lan', laptop))).toEqual({
      height: 2160,
      width: 3840,
    });
    // The resolution the viewer chose still applies on the LAN.
    expect(fitDisplaySize(SIX_K, captureViewport('lan', laptop), 1080)).toEqual({
      height: 1080,
      width: 1920,
    });
  });

  it("fits the viewer's screen off the LAN", () => {
    const laptop = { height: 1664, width: 2560 };
    expect(captureViewport('direct', laptop)).toBe(laptop);
    expect(captureViewport('relay', laptop)).toBe(laptop);
    expect(captureViewport(undefined, laptop)).toBe(laptop);
  });

  it('sends the full detail at 2x whatever the path, and fits the viewer at 1x', () => {
    const laptop = { height: 1664, width: 2560 };
    expect(captureViewport('relay', laptop, 2)).toBeUndefined();
    expect(captureViewport('lan', laptop, 1)).toBe(laptop);
  });

  it('captures one pixel per point at 1x', () => {
    const studio = { height: 1620, pixelHeight: 3240, pixelWidth: 5760, width: 2880 };
    expect(fitDisplaySize(atDensity(studio, 1))).toEqual({ height: 1620, width: 2880 });
    expect(fitDisplaySize(atDensity(studio, 2))).toEqual({ height: 2160, width: 3840 });
    expect(fitDisplaySize(atDensity(studio, undefined))).toEqual({ height: 2160, width: 3840 });
  });

  it('keeps both sides even', () => {
    const size = fitDisplaySize({ pixelHeight: 1117, pixelWidth: 1727 });
    expect(size.width % 2).toBe(0);
    expect(size.height % 2).toBe(0);
  });
});
