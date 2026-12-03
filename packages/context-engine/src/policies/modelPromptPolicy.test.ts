import googleModels from 'model-bank/google';
import { normalizeModelIdForCutoff } from 'model-bank/knowledgeCutoff';
import openaiModels from 'model-bank/openai';
import { describe, expect, it } from 'vitest';

import { isModelPromptFeatureEnabled, listBlockedModels } from './modelPromptPolicy';

describe('model prompt policy', () => {
  it('lists blocked models as canonical chat model ids, so every entry is reachable', () => {
    const chatIds = new Set(
      [...googleModels, ...openaiModels]
        .filter((card) => card.type === 'chat')
        .map((card) => card.id),
    );

    for (const id of listBlockedModels('inlineVisuals')) {
      expect(normalizeModelIdForCutoff(id)).toBe(id);
      expect(chatIds.has(id)).toBe(true);
    }
  });

  it("blocks a model under any provider's spelling of its id", () => {
    for (const id of [
      'gemini-3.5-flash',
      'google/gemini-3.5-flash',
      'gemini-3.5-flash-preview',
      'openai/gpt-5.4-nano',
      'GPT-5.4-Nano',
    ])
      expect(isModelPromptFeatureEnabled('inlineVisuals', id)).toBe(false);
  });

  it('keeps the feature for siblings and models not listed, including future ones', () => {
    for (const id of [
      'gemini-3.5-flash-lite',
      'gpt-5.4-mini',
      'claude-haiku-5-5',
      'a-future-model',
    ])
      expect(isModelPromptFeatureEnabled('inlineVisuals', id)).toBe(true);
  });
});
