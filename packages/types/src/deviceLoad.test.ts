import { describe, expect, it } from 'vitest';

import { deviceLoadState, deviceRunCap, deviceSpareRuns } from './deviceLoad';

describe('deviceRunCap', () => {
  it('scales with the cores and never drops below two runs', () => {
    expect([14, 18, 2].map(deviceRunCap)).toEqual([8, 11, 2]);
  });

  it('has no cap for a machine that never said how many cores it has', () => {
    expect(deviceRunCap(null)).toBeNull();
  });
});

describe('deviceSpareRuns', () => {
  it('counts up to where the machine turns busy, not up to its cap', () => {
    expect(deviceSpareRuns({ cap: 8, runs: 1 })).toBe(5);
    expect(deviceSpareRuns({ cap: 8, runs: 7 })).toBe(0);
    expect(deviceSpareRuns({ cap: null, runs: 0 })).toBe(0);
  });
});

describe('deviceLoadState', () => {
  it.each([
    [{ cap: 8, loadPercent: 30, runs: 2 }, 'idle'],
    [{ cap: 8, loadPercent: 30, runs: 6 }, 'busy'],
    [{ cap: 8, loadPercent: 120, runs: 0 }, 'busy'],
    [{ cap: 8, loadPercent: 30, runs: 8 }, 'full'],
    // One heavy build can fill a machine that carries a single run.
    [{ cap: 8, loadPercent: 240, runs: 1 }, 'full'],
    // Without a reading it is never called idle, so nothing is moved onto it.
    [{ cap: 8, loadPercent: null, runs: 0 }, 'unknown'],
    [{ cap: null, loadPercent: null, runs: 3 }, 'unknown'],
  ] as const)('%o is %s', (load, state) => {
    expect(deviceLoadState(load)).toBe(state);
  });
});
