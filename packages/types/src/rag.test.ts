import { describe, expect, it } from 'vitest';

import { clampSemanticSearchTopK, MAX_SEMANTIC_SEARCH_TOP_K, SemanticSearchSchema } from './rag';

describe('clampSemanticSearchTopK', () => {
  it('keeps values inside the range', () => {
    expect(clampSemanticSearchTopK(15, 20)).toBe(15);
  });

  it('clamps out-of-range and fractional values', () => {
    expect(clampSemanticSearchTopK(999_999_999, 20)).toBe(MAX_SEMANTIC_SEARCH_TOP_K);
    expect(clampSemanticSearchTopK(0, 20)).toBe(1);
    expect(clampSemanticSearchTopK(-5, 20)).toBe(1);
    expect(clampSemanticSearchTopK(7.9, 20)).toBe(7);
  });

  it('falls back for non-finite values', () => {
    expect(clampSemanticSearchTopK(Number.NaN, 20)).toBe(20);
  });
});

describe('SemanticSearchSchema', () => {
  it('leaves topK unset when omitted', () => {
    expect(SemanticSearchSchema.parse({ query: 'q' }).topK).toBeUndefined();
  });

  it('caps topK', () => {
    expect(SemanticSearchSchema.parse({ query: 'q', topK: 999_999_999 }).topK).toBe(
      MAX_SEMANTIC_SEARCH_TOP_K,
    );
    expect(SemanticSearchSchema.parse({ query: 'q', topK: -1 }).topK).toBe(1);
  });
});
