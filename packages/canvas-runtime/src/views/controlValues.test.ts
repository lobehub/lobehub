import { describe, expect, it } from 'vitest';

import { chipValues, isoDate } from './controlValues';

describe('chipValues', () => {
  it('reads the JSON attribute and a value set by a change', () => {
    expect(chipValues('["opus","sonnet"]')).toEqual(['opus', 'sonnet']);
    expect(chipValues(['opus', 2])).toEqual(['opus', '2']);
  });

  it('treats anything else as nothing selected', () => {
    expect(chipValues(undefined)).toEqual([]);
    expect(chipValues('opus')).toEqual([]);
    expect(chipValues('{"a":1}')).toEqual([]);
  });
});

describe('isoDate', () => {
  it('writes the local calendar date', () => {
    expect(isoDate(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
    expect(isoDate(new Date(2026, 9, 31))).toBe('2026-10-31');
  });

  it('keeps the day of an ISO string', () => {
    expect(isoDate('2026-10-01')).toBe('2026-10-01');
    expect(isoDate('2026-10-01T08:00:00Z')).toBe('2026-10-01');
    expect(isoDate('next week')).toBe('');
  });

  it('is empty when cleared or invalid', () => {
    expect(isoDate(null)).toBe('');
    expect(isoDate(new Date('nope'))).toBe('');
  });
});
