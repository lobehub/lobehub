import { describe, expect, it } from 'vitest';

import { definedEnv } from '../definedEnv';

describe('definedEnv', () => {
  it('keeps set variables, empty ones included, and drops unset ones', () => {
    expect(definedEnv({ EMPTY: '', HOME: '/home/u', UNSET: undefined })).toEqual({
      EMPTY: '',
      HOME: '/home/u',
    });
  });
});
