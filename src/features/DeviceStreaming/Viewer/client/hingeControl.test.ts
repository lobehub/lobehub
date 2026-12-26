import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HingeControl } from './hingeControl';

describe('HingeControl', () => {
  let sent: number[];
  let hinge: HingeControl;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    sent = [];
    hinge = new HingeControl((angle) => sent.push(angle));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('starts at rest in the way the first picture shows it, without folding the device', () => {
    hinge.showing(true);
    expect(hinge.getAngle()).toBe(180);
    expect(hinge.isOpen()).toBe(true);
    vi.runAllTimers();
    expect(sent).toEqual([]);
  });

  it('follows the slider at once and sends a dragged angle no more than every frame or so', () => {
    hinge.showing(false);
    for (let angle = 1; angle <= 100; angle++) hinge.set(angle);
    expect(hinge.getAngle()).toBe(100);
    vi.runAllTimers();
    expect(sent).toEqual([100]);
  });

  it('sends the end of a toggle right away and folds the model there', () => {
    hinge.showing(false);
    hinge.toggle();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([180]);
    expect(hinge.getAngle()).toBeGreaterThan(0);
    expect(hinge.getAngle()).toBeLessThan(180);
    vi.advanceTimersByTime(1000);
    expect(hinge.getAngle()).toBe(180);
  });

  it('follows a device folded by someone else', () => {
    hinge.showing(false);
    vi.advanceTimersByTime(5000);
    hinge.showing(true);
    vi.advanceTimersByTime(1000);
    expect(hinge.getAngle()).toBe(180);
    expect(sent).toEqual([]);
  });

  it('keeps an angle at which the device may show either display', () => {
    hinge.showing(true);
    hinge.set(75);
    vi.advanceTimersByTime(5000);
    hinge.showing(false);
    vi.advanceTimersByTime(1000);
    expect(hinge.getAngle()).toBe(75);
  });

  it('is not turned back by the display switching after its own command', () => {
    hinge.showing(false);
    hinge.toggle();
    vi.advanceTimersByTime(100);
    hinge.toggle();
    vi.advanceTimersByTime(300);
    hinge.showing(true);
    vi.advanceTimersByTime(1000);
    expect(hinge.getAngle()).toBe(0);
  });
});
