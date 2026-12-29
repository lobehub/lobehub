import { findDueOccurrence } from '@lobechat/utils/cronEval';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { nextScheduleFiring } from './helpers';

describe('nextScheduleFiring for daily tasks', () => {
  const timezone = 'America/New_York';

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['spring forward', '2026-03-08T01:00Z', '0 9 * * *', '2026-03-08T13:00Z'],
    ['fall back', '2026-11-01T00:00Z', '0 9 * * *', '2026-11-01T14:00Z'],
    ['a skipped local time', '2026-03-08T05:00Z', '30 2 * * *', '2026-03-09T06:30Z'],
    ['the first repeated time', '2026-11-01T04:00Z', '30 1 * * *', '2026-11-01T05:30Z'],
    ['between repeated times', '2026-11-01T05:45Z', '30 1 * * *', '2026-11-02T06:30Z'],
    ['during the repeated hour', '2026-11-01T06:15Z', '30 1 * * *', '2026-11-02T06:30Z'],
    ['the exact scheduled time', '2026-11-05T14:00Z', '0 9 * * *', '2026-11-06T14:00Z'],
  ])('matches the dispatcher for %s', (_, now, cronPattern, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const currentTime = new Date(expected);

    expect(nextScheduleFiring(cronPattern, timezone)?.toDate()).toEqual(currentTime);
    expect(findDueOccurrence({ cronPattern, currentTime, timezone })).toEqual(currentTime);
  });

  it('keeps a preview for a custom cron with multiple slots in the skipped hour', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-08T05:00Z'));

    expect(nextScheduleFiring('0,30 2 * * *', timezone)).not.toBeNull();
  });

  it('preserves the scheduled minute in a zone with a fractional offset', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-08T01:00Z'));

    expect(nextScheduleFiring('17 9 * * *', 'Asia/Kathmandu')?.toDate()).toEqual(
      new Date('2026-03-08T03:32Z'),
    );
  });
});
