import { describe, expect, it } from 'vitest';

import { formatDictationClock, getDictationTimerState } from './timer';

describe('dictation timer', () => {
  it('formats minutes and seconds', () => {
    expect(formatDictationClock(0)).toBe('0:00');
    expect(formatDictationClock(65_000)).toBe('1:05');
    expect(formatDictationClock(300_000)).toBe('5:00');
    expect(formatDictationClock(29_100)).toBe('0:30');
  });

  it('counts up, then turns into a countdown for the last 30 seconds', () => {
    const base = { maxDurationMs: 300_000, startedAt: 1000 };

    expect(getDictationTimerState({ ...base, now: 1000 + 42_500 })).toEqual({
      elapsedMs: 42_000,
      remainingMs: 257_500,
      warning: false,
    });
    expect(getDictationTimerState({ ...base, now: 1000 + 271_000 })).toMatchObject({
      remainingMs: 29_000,
      warning: true,
    });
    expect(getDictationTimerState({ ...base, now: 1000 + 400_000 })).toMatchObject({
      remainingMs: 0,
      warning: true,
    });
  });
});
