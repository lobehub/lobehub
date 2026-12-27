import { describe, expect, it } from 'vitest';

import { openaiChatModels } from './index';

describe('openai chat model cards', () => {
  /** @see https://developers.openai.com/api/docs/models/gpt-6.1-terra */
  it('registers GPT-6.1 Terra with its published limits, long-context rates and none effort', () => {
    const card = openaiChatModels.find((model) => model.id === 'gpt-6.1-terra')!;
    const units = card.pricing!.units as any[];

    expect(card).toMatchObject({
      contextWindowTokens: 1_050_000,
      enabled: true,
      knowledgeCutoff: '2026-06',
      maxOutput: 128_000,
      releasedAt: '2026-10-26',
      settings: {
        extendParams: ['textVerbosity', 'preserveThinking'],
        reasoningEffort: {
          default: 'medium',
          levels: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
      },
    });
    // [up to 272K input tokens, above] per million tokens
    expect(Object.fromEntries(units.map((u) => [u.name, u.tiers.map((t: any) => t.rate)]))).toEqual(
      {
        textInput: [1, 2],
        textInput_cacheRead: [0.05, 0.1],
        textInput_cacheWrite: [1.25, 2.5],
        textOutput: [5, 7.5],
      },
    );
    expect(units.every((u) => u.tiers[0].upTo === 272_000)).toBe(true);
  });

  /** @see https://developers.openai.com/api/docs/pricing */
  it('bills gpt-5.5-pro prompts over 272K tokens at long-context rates', () => {
    const card = openaiChatModels.find((model) => model.id === 'gpt-5.5-pro');

    expect(card?.pricing?.units).toEqual([
      {
        name: 'textInput',
        strategy: 'tiered',
        tiers: [
          { rate: 30, upTo: 272_000 },
          { rate: 60, upTo: 'infinity' },
        ],
        unit: 'millionTokens',
      },
      {
        name: 'textOutput',
        strategy: 'tiered',
        tiers: [
          { rate: 180, upTo: 272_000 },
          { rate: 270, upTo: 'infinity' },
        ],
        unit: 'millionTokens',
      },
    ]);
  });

  /**
   * Consumers size per-request output budgets from `maxOutput`, so every
   * official card must declare it.
   */
  it('declares maxOutput on every official chat card', () => {
    const missing = openaiChatModels
      .filter((model) => model.isOfficial && model.maxOutput == null)
      .map((model) => model.id);

    expect(missing).toEqual([]);
  });
});
