import { isInlineVisualsModel } from '@lobechat/prompts';
import googleModels from 'model-bank/google';
import openaiModels from 'model-bank/openai';
import { describe, expect, it } from 'vitest';

const failed = ['gemini-3.5-flash', 'gpt-5.4-nano'];

describe('inline visuals model blocklist', () => {
  it('names only chat models of their vendor, so a typo cannot let a failed model through', () => {
    const chatIds = new Set(
      [...googleModels, ...openaiModels]
        .filter((card) => card.type === 'chat')
        .map((card) => card.id),
    );

    expect(failed.filter((id) => !chatIds.has(id))).toEqual([]);
    expect(failed.filter((id) => isInlineVisualsModel(id))).toEqual([]);
  });

  it('opens the guide for every other model, including ones not evaluated yet', () => {
    for (const id of [
      'gemini-3.8-flash',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'gpt-4.1-mini',
      'a-future-model',
    ])
      expect(isInlineVisualsModel(id)).toBe(true);
  });
});
