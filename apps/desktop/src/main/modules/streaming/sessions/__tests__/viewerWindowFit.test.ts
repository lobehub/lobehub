import { describe, expect, it } from 'vitest';

import { fitViewerBounds } from '../viewerWindowFit';

const workArea = { height: 1055, width: 1920, x: 0, y: 25 };
const CHROME = 38;

describe('fitViewerBounds', () => {
  it('turns a portrait window landscape for the desktop, keeping its center', () => {
    const current = { height: 880, width: 480, x: 720, y: 100 };
    const next = fitViewerBounds({
      chromeHeight: CHROME,
      current,
      minWidth: 360,
      source: { height: 2160, width: 3840 },
      workArea,
    });
    expect((next.height - CHROME) / next.width).toBeCloseTo(2160 / 3840, 2);
    expect(next.width).toBeLessThanOrEqual(workArea.width * 0.8);
    expect(next.height).toBeLessThanOrEqual(workArea.height * 0.8);
    expect(Math.abs(next.x + next.width / 2 - (current.x + current.width / 2))).toBeLessThanOrEqual(
      1,
    );
  });

  it('fits a phone Simulator to the screen height', () => {
    const next = fitViewerBounds({
      chromeHeight: CHROME,
      current: { height: 600, width: 1000, x: 400, y: 200 },
      minWidth: 360,
      source: { height: 2622, width: 1206 },
      workArea,
    });
    expect(next.height).toBe(Math.round(workArea.height * 0.8));
    expect((next.height - CHROME) / next.width).toBeCloseTo(2622 / 1206, 2);
  });

  it('keeps the window on its screen when the new size would cross an edge', () => {
    const next = fitViewerBounds({
      chromeHeight: CHROME,
      current: { height: 880, width: 480, x: 1400, y: 150 },
      minWidth: 360,
      source: { height: 2160, width: 3840 },
      workArea,
    });
    expect(next.x + next.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(next.y).toBeGreaterThanOrEqual(workArea.y);
    expect(next.y + next.height).toBeLessThanOrEqual(workArea.y + workArea.height);
  });

  it('never goes narrower than the window minimum', () => {
    const next = fitViewerBounds({
      chromeHeight: CHROME,
      current: { height: 880, width: 480, x: 100, y: 100 },
      minWidth: 360,
      source: { height: 3000, width: 600 },
      workArea,
    });
    expect(next.width).toBe(360);
  });
});
