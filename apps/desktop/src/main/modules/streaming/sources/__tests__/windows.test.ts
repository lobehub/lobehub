import { describe, expect, it, vi } from 'vitest';

import { atDensity } from '../display';
import { fitWindowSize, toWindowEntries, watchWindow, windowResized } from '../windows';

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

  it('captures a window at one pixel per point at 1x', () => {
    const display = { height: 982, pixelHeight: 1964, pixelWidth: 3024, width: 1512 };
    expect(fitWindowSize({ height: 600, width: 800, x: 0, y: 0 }, atDensity(display, 1))).toEqual({
      height: 600,
      width: 800,
    });
  });
});

describe('windowResized', () => {
  it('ignores sub-point jitter and catches a real resize', () => {
    const frame = { height: 600, width: 800, x: 0, y: 0 };
    expect(windowResized(frame, { ...frame, width: 801, x: 40 })).toBe(false);
    expect(windowResized(frame, { ...frame, height: 640 })).toBe(true);
  });
});

it('sends only changed window titles without reopening capture and stops with the source', () => {
  vi.useFakeTimers();
  try {
    const frame = { height: 600, width: 800, x: 0, y: 0 };
    const onResize = vi.fn();
    const onTitle = vi.fn();
    const next = { ...frame, title: 'Docs' };
    const stop = watchWindow({ frame, onResize, onTitle, read: () => next });
    vi.advanceTimersByTime(2000);
    expect(onTitle.mock.calls).toEqual([['Docs']]);
    next.title = 'Inbox';
    vi.advanceTimersByTime(1000);
    expect(onTitle).toHaveBeenLastCalledWith('Inbox');
    expect(onResize).not.toHaveBeenCalled();
    next.width += 100;
    vi.advanceTimersByTime(1000);
    expect(onResize).toHaveBeenCalledOnce();
    stop();
    next.title = 'Other';
    vi.advanceTimersByTime(1000);
    expect(onTitle).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
