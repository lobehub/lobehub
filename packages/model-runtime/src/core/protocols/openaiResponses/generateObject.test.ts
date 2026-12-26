import { describe, expect, it } from 'vitest';

import { getGenerateObjectResponsesReasoningParams } from './generateObject';

describe('getGenerateObjectResponsesReasoningParams', () => {
  it('leaves the existing Pro and unspecified effort defaults alone', () => {
    expect(getGenerateObjectResponsesReasoningParams({ model: 'gpt-6.2-astra' })).toEqual({});
    expect(
      getGenerateObjectResponsesReasoningParams({ model: 'gpt-5-pro', reasoning_effort: 'max' }),
    ).toEqual({});
  });

  // GPT-6.1 Terra accepts the none effort; GPT-6.1 Sol rejects it, so the API default stays.
  it.each([
    ['gpt-6.1-terra', { reasoning: { effort: 'none' } }],
    ['gpt-6.1-sol', {}],
  ])('maps disabled thinking for %s', (model, expected) => {
    const thinking = { budget_tokens: 0, type: 'disabled' as const };

    expect(getGenerateObjectResponsesReasoningParams({ model, thinking })).toEqual(expected);
  });
});
