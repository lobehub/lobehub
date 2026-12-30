import { describe, expect, it } from 'vitest';

import { buildSentAt, formatSentAtTag } from './index';

describe('buildSentAt', () => {
  const now = new Date('2026-12-11T15:52:07.123Z');

  it('stamps the wall-clock time of the user timezone with its offset', () => {
    expect(buildSentAt(now, 'Asia/Shanghai')).toEqual({
      time: '2026-12-11T23:52:07+08:00',
      timezone: 'Asia/Shanghai',
    });
  });

  it('keeps half-hour and negative offsets', () => {
    expect(buildSentAt(now, 'Asia/Kolkata').time).toBe('2026-12-11T21:22:07+05:30');
    expect(buildSentAt(now, 'America/New_York').time).toBe('2026-12-11T10:52:07-05:00');
  });

  it('falls back to UTC for a missing or unknown timezone', () => {
    const utc = { time: '2026-12-11T15:52:07+00:00', timezone: 'UTC' };
    expect(buildSentAt(now)).toEqual(utc);
    expect(buildSentAt(now, null)).toEqual(utc);
    expect(buildSentAt(now, 'Not/AZone')).toEqual(utc);
  });

  it('renders midnight as 00, not 24', () => {
    expect(buildSentAt(new Date('2026-12-11T16:00:00Z'), 'Asia/Shanghai').time).toBe(
      '2026-12-12T00:00:00+08:00',
    );
  });
});

describe('formatSentAtTag', () => {
  it('renders the persisted time with the weekday of its local date', () => {
    expect(formatSentAtTag({ time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' })).toBe(
      '<sent_at time="2026-12-11T23:52:07+08:00" weekday="Friday" timezone="Asia/Shanghai" />',
    );
  });

  it('takes the weekday from the local date, not the UTC instant', () => {
    // 00:30 on Saturday in Shanghai is still Friday in UTC.
    expect(
      formatSentAtTag({ time: '2026-12-12T00:30:00+08:00', timezone: 'Asia/Shanghai' }),
    ).toContain('weekday="Saturday"');
  });

  it('renders nothing without a stamp', () => {
    expect(formatSentAtTag(undefined)).toBeUndefined();
    expect(formatSentAtTag({ time: '', timezone: 'UTC' })).toBeUndefined();
  });

  it('escapes attribute values', () => {
    expect(formatSentAtTag({ time: '2026-12-11T00:00:00+00:00', timezone: 'a"b' })).toContain(
      'timezone="a&quot;b"',
    );
  });
});
