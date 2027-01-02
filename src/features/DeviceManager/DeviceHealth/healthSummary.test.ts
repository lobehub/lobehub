import { describe, expect, it } from 'vitest';

import { summarizeHealth } from './healthSummary';

const BUCKET = 5 * 60_000;
const to = 1000 * BUCKET;

/** One point per entry, oldest first, ending at `to`; `null` leaves the bucket empty. */
const series = (cpu: (number | null)[], extra: Record<string, unknown> = {}) =>
  ({
    bucketMs: BUCKET,
    cpuCount: 8,
    from: to - (cpu.length - 1) * BUCKET,
    memoryTotalBytes: 100,
    points: cpu.flatMap((value, i) =>
      value === null
        ? []
        : [
            {
              connected: true,
              cpuPercent: value,
              load1: 1,
              memoryPercent: 30,
              observedAt: to - (cpu.length - 1 - i) * BUCKET,
              ...extra,
            },
          ],
    ),
    to,
  }) as any;

describe('summarizeHealth', () => {
  it('has nothing to say before the device has reported', () => {
    expect(summarizeHealth(series([null, null]), to)).toBeNull();
  });

  it('calls a machine that never got busy calm', () => {
    expect(summarizeHealth(series([10, 20, 30, 40]), to)).toEqual({
      busyMinutes: 0,
      busyPeriods: 0,
      kind: 'calm',
      windowHours: 0,
    });
  });

  it('counts separate busy stretches and the time they took', () => {
    // busy, busy, calm, busy, calm: two stretches, three buckets.
    const summary = summarizeHealth(series([90, 85, 20, 97, 20]), to);
    expect(summary).toMatchObject({ busyMinutes: 15, busyPeriods: 2, kind: 'calm' });
  });

  it('says busy now when the newest fresh reading is high', () => {
    expect(summarizeHealth(series([20, 20, 96]), to)).toMatchObject({
      kind: 'busy',
      level: 'critical',
    });
  });

  it('does not call a stale high reading busy now', () => {
    const later = to + 2 * BUCKET + 10 * 60_000;
    expect(summarizeHealth(series([20, 20, 96]), later)).toMatchObject({ kind: 'calm' });
  });

  it('counts load against its own, higher thresholds', () => {
    // load1 of 9 on 8 cores is 112%: high load, though CPU is calm.
    expect(summarizeHealth(series([20, 20], { load1: 9 }), to)).toMatchObject({ kind: 'busy' });
    expect(summarizeHealth(series([20, 20], { load1: 7 }), to)).toMatchObject({ kind: 'calm' });
  });

  it('measures the window in hours', () => {
    const twelveHours = Array.from({ length: 145 }, () => 10);
    expect(summarizeHealth(series(twelveHours), to)).toMatchObject({ windowHours: 12 });
  });
});
