import { describe, expect, it } from 'vitest';

import { formatResetAt } from './formatResetAt';

// Friday 2026-12-11 08:30 UTC
const RESETS_AT = Date.UTC(2026, 11, 11, 8, 30) / 1000;

describe('formatResetAt', () => {
  it('returns undefined without a reset time', () => {
    expect(formatResetAt(undefined, 'en-US')).toBeUndefined();
  });

  it('formats the reset time in the given timezone', () => {
    expect(formatResetAt(RESETS_AT, 'en-US', 'Asia/Shanghai')).toBe('Fri 4:30 PM');
    expect(formatResetAt(RESETS_AT, 'en-US', 'America/Los_Angeles')).toBe('Fri 12:30 AM');
  });

  it('defaults to the viewer local timezone', () => {
    const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    expect(formatResetAt(RESETS_AT, 'en-US')).toBe(
      formatResetAt(RESETS_AT, 'en-US', localTimeZone),
    );
  });
});
