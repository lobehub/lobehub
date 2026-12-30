import type { Pricing } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { computeChatCost } from './computeChatCost';

describe('computeChatCost decimal settlement', () => {
  it('charges the same whole credits for fixed input, tiered output and cache writes', () => {
    const pricing: Pricing = {
      units: [
        { name: 'textInput', rate: 0.017, strategy: 'fixed', unit: 'millionTokens' },
        {
          name: 'textOutput',
          strategy: 'tiered',
          tiers: [{ rate: 0.017, upTo: 'infinity' }],
          unit: 'millionTokens',
        },
        { name: 'textInput_cacheWrite', rate: 0.017, strategy: 'fixed', unit: 'millionTokens' },
      ],
    };
    const result = computeChatCost(pricing, {
      inputCacheMissTokens: 3000,
      inputWriteCacheTokens: 3000,
      outputTextTokens: 3000,
      totalInputTokens: 6000,
    });

    expect(result?.breakdown.map(({ credits }) => credits)).toEqual([51, 51, 51]);
    expect(result?.totalCredits).toBe(153);
    expect(result?.totalCost).toBe(0.000153);
  });

  it('uses the lookup price and exchange rate before rounding each item independently', () => {
    const pricing: Pricing = {
      currency: 'CNY',
      units: [
        {
          lookup: { prices: { '[false]': 0.1 }, pricingParams: ['thinkingMode'] },
          name: 'textInput',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
        { name: 'textInput_cacheRead', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
      ],
    };
    const result = computeChatCost(
      pricing,
      { inputCacheMissTokens: 213, inputCachedTokens: 1, outputTextTokens: 1 },
      { usdToCnyRate: 7.1 },
    );

    // 21.3 / 7.1 = 3. The cache read and output each cost 1/71 of a credit.
    expect(result?.breakdown.map(({ credits }) => credits)).toEqual([3, 1, 1]);
    expect(result?.totalCredits).toBe(5);
  });

  it('preserves a real fraction above an integer with exponential rates', () => {
    const pricing: Pricing = {
      currency: 'CNY',
      units: [
        {
          name: 'textOutput',
          rate: 3.3333333333333334e-8,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
      ],
    };

    // Three times the quoted decimal is just over 1e-7.
    expect(
      computeChatCost(pricing, { outputTextTokens: 3 }, { usdToCnyRate: 1e-7 })?.totalCredits,
    ).toBe(2);
  });

  it('retains the one-hour premium when the displayed weight loses its fractional part', () => {
    const pricing: Pricing = {
      units: [{ name: 'textInput_cacheWrite', rate: 1, strategy: 'fixed', unit: 'millionTokens' }],
    };

    // The token counts and final credits are safe integers, but the fifths exceed 2^53.
    const result = computeChatCost(pricing, {
      inputWriteCacheTokens: 3_000_000_000_000_000,
      inputWriteCacheTokens1h: 2,
    });

    expect(result?.totalCredits).toBe(3_000_000_000_000_002);
  });
});
