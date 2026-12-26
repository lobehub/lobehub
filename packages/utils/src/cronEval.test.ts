import { describe, expect, it } from 'vitest';

import {
  findDueOccurrence,
  findUpcomingOccurrence,
  hasSameScheduleMinute,
  isCronOccurrence,
  isExecutionTime,
  isPreciseSchedulePattern,
  parseCronWeekdays,
  snapScheduleToStandardMinute,
  validateCronPattern,
  validateScheduleUpdate,
} from './cronEval';

const SHANGHAI = 'Asia/Shanghai';

const utc = (iso: string) => new Date(`${iso}Z`);
/** Build a UTC `Date` representing the given local wall-clock time in Shanghai (UTC+8). */
const shanghaiLocal = (iso: string) => new Date(`${iso}+08:00`);

describe('isExecutionTime', () => {
  describe('daily pattern — manual-trigger-before-scheduled-tick (regression)', () => {
    // Bug: when a user manually triggers a scheduled task earlier in the day,
    // `lastHeartbeatAt` advances. The dispatcher used to dedup by "same
    // calendar day", which made it skip the scheduled tick later that same
    // day. The fix is to dedup against today's scheduled target time, so a
    // pre-target manual run no longer eats the upcoming tick.

    it('fires daily 21:00 tick even if user manually triggered at 18:00 (UTC)', () => {
      // Daily at 21:00 UTC; manual run earlier today at 18:00.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T21:00:00'),
          lastExecutedAt: utc('2026-04-29T18:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });

    it('fires daily 21:00 tick if manual trigger was at 18:00 local Shanghai', () => {
      // Same scenario but in Asia/Shanghai timezone.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: shanghaiLocal('2026-04-29T21:00:00'),
          lastExecutedAt: shanghaiLocal('2026-04-29T18:00:00'),
          timezone: SHANGHAI,
        }),
      ).toBe(true);
    });

    it('fires the 7:30 daily tick when manual trigger happened at 06:00 same morning', () => {
      expect(
        isExecutionTime({
          cronPattern: '30 7 * * *',
          currentTime: utc('2026-04-29T07:30:00'),
          lastExecutedAt: utc('2026-04-29T06:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });
  });

  describe('daily pattern — dedup must still hold', () => {
    it('does NOT re-fire 30 minutes after the scheduled tick already ran', () => {
      // Scheduled tick fired at 21:00; dispatcher checks again at 21:30.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T21:30:00'),
          lastExecutedAt: utc('2026-04-29T21:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('does NOT fire if user manually ran AFTER the scheduled target same day', () => {
      // Manual run at 22:00 covers today's 21:00 scheduled run; do not refire.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T22:30:00'),
          lastExecutedAt: utc('2026-04-29T22:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('fires next day at 21:00 after running yesterday at 21:00', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-30T21:00:00'),
          lastExecutedAt: utc('2026-04-29T21:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });
  });

  describe('daily pattern — catch-up after missed scheduled time', () => {
    it('catches up a missed 21:00 tick within the grace window', () => {
      // Last run was yesterday at 21:00; the 21:00 and 21:05 ticks were lost.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T21:10:00'),
          lastExecutedAt: utc('2026-04-28T21:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });

    it('does NOT replay a 21:00 occurrence two hours late — waits for the next one', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T23:00:00'),
          lastExecutedAt: utc('2026-04-28T21:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('does NOT catch-up after manual run already covered today (manual at 22:00, dispatcher at 23:00)', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T23:00:00'),
          lastExecutedAt: utc('2026-04-29T22:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });
  });

  describe('hourly / interval patterns', () => {
    it('every-hour-at-:00 does not refire on the next tick of the same hour', () => {
      // The 15:00 occurrence already ran at 15:00:03; the 15:05 tick must skip.
      expect(
        isExecutionTime({
          cronPattern: '0 * * * *',
          currentTime: utc('2026-04-29T15:05:00'),
          lastExecutedAt: utc('2026-04-29T15:00:03'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('every-hour-at-:00 still fires 15:00 after a manual run at 14:30', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 * * * *',
          currentTime: utc('2026-04-29T15:00:00'),
          lastExecutedAt: utc('2026-04-29T14:30:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });

    it('every-hour-at-:00 fires after 60 minutes since last run', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 * * * *',
          currentTime: utc('2026-04-29T15:00:00'),
          lastExecutedAt: utc('2026-04-29T14:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });

    it('*/30 pattern dedups within its 30-minute window', () => {
      expect(
        isExecutionTime({
          cronPattern: '*/30 * * * *',
          currentTime: utc('2026-04-29T15:15:00'),
          lastExecutedAt: utc('2026-04-29T15:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });
  });

  describe('weekly pattern', () => {
    it('weekly Wed 21:00: fires Wednesday after manual Wed-morning trigger', () => {
      // 2026-04-29 is a Wednesday (weekday=3).
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * 3',
          currentTime: utc('2026-04-29T21:00:00'),
          lastExecutedAt: utc('2026-04-29T08:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
    });

    it('weekly Wed 21:00: does NOT fire on Thursday', () => {
      // 2026-04-30 is Thursday.
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * 3',
          currentTime: utc('2026-04-30T21:00:00'),
          lastExecutedAt: utc('2026-04-22T21:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });
  });

  describe('full cron semantics', () => {
    it('honours day-of-month and month fields', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 9 1 5 *',
          currentTime: utc('2026-05-01T09:00:00'),
          lastExecutedAt: null,
          timezone: 'UTC',
        }),
      ).toBe(true);
      expect(
        isExecutionTime({
          cronPattern: '0 9 1 5 *',
          currentTime: utc('2026-05-02T09:00:00'),
          lastExecutedAt: null,
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('treats a weekday range as every day in the range', () => {
      // 2026-04-30 is a Thursday.
      expect(
        isExecutionTime({
          cronPattern: '0 9 * * 1-5',
          currentTime: utc('2026-04-30T09:00:00'),
          lastExecutedAt: utc('2026-04-29T09:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(true);
      // 2026-05-02 is a Saturday.
      expect(
        isExecutionTime({
          cronPattern: '0 9 * * 1-5',
          currentTime: utc('2026-05-02T09:00:00'),
          lastExecutedAt: utc('2026-05-01T09:00:00'),
          timezone: 'UTC',
        }),
      ).toBe(false);
    });

    it('fires each occurrence of a minute-offset pattern once, at or after the target', () => {
      const tick = (time: string, last: string) =>
        isExecutionTime({
          cronPattern: '30 14 * * *',
          currentTime: utc(time),
          lastExecutedAt: utc(last),
          timezone: 'UTC',
        });
      expect(tick('2026-04-29T14:25:00', '2026-04-28T14:30:00')).toBe(false);
      expect(tick('2026-04-29T14:30:00', '2026-04-28T14:30:00')).toBe(true);
      expect(tick('2026-04-29T14:35:00', '2026-04-29T14:30:05')).toBe(false);
    });

    it('never fires an invalid pattern or timezone', () => {
      for (const [cronPattern, timezone] of [
        ['0 9 * *', 'UTC'],
        ['0 0 9 * * *', 'UTC'],
        ['61 9 * * *', 'UTC'],
        ['0 9 * * *', 'Mars/Base'],
      ] as const) {
        expect(
          isExecutionTime({
            cronPattern,
            currentTime: utc('2026-04-29T09:00:00'),
            lastExecutedAt: null,
            timezone,
          }),
        ).toBe(false);
      }
    });
  });

  describe('validateCronPattern', () => {
    it('previews the next runs in the pattern timezone', () => {
      const result = validateCronPattern('45 11 * * 1-5', 'Asia/Ho_Chi_Minh', {
        from: utc('2026-09-25T05:00:00'),
      });
      expect(result).toEqual({
        nextRuns: [
          utc('2026-09-28T04:45:00'),
          utc('2026-09-29T04:45:00'),
          utc('2026-09-30T04:45:00'),
        ],
        valid: true,
      });
    });

    it('previews a one-shot date on its actual date', () => {
      const result = validateCronPattern('0 10 27 9 *', SHANGHAI, {
        count: 1,
        from: utc('2026-09-20T03:15:55'),
      });
      expect(result).toEqual({ nextRuns: [utc('2026-09-27T02:00:00')], valid: true });
    });

    it.each([
      ['0 9 * *', 'UTC', /expected 5 fields/],
      ['0 0 9 * * *', 'UTC', /expected 5 fields/],
      ['@daily', 'UTC', /expected 5 fields/],
      ['61 9 * * *', 'UTC', /61/],
      ['0 0 30 2 *', 'UTC', /day of month/],
      ['0 9 * * *', 'Mars/Base', /unknown timezone/],
    ])('rejects %s (%s)', (pattern, timezone, error) => {
      const result = validateCronPattern(pattern, timezone);
      expect(result.valid).toBe(false);
      expect(!result.valid && result.error).toMatch(error);
    });
  });

  describe('null / first-run handling', () => {
    it('fires when there is no lastExecutedAt and clock matches', () => {
      expect(
        isExecutionTime({
          cronPattern: '0 21 * * *',
          currentTime: utc('2026-04-29T21:00:00'),
          lastExecutedAt: null,
          timezone: 'UTC',
        }),
      ).toBe(true);
    });
  });
});

describe('isExecutionTime — arming lower bound', () => {
  it('does NOT fire an occurrence that predates arming (09:00 slot, armed 09:05, 09:10 tick)', () => {
    expect(
      isExecutionTime({
        armedAt: utc('2026-04-29T09:05:00'),
        cronPattern: '0 9 * * *',
        currentTime: utc('2026-04-29T09:10:00'),
        lastExecutedAt: null,
        timezone: 'UTC',
      }),
    ).toBe(false);
  });

  it('does NOT replay the slot just before a re-arm when the last run is older', () => {
    expect(
      isExecutionTime({
        armedAt: utc('2026-04-29T09:05:00'),
        cronPattern: '0 9 * * *',
        currentTime: utc('2026-04-29T09:10:00'),
        lastExecutedAt: utc('2026-04-27T09:00:00'),
        timezone: 'UTC',
      }),
    ).toBe(false);
  });

  it('fires the first occurrence after arming', () => {
    expect(
      isExecutionTime({
        armedAt: utc('2026-04-29T08:55:00'),
        cronPattern: '0 9 * * *',
        currentTime: utc('2026-04-29T09:00:00'),
        lastExecutedAt: null,
        timezone: 'UTC',
      }),
    ).toBe(true);
  });

  it('fires the next day once the armed slot has passed', () => {
    expect(
      isExecutionTime({
        armedAt: utc('2026-04-29T09:05:00'),
        cronPattern: '0 9 * * *',
        currentTime: utc('2026-04-30T09:00:00'),
        lastExecutedAt: null,
        timezone: 'UTC',
      }),
    ).toBe(true);
  });
});

describe('isExecutionTime — grace window vs the 10-minute dispatcher', () => {
  it('still fires a 09:01 occurrence on the 09:20 tick when the 09:10 tick was missed', () => {
    expect(
      isExecutionTime({
        cronPattern: '1 9 * * *',
        currentTime: utc('2026-04-29T09:20:00'),
        lastExecutedAt: utc('2026-04-28T09:10:00'),
        timezone: 'UTC',
      }),
    ).toBe(true);
  });

  it('covers one missed tick plus jitter: a 09:01 occurrence on a late 09:20 tick (09:25)', () => {
    expect(
      isExecutionTime({
        cronPattern: '1 9 * * *',
        currentTime: utc('2026-04-29T09:25:00'),
        lastExecutedAt: utc('2026-04-28T09:10:00'),
        timezone: 'UTC',
      }),
    ).toBe(true);
  });

  it('does NOT replay an occurrence older than the grace window', () => {
    expect(
      isExecutionTime({
        cronPattern: '1 9 * * *',
        currentTime: utc('2026-04-29T09:40:00'),
        lastExecutedAt: utc('2026-04-28T09:10:00'),
        timezone: 'UTC',
      }),
    ).toBe(false);
  });
});

describe('findDueOccurrence', () => {
  it('identifies the occurrence each tick in the grace window would fire', () => {
    const input = { cronPattern: '0 9 * * *', timezone: 'UTC' };
    const occurrence = new Date('2026-09-21T09:00:00Z');

    // Every tick inside the grace window resolves to the same occurrence, so
    // the dispatcher can key a reservation on it.
    for (const tick of ['09:00', '09:10', '09:20']) {
      expect(
        findDueOccurrence({ ...input, currentTime: new Date(`2026-09-21T${tick}:00Z`) }),
      ).toEqual(occurrence);
    }
    // Once reserved, later ticks see it as covered.
    expect(
      findDueOccurrence({
        ...input,
        currentTime: new Date('2026-09-21T09:10:00Z'),
        lastExecutedAt: occurrence,
      }),
    ).toBeNull();
  });
});

describe('validateScheduleUpdate', () => {
  const from = new Date('2026-09-26T00:00:00Z');

  it('ignores patches that do not touch the schedule', () => {
    expect(validateScheduleUpdate({ pattern: '0 0 9 * * *' }, {})).toBeUndefined();
    expect(
      validateScheduleUpdate({ pattern: '0 0 9 * * *' }, { automationMode: 'heartbeat' }),
    ).toBeUndefined();
  });

  it('checks a pattern-only change against the stored timezone', () => {
    expect(
      validateScheduleUpdate(
        { pattern: '0 9 * * *', timezone: 'Mars/Base' },
        { schedulePattern: '0 10 * * *' },
      ),
    ).toEqual({ error: 'unknown timezone "Mars/Base"', valid: false });
  });

  it('re-checks the stored pair when schedule mode is enabled', () => {
    expect(
      validateScheduleUpdate(
        { pattern: '0 0 9 * * *', timezone: 'UTC' },
        { automationMode: 'schedule' },
      ),
    ).toMatchObject({ valid: false });
  });

  it('previews the resulting schedule when it is valid', () => {
    expect(
      validateScheduleUpdate(
        { pattern: '0 9 * * *', timezone: 'UTC' },
        { scheduleTimezone: 'Asia/Shanghai' },
        { count: 1, from },
      ),
    ).toEqual({ preview: 'next runs (Asia/Shanghai) → Sat 2026-09-26 09:00', valid: true });
  });

  it('rejects an invalid timezone even when no pattern is set', () => {
    expect(validateScheduleUpdate(null, { scheduleTimezone: 'Mars/Base' })).toMatchObject({
      valid: false,
    });
    expect(validateScheduleUpdate(null, { scheduleTimezone: null })).toBeUndefined();
  });
});

describe('findUpcomingOccurrence', () => {
  const at = (currentTime: string, cronPattern: string, extra = {}) =>
    findUpcomingOccurrence({
      cronPattern,
      currentTime: utc(currentTime),
      timezone: 'UTC',
      ...extra,
    });

  it('finds an occurrence before the next tick', () => {
    expect(at('2026-09-21T09:10:00', '17 9 * * *')).toEqual(utc('2026-09-21T09:17:00'));
  });

  it('honors the pattern timezone', () => {
    expect(
      findUpcomingOccurrence({
        cronPattern: '17 9 * * *',
        currentTime: utc('2026-09-21T01:10:00'),
        timezone: SHANGHAI,
      }),
    ).toEqual(utc('2026-09-21T01:17:00'));
  });

  it('leaves the next tick boundary to that tick', () => {
    expect(at('2026-09-21T09:10:00', '20 9 * * *')).toBeNull();
  });

  it('ignores an occurrence after the next tick', () => {
    expect(at('2026-09-21T09:10:00', '25 9 * * *')).toBeNull();
  });

  it('does not take the current minute again', () => {
    expect(at('2026-09-21T09:17:00', '17 9 * * *')).toBeNull();
  });

  it('skips an occurrence already covered', () => {
    expect(
      at('2026-09-21T09:10:00', '17 9 * * *', { lastExecutedAt: utc('2026-09-21T09:17:00') }),
    ).toBeNull();
  });

  it('never fires an invalid pattern', () => {
    expect(at('2026-09-21T09:10:00', 'not a cron')).toBeNull();
  });
});

describe('isCronOccurrence', () => {
  it('matches only instants of the pattern in its timezone', () => {
    expect(isCronOccurrence('17 9 * * *', SHANGHAI, utc('2026-09-21T01:17:00'))).toBe(true);
    expect(isCronOccurrence('17 9 * * *', 'UTC', utc('2026-09-21T01:17:00'))).toBe(false);
  });

  it('treats invalid input as no occurrence', () => {
    expect(isCronOccurrence('nope', 'UTC', utc('2026-09-21T01:17:00'))).toBe(false);
    expect(isCronOccurrence('17 9 * * *', 'UTC', new Date('invalid'))).toBe(false);
  });
});

describe('isPreciseSchedulePattern', () => {
  it.each(['0 9 * * *', '30 9 * * *', '00 9 * * *', '0,30 * * * *', '* * * * *', '*/15 * * * *'])(
    'does not count %s',
    (pattern) => {
      expect(isPreciseSchedulePattern(pattern)).toBe(false);
    },
  );

  it.each(['17 9 * * *', '0,17 9 * * *', '17-17 9 * * *', '17/60 9 * * *', '59 * * * *'])(
    'counts %s',
    (pattern) => {
      expect(isPreciseSchedulePattern(pattern)).toBe(true);
    },
  );
});

describe('hasSameScheduleMinute', () => {
  it('compares only the minute field', () => {
    expect(hasSameScheduleMinute('17 9 * * *', ' 17 10 * * 1')).toBe(true);
    expect(hasSameScheduleMinute('17 9 * * *', '18 9 * * *')).toBe(false);
  });
});

describe('snapScheduleToStandardMinute', () => {
  it.each([
    ['17 9 * * 1', '30 9 * * 1'],
    ['14 9 * * *', '0 9 * * *'],
    ['45 9 * * *', '0 9 * * *'],
  ])('moves %s to %s', (pattern, expected) => {
    expect(snapScheduleToStandardMinute(pattern)).toBe(expected);
  });

  it('leaves standard and interval patterns alone', () => {
    expect(snapScheduleToStandardMinute('30 9 * * *')).toBe('30 9 * * *');
    expect(snapScheduleToStandardMinute('*/15 * * * *')).toBe('*/15 * * * *');
  });
});

describe('parseCronWeekdays', () => {
  it('expands weekday names, ranges, lists, steps, and Sunday alias 7', () => {
    expect(parseCronWeekdays('30 9 * * MON-FRI')).toEqual([1, 2, 3, 4, 5]);
    expect(parseCronWeekdays('30 9 * * 1-5/2')).toEqual([1, 3, 5]);
    expect(parseCronWeekdays('30 9 * * 6-7')).toEqual([0, 6]);
  });

  it('returns an empty array for qualified or invalid weekday fields', () => {
    expect(parseCronWeekdays('30 9 * * FRI#2')).toEqual([]);
    expect(parseCronWeekdays('30 9 * * 5L')).toEqual([]);
    expect(parseCronWeekdays('30 9 * * MON-INVALID')).toEqual([]);
    expect(parseCronWeekdays('invalid')).toEqual([]);
  });
});

describe('local times skipped when the clocks go forward', () => {
  /** Occurrences fired over a window by a dispatcher that ticks every 10 minutes. */
  const runs = (cronPattern: string, timezone: string, from: string, to: string) => {
    const fired: string[] = [];
    let lastExecutedAt: Date | null = null;
    for (let now = utc(from).getTime(); now < utc(to).getTime(); now += 10 * 60_000) {
      const scan = { cronPattern, currentTime: new Date(now), lastExecutedAt, timezone };
      const occurrence = findDueOccurrence(scan);
      if (!occurrence) continue;
      lastExecutedAt = occurrence;
      fired.push(occurrence.toISOString());
    }
    return fired;
  };
  // Local 14 March 2027 in New York: 01:59 EST is followed by 03:00 EDT.
  const newYork = (cronPattern: string) =>
    runs(cronPattern, 'America/New_York', '2027-03-14T05:00:00', '2027-03-15T04:00:00');

  it.each([
    ['0 2 * * *', '2027-03-14T07:00:00.000Z'],
    ['30 2 * * *', '2027-03-14T07:30:00.000Z'],
    ['0 3 * * *', '2027-03-14T07:00:00.000Z'],
    ['0 2,3 * * *', '2027-03-14T07:00:00.000Z'],
  ])('runs %s once, when the previewed next run says', (cronPattern, expected) => {
    expect(newYork(cronPattern)).toEqual([expected]);
    expect(
      validateCronPattern(cronPattern, 'America/New_York', {
        count: 1,
        from: utc('2027-03-14T05:00:00'),
      }),
    ).toEqual({ nextRuns: [new Date(expected)], valid: true });
  });

  it('moves the time by the size of the jump, not by a fixed hour', () => {
    // Lord Howe Island skips only 02:00 to 02:30, so 02:15 becomes 02:45.
    expect(
      runs('15 2 * * *', 'Australia/Lord_Howe', '2027-10-02T13:30:00', '2027-10-03T13:00:00'),
    ).toEqual(['2027-10-02T15:45:00.000Z']);
  });

  it('keeps the weekday of a skipped midnight', () => {
    // Santiago skips 00:00 to 01:00 on Sunday 5 September 2027.
    const santiago = (cronPattern: string) =>
      runs(cronPattern, 'America/Santiago', '2027-09-05T04:00:00', '2027-09-06T03:00:00');
    expect(santiago('0 0 * * 0')).toEqual(['2027-09-05T04:00:00.000Z']);
    expect(santiago('0 0 * * 6')).toEqual([]);
  });

  it('adds no extra run to a pattern that runs every hour', () => {
    expect(
      runs('15 * * * *', 'Australia/Lord_Howe', '2027-10-02T15:20:00', '2027-10-02T17:00:00'),
    ).toEqual(['2027-10-02T16:15:00.000Z']);
  });

  it('is recognised by the exact-minute lookup and the reservation check', () => {
    const at = { cronPattern: '17 2 * * *', timezone: 'America/New_York' };
    expect(findUpcomingOccurrence({ ...at, currentTime: utc('2027-03-14T07:10:00') })).toEqual(
      utc('2027-03-14T07:17:00'),
    );
    expect(isCronOccurrence('17 2 * * *', at.timezone, utc('2027-03-14T07:17:00'))).toBe(true);
    expect(isCronOccurrence('17 2 * * *', at.timezone, utc('2027-03-14T08:17:00'))).toBe(false);
  });
});
