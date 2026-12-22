import { describe, expect, it } from 'vitest';

import { fitWindowSize, toWindowEntries, windowResized } from '../windows';

describe('toWindowEntries', () => {
  it('tells the viewer only the app, the title and the id', () => {
    expect(
      toWindowEntries([
        {
          app: 'Safari',
          bundleId: 'com.apple.Safari',
          frame: { height: 900, width: 1440, x: 10, y: 20 },
          id: 7,
          pid: 300,
          title: 'Docs',
        },
      ]),
    ).toEqual([{ app: 'Safari', id: 7, title: 'Docs' }]);
  });
});

describe('fitWindowSize', () => {
  it('captures a window at the backing scale, within the viewer screen', () => {
    const display = { pixelWidth: 3024, width: 1512 };
    expect(fitWindowSize({ height: 600, width: 800, x: 0, y: 0 }, display)).toEqual({
      height: 1200,
      width: 1600,
    });
    expect(
      fitWindowSize({ height: 600, width: 800, x: 0, y: 0 }, display, { height: 600, width: 800 }),
    ).toEqual({ height: 600, width: 800 });
    expect(fitWindowSize({ height: 600, width: 800, x: 0, y: 0 }, display, undefined, 720)).toEqual(
      { height: 720, width: 960 },
    );
  });
});

describe('windowResized', () => {
  it('ignores sub-point jitter and catches a real resize', () => {
    const frame = { height: 600, width: 800, x: 0, y: 0 };
    expect(windowResized(frame, { ...frame, width: 801, x: 40 })).toBe(false);
    expect(windowResized(frame, { ...frame, height: 640 })).toBe(true);
  });
});
