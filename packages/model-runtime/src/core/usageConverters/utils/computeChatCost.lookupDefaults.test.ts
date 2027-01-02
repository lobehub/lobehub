import type { ModelTokensUsage } from '@lobechat/types';
import type { Pricing } from 'model-bank';
import anthropicChatModels from 'model-bank/anthropic';
import bedrockChatModels from 'model-bank/bedrock';
import { describe, expect, it } from 'vitest';

import { computeChatCost } from './computeChatCost';

const cacheWriteOf = (result: ReturnType<typeof computeChatCost>) =>
  result?.breakdown.find((item) => item.unit.name === 'textInput_cacheWrite');

describe('computeChatCost lookup defaults', () => {
  it('bills a cache write at the 5-minute price when the caller resolves no TTL', () => {
    // OpenAI-compatible providers fall back to the Anthropic card without passing a TTL.
    const pricing = anthropicChatModels.find((model) => model.id === 'claude-fable-5-1')?.pricing;
    const usage: ModelTokensUsage = { inputWriteCacheTokens: 1_000_000 };

    const result = computeChatCost(pricing, usage);

    expect(result?.issues).toEqual([]);
    expect(cacheWriteOf(result)).toMatchObject({ credits: 12_500_000, lookupKey: '5m' });
  });

  it('keeps pricing an explicit 1-hour TTL at the 1-hour price', () => {
    const pricing = anthropicChatModels.find((model) => model.id === 'claude-fable-5-1')?.pricing;
    const usage: ModelTokensUsage = { inputWriteCacheTokens: 1_000_000 };

    const result = computeChatCost(pricing, usage, { lookupParams: { ttl: '1h' } });

    expect(cacheWriteOf(result)).toMatchObject({ credits: 20_000_000, lookupKey: '1h' });
  });

  it('still reports a missing non-TTL lookup param without billing it', () => {
    const pricing: Pricing = {
      units: [
        {
          lookup: { prices: { high: 2, low: 1 }, pricingParams: ['quality'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
      ],
    };

    const result = computeChatCost(pricing, { inputWriteCacheTokens: 1_000_000 });

    expect(result?.issues[0]?.reason).toContain('Missing lookup params: quality');
    expect(cacheWriteOf(result)?.credits).toBe(0);
  });

  it('splits a mixed write between the 5-minute and the 1-hour price', () => {
    const pricing = anthropicChatModels.find((model) => model.id === 'claude-fable-5-1')?.pricing;

    const result = computeChatCost(
      pricing,
      { inputWriteCacheTokens: 1_000_000, inputWriteCacheTokens1h: 600_000 },
      { lookupParams: { ttl: '1h' } },
    );

    expect(
      result?.breakdown.map(({ credits, lookupKey, quantity }) => [lookupKey, quantity, credits]),
    ).toEqual([
      ['5m', 400_000, 5_000_000],
      ['1h', 600_000, 12_000_000],
    ]);
  });

  it.each([
    ['fixed', { rate: 5, strategy: 'fixed' }],
    ['tiered', { strategy: 'tiered', tiers: [{ rate: 5, upTo: 'infinity' }] }],
  ] as const)('bills 1-hour writes at 2x input on a %s card that quotes only 5m', (_, price) => {
    // Input is $4: 5m writes cost 1.25x ($5), 1h writes 2x ($8).
    const pricing = {
      units: [{ ...price, name: 'textInput_cacheWrite', unit: 'millionTokens' }],
    } as Pricing;

    const result = computeChatCost(pricing, {
      inputWriteCacheTokens: 1_000_000,
      inputWriteCacheTokens1h: 500_000,
    });

    expect(cacheWriteOf(result)).toMatchObject({ credits: 6_500_000, quantity: 1_000_000 });
  });
});

describe.each([
  ['global.anthropic.claude-opus-4-5-20251101-v1:0', 0.5, 6.25, 10],
  ['global.anthropic.claude-sonnet-4-5-20250929-v1:0', 0.3, 3.75, 6],
  ['global.anthropic.claude-haiku-4-5-20251001-v1:0', 0.1, 1.25, 2],
] as const)('Bedrock prompt caching for %s', (id, read, fiveMinutes, oneHour) => {
  const pricing = bedrockChatModels.find((model) => model.id === id)?.pricing;

  it.each([
    ['5m', fiveMinutes],
    ['1h', oneHour],
  ] as const)('charges the %s write rate when no split is reported', (ttl, rate) => {
    const result = computeChatCost(
      pricing,
      { inputWriteCacheTokens: 10_000 },
      { lookupParams: { ttl } },
    );

    expect(cacheWriteOf(result)).toMatchObject({ credits: 10_000 * rate, lookupKey: ttl });
  });

  it('charges reads and both reported write durations independently', () => {
    const result = computeChatCost(
      pricing,
      { inputCachedTokens: 10_000, inputWriteCacheTokens: 20_000, inputWriteCacheTokens1h: 5_000 },
      { lookupParams: { ttl: '1h' } },
    );

    expect(result?.issues).toEqual([]);
    expect(
      result?.breakdown.map(({ credits, lookupKey, unit }) => [unit.name, lookupKey, credits]),
    ).toEqual([
      ['textInput_cacheRead', undefined, 10_000 * read],
      ['textInput_cacheWrite', '5m', 15_000 * fiveMinutes],
      ['textInput_cacheWrite', '1h', 5_000 * oneHour],
    ]);
  });
});
