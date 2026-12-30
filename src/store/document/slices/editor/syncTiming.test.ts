import { describe, expect, it } from 'vitest';

import { estimateBodyBytes, getAutoSaveTiming, getDeferredSyncTiming } from './syncTiming';

describe('getAutoSaveTiming', () => {
  it('keeps the 1 s / 5 s autosave for an ordinary page', () => {
    expect(getAutoSaveTiming({ bytes: 40_000, durationMs: 80 })).toEqual({
      maxWait: 5000,
      wait: 1000,
    });
  });

  it('saves a 19 MB page at most about every 38 s while the user keeps typing', () => {
    expect(getAutoSaveTiming({ bytes: 19_000_000, durationMs: 1100 })).toEqual({
      maxWait: 38_000,
      wait: 9500,
    });
  });

  it('waits longer after a slow save', () => {
    expect(getAutoSaveTiming({ bytes: 3_000_000, durationMs: 2500 }).maxWait).toBe(50_000);
  });

  it('never waits more than 10 s after the last edit or 60 s in total', () => {
    expect(getAutoSaveTiming({ bytes: 200_000_000, durationMs: 20_000 })).toEqual({
      maxWait: 60_000,
      wait: 10_000,
    });
  });
});

describe('estimateBodyBytes', () => {
  it('estimates from the stored Markdown', () => {
    expect(estimateBodyBytes(1_000_000)).toBe(4_000_000);
  });

  it('estimates a page with no Markdown yet from its load-time JSON export', () => {
    expect(estimateBodyBytes(0, 200)).toBe(12_000_000);
  });
});

describe('getDeferredSyncTiming', () => {
  it('reads a short page soon after the user pauses', () => {
    expect(getDeferredSyncTiming(2)).toEqual({ maxWait: 2000, wait: 300 });
  });

  it('reads a page whose read takes a second once a pause is four times that long', () => {
    expect(getDeferredSyncTiming(1000)).toEqual({ maxWait: 40_000, wait: 4000 });
  });
});
