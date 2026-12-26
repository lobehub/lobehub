import { describe, expect, it } from 'vitest';

import { statValue } from './statValue';

describe('statValue', () => {
  it.each([
    [{ prefix: '$', value: 18_420 }, '$18,420'],
    [{ precision: 2, suffix: 's', value: 2.1 }, '2.10s'],
    [{ value: 1_284_000 }, '1,284,000'],
    [{ precision: 0, value: 61.6 }, '62'],
    [{ suffix: '%' }, ''],
  ])('%o reads %s', (props, want) => {
    expect(statValue(props, 'en-US')).toBe(want);
  });
});
