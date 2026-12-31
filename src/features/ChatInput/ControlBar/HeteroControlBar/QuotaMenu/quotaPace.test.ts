import { describe, expect, it } from 'vitest';

import { computeQuotaPace, pickPaceNote } from './quotaPace';

const NOW = Date.UTC(2026, 11, 31, 8, 30);
const HOUR = 3_600_000;
const WEEK_MINUTES = 10_080;
/** Resets in 2d 5h, so 4d 19h (115h, 68.45%) of the week has gone by. */
const WEEK_RESETS_AT = NOW + 53 * HOUR;

const weekly = (usedPercent: number, resetsAt: number | null = WEEK_RESETS_AT) => ({
  resetsAt,
  usedPercent,
  windowMinutes: WEEK_MINUTES,
});

describe('computeQuotaPace', () => {
  it('forecasts when a window that burns ahead of the clock runs out', () => {
    const pace = computeQuotaPace(weekly(88), NOW);

    expect(pace?.startsAt).toBe(NOW - 115 * HOUR);
    expect(pace?.elapsedPercent).toBeCloseTo(68.45, 2);
    expect(pace?.aheadBy).toBeCloseTo(19.55, 2);
    // 88% took 115h, so the last 12% lasts 12 * 115 / 88 = 15.68h.
    expect(pace?.forecast).toEqual({ kind: 'runsOut', runsOutAt: NOW + (12 * 115 * HOUR) / 88 });
  });

  it('says a window under the clock lasts until it resets', () => {
    expect(computeQuotaPace(weekly(42), NOW)?.forecast).toEqual({ kind: 'lasts' });
  });

  it('treats a window less than 5 points ahead as on pace', () => {
    expect(computeQuotaPace(weekly(72), NOW)?.forecast).toEqual({ kind: 'lasts' });
    expect(computeQuotaPace(weekly(74), NOW)?.forecast?.kind).toBe('runsOut');
  });

  it.each([
    ['less than 10% of the window has gone by', weekly(60, NOW + 160 * HOUR)],
    ['less than 5% is used', weekly(4)],
  ])('keeps the tick but gives no forecast when %s', (_, window) => {
    const pace = computeQuotaPace(window, NOW);

    expect(pace).not.toBeNull();
    expect(pace?.forecast).toBeNull();
  });

  it.each([
    ['the window has no reset time', weekly(50, null)],
    ['the reset has already passed', weekly(50, NOW - HOUR)],
    ['the window is used up', weekly(100)],
    ['the window has no length', { resetsAt: WEEK_RESETS_AT, usedPercent: 50, windowMinutes: 0 }],
    ['there is no window', null],
  ])('has no pace when %s', (_, window) => {
    expect(computeQuotaPace(window, NOW)).toBeNull();
  });
});

describe('pickPaceNote', () => {
  const session = (usedPercent: number, resetsInHours: number) => ({
    resetsAt: NOW + resetsInHours * HOUR,
    usedPercent,
    windowMinutes: 300,
  });

  it('points at the window that runs out first', () => {
    // Session: 64% in 2h10m, runs out in about 1h13m; weekly runs out in about 15.7h.
    const note = pickPaceNote(
      [
        { key: 'weekly', window: weekly(88) },
        { key: 'session', window: session(64, 2 + 50 / 60) },
      ],
      NOW,
    );

    expect(note?.key).toBe('session');
    expect(note?.kind).toBe('runsOut');
  });

  it('puts a used-up window before any forecast', () => {
    const note = pickPaceNote(
      [
        { key: 'weekly', window: weekly(88) },
        { key: 'session', window: session(100, 1) },
      ],
      NOW,
    );

    expect(note).toEqual({ key: 'session', kind: 'exhausted', resetsAt: NOW + HOUR });
  });

  it('says the busiest on-pace window lasts when nothing runs out early', () => {
    const note = pickPaceNote(
      [
        { key: 'session', window: session(20, 3) },
        { key: 'weekly', window: weekly(42) },
      ],
      NOW,
    );

    expect(note).toEqual({ key: 'weekly', kind: 'lasts', resetsAt: WEEK_RESETS_AT });
  });

  it('has nothing to say without a forecast or a used-up window', () => {
    expect(pickPaceNote([{ key: 'weekly', window: weekly(3) }], NOW)).toBeNull();
    expect(pickPaceNote([{ key: 'weekly', window: weekly(100, null) }], NOW)).toBeNull();
  });
});
