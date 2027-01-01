import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Normalizer } from './normalize';

describe('Normalizer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives a cleared cookie the same value at any second of the minute', () => {
    const cleared = { expires: new Date(0) };

    vi.setSystemTime(new Date('2026-12-25T07:52:00Z'));
    const onTheMinute = new Normalizer().apply(cleared);
    vi.setSystemTime(new Date('2026-12-25T07:52:30Z'));
    const halfAMinuteLater = new Normalizer().apply(cleared);

    expect(onTheMinute).toEqual({ expires: 0 });
    expect(halfAMinuteLater).toEqual({ expires: 0 });
  });

  it('gives a token of half a minute the same value in every second', () => {
    vi.setSystemTime(new Date('2026-12-25T07:52:00.900Z'));
    const first = new Normalizer().apply({ expires: Math.floor(Date.now() / 1000) + 30 });
    vi.setSystemTime(new Date('2026-12-25T07:52:01.100Z'));
    const next = new Normalizer().apply({ expires: Math.floor(Date.now() / 1000) + 30 });

    expect(first).toEqual({ expires: '<now+30>' });
    expect(next).toEqual(first);
  });
});
