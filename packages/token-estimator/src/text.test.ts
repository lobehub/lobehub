import type * as Tokenx from 'tokenx';
import { estimateTokenCount } from 'tokenx';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { estimateSerializableTokens, estimateTextTokens, resetTextTokenMemo } from './text';

vi.mock('tokenx', async (importOriginal) => {
  const actual = await importOriginal<typeof Tokenx>();

  return { ...actual, estimateTokenCount: vi.fn(actual.estimateTokenCount) };
});

const tokenx = vi.mocked(estimateTokenCount);

const longText = (seed: string) =>
  Array.from({ length: 200 }, (_, i) => `${seed} line ${i}: 中文 mixed {"k":${i}}`).join('\n');

describe('estimateTextTokens', () => {
  beforeEach(() => {
    resetTextTokenMemo();
    tokenx.mockClear();
  });

  it('returns 0 for empty input', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens(undefined)).toBe(0);
    expect(estimateTextTokens(null)).toBe(0);
    expect(tokenx).not.toHaveBeenCalled();
  });

  it('matches tokenx for short and long texts', async () => {
    const actual = await vi.importActual<typeof Tokenx>('tokenx');
    const text = longText('a');

    expect(estimateTextTokens('hello world')).toBe(actual.estimateTokenCount('hello world'));
    expect(estimateTextTokens(text)).toBe(actual.estimateTokenCount(text));
  });

  it('scans a long text once across repeated estimates of equal content', () => {
    const text = longText('a');
    // A different string object with the same content, as after re-reading state.
    const copy = [...text].join('');

    const first = estimateTextTokens(text);
    expect(estimateTextTokens(text)).toBe(first);
    expect(estimateTextTokens(copy)).toBe(first);
    expect(estimateSerializableTokens(text)).toBe(first);
    expect(tokenx).toHaveBeenCalledTimes(1);
  });

  it('counts different long texts separately', () => {
    const a = longText('a');
    const b = longText('b');

    estimateTextTokens(a);
    estimateTextTokens(b);
    estimateTextTokens(a);
    estimateTextTokens(b);

    expect(tokenx).toHaveBeenCalledTimes(2);
  });

  it('does not memoize short texts', () => {
    estimateTextTokens('short text');
    estimateTextTokens('short text');

    expect(tokenx).toHaveBeenCalledTimes(2);
  });

  it('memoizes serialized objects by content', () => {
    const value = { rows: Array.from({ length: 50 }, (_, i) => ({ id: i, name: `row ${i}` })) };

    estimateSerializableTokens(value);
    estimateSerializableTokens(structuredClone(value));

    expect(tokenx).toHaveBeenCalledTimes(1);
  });
});
