import { describe, expect, it } from 'vitest';

import { INLINE_VISUALS_MODEL_IDS } from '../../const/inlineVisuals';
import { LOBE_DEFAULT_MODEL_LIST } from '../index';

describe('inline visuals model list', () => {
  it('names only chat models the model bank knows', () => {
    const chatIds = new Set(
      LOBE_DEFAULT_MODEL_LIST.filter((card) => card.type === 'chat').map((card) => card.id),
    );

    expect([...INLINE_VISUALS_MODEL_IDS].filter((id) => !chatIds.has(id))).toEqual([]);
  });

  it('leaves out models that failed the evaluation', () => {
    const rejected = [
      'gemini-3.5-flash',
      'gpt-5.4-nano',
      'gpt-5.4-mini',
      'gpt-4.1-mini',
      'gpt-6.2-astra',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ];

    expect(rejected.filter((id) => INLINE_VISUALS_MODEL_IDS.has(id))).toEqual([]);
  });
});
