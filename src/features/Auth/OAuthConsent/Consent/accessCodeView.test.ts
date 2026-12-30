import { describe, expect, it } from 'vitest';

import { accessCodeErrorOf } from './accessCodeView';

describe('accessCodeErrorOf', () => {
  it('shows the reason a submitted code was rejected', () => {
    expect(accessCodeErrorOf('codeInvalid')).toBe('codeInvalid');
    expect(accessCodeErrorOf('codeExhausted')).toBe('codeExhausted');
    expect(accessCodeErrorOf('codeOwn')).toBe('codeOwn');
  });

  it('shows no error before a code is submitted or for unknown values', () => {
    expect(accessCodeErrorOf(null)).toBeUndefined();
    expect(accessCodeErrorOf('codeRequired')).toBeUndefined();
    expect(accessCodeErrorOf('<script>')).toBeUndefined();
    expect(accessCodeErrorOf('toString')).toBeUndefined();
  });
});
