import { describe, expect, it } from 'vitest';

import { LOBE_DEFAULT_MODEL_LIST } from '../index';

const chatCards = LOBE_DEFAULT_MODEL_LIST.filter((card) => card.type === 'chat');

describe('inline visuals marks', () => {
  it('agree across every card of a marked model, so any provider resolves the same answer', () => {
    const marked = new Set(
      chatCards.filter((card) => card.abilities?.inlineVisuals).map((card) => card.id),
    );
    const unmarkedCopies = chatCards
      .filter((card) => marked.has(card.id) && !card.abilities?.inlineVisuals)
      .map((card) => `${card.providerId}/${card.id}`);

    expect(unmarkedCopies).toEqual([]);
  });

  it('stays off for models that failed the evaluation', () => {
    for (const id of [
      'gpt-5.4-nano',
      'gemini-3.5-flash',
      'gpt-5.4-mini',
      'gpt-4.1-mini',
      'gpt-6.2-astra',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ]) {
      const cards = chatCards.filter((card) => card.id === id);
      expect(cards.some((card) => card.abilities?.inlineVisuals)).toBe(false);
    }
  });
});
