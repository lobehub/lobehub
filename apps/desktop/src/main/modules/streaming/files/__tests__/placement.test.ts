import { describe, expect, it, vi } from 'vitest';

import { dropTargetFor, pointInFrame } from '../placement';

describe('dropTargetFor', () => {
  const frame = { height: 1000, width: 2000, x: 0, y: 0 };
  const chat = { app: 'Telegram', frame: { height: 500, width: 1000, x: 500, y: 250 }, id: 7 };

  it('names the window under the point and where it is on the picture', () => {
    const windowAt = (x: number, y: number) => (x === 999.5 && y === 499.5 ? chat : null);
    expect(dropTargetFor({ allowed: true, frame, point: { x: 0.5, y: 0.5 }, windowAt })).toEqual({
      app: 'Telegram',
      droppable: true,
      rect: { height: 0.5, width: 0.5, x: 0.25, y: 0.25 },
      type: 'drop-target',
    });
  });

  it('keeps only the part of a window that is on the picture', () => {
    const off = { app: 'Notes', frame: { height: 1000, width: 1000, x: 1500, y: -500 }, id: 8 };
    expect(
      dropTargetFor({ allowed: true, frame, point: { x: 0.9, y: 0.1 }, windowAt: () => off }).rect,
    ).toEqual({ height: 0.5, width: 0.25, x: 0.75, y: 0 });
  });

  it('drops on the desktop where no window is, and nowhere for a viewer that may not', () => {
    expect(
      dropTargetFor({ allowed: true, frame, point: { x: 0, y: 0 }, windowAt: () => null }),
    ).toEqual({ droppable: true, type: 'drop-target' });
    const windowAt = vi.fn(() => chat);
    expect(dropTargetFor({ allowed: false, frame, point: { x: 0.5, y: 0.5 }, windowAt })).toEqual({
      droppable: false,
      type: 'drop-target',
    });
    expect(
      dropTargetFor({ allowed: true, frame: null, point: { x: 0.5, y: 0.5 }, windowAt }),
    ).toEqual({ droppable: false, type: 'drop-target' });
    expect(windowAt).not.toHaveBeenCalled();
  });
});

describe('pointInFrame', () => {
  it('maps a point of the picture into the frame on whichever display it is', () => {
    const frame = { height: 801, width: 1201, x: -1200, y: 100 };
    expect(pointInFrame(frame, { x: 0, y: 0 })).toEqual({ x: -1200, y: 100 });
    expect(pointInFrame(frame, { x: 0.5, y: 0.25 })).toEqual({ x: -600, y: 300 });
    expect(pointInFrame(frame, { x: 1, y: 1 })).toEqual({ x: 0, y: 900 });
  });

  it('keeps a point outside the picture on its edge', () => {
    const frame = { height: 101, width: 101, x: 0, y: 0 };
    expect(pointInFrame(frame, { x: -0.5, y: 2 })).toEqual({ x: 0, y: 100 });
  });
});
