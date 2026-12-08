import googleModels from 'model-bank/google';
import openaiModels from 'model-bank/openai';
import { describe, expect, it } from 'vitest';

import { isModelPromptFeatureEnabled, listBlockedModels } from './modelPromptPolicy';

describe('model prompt policy', () => {
  it('lists only official chat model ids, so every entry can match', () => {
    const officialChatIds = new Set(
      [...googleModels, ...openaiModels]
        .filter((card) => card.type === 'chat')
        .map((card) => card.id),
    );

    expect(listBlockedModels('inlineVisuals').filter((id) => !officialChatIds.has(id))).toEqual([]);
  });

  it('turns the feature off for a listed official id', () => {
    expect(isModelPromptFeatureEnabled('inlineVisuals', 'gemini-3.5-flash')).toBe(false);
    expect(isModelPromptFeatureEnabled('inlineVisuals', 'gpt-5.4-nano')).toBe(false);
    expect(isModelPromptFeatureEnabled('inlineVisuals', 'gemini-3.8-flash')).toBe(false);
  });

  it('keeps the feature for third-party spellings, siblings and unlisted models', () => {
    for (const id of [
      'google/gemini-3.5-flash',
      'gemini-3.5-flash-preview',
      'gemini-3.5-flash-lite',
      'gpt-5.4-mini',
      'a-future-model',
    ])
      expect(isModelPromptFeatureEnabled('inlineVisuals', id)).toBe(true);
  });
});
