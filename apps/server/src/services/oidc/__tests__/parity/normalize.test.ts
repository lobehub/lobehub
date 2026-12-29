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

  it.each([30, 60, 300])(
    'gives an expiry in %i seconds the same value in the next second',
    (ttl) => {
      const at = (time: string) => {
        vi.setSystemTime(new Date(time));
        return new Normalizer().apply({ exp: Math.floor(Date.now() / 1000) + ttl });
      };

      expect(at('2026-12-25T07:52:00.990Z')).toEqual({ exp: `<now+${ttl}>` });
      expect(at('2026-12-25T07:52:01.010Z')).toEqual({ exp: `<now+${ttl}>` });
    },
  );
});
