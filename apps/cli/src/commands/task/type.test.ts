import { describe, expect, it } from 'vitest';

import { parseTaskTypeOption } from './type';

describe('parseTaskTypeOption', () => {
  it('accepts a known type in any case and leaves an omitted one out', () => {
    expect(parseTaskTypeOption('Fix')).toBe('fix');
    expect(parseTaskTypeOption(undefined)).toBeUndefined();
  });

  it('names the accepted types when the value is unknown', () => {
    expect(() => parseTaskTypeOption('chore')).toThrow(/Must be one of: fix, feature/);
  });
});
