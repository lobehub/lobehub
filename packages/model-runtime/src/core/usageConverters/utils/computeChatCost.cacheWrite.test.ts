import type { Pricing } from 'model-bank';
import anthropic from 'model-bank/anthropic';
import bedrock from 'model-bank/bedrock';
import volcengine from 'model-bank/volcengine';
import { describe, expect, it } from 'vitest';

import { computeChatCost } from './computeChatCost';

const haiku = anthropic.find((model) => model.id === 'claude-haiku-5-5')?.pricing;
const opus = bedrock.find((model) => model.id === 'global.anthropic.claude-opus-4-7')?.pricing;

const priceWrites = (pricing: Pricing | undefined, total: number, oneHour?: number) =>
  computeChatCost(pricing, {
    inputCacheMissTokens: 0,
    inputWriteCacheTokens: total,
    inputWriteCacheTokens1h: oneHour,
    totalInputTokens: total,
  });

describe('computeChatCost weighted cache writes', () => {
  it('charges exactly one credit per 1h token in the upper Haiku tier', () => {
    const result = priceWrites(haiku, 100_003, 100_003);

    expect(result?.totalCredits).toBe(100_003);
    expect(result?.totalCost).toBe(0.100003);
  });

  it('keeps mixed writes at their exact whole-credit cost on a fixed card', () => {
    // 4096 * 6.25 for 5m + 100002 * 10 for 1h.
    const result = priceWrites(opus, 104_098, 100_002);

    expect(result?.totalCredits).toBe(1_025_620);
    expect(
      result?.breakdown.find(({ unit }) => unit.name === 'textInput_cacheWrite'),
    ).toMatchObject({
      credits: 1_025_620,
      quantity: 104_098,
    });
  });

  it('keeps an exact USD credit amount on the Volcengine DeepSeek V4 Flash card', () => {
    const pricing = volcengine.find((model) => model.id === 'deepseek-v4-flash')?.pricing;

    // 49,840 × (17/1000) ÷ (712/100) is exactly 119 USD credits.
    expect(priceWrites(pricing, 49_840)?.totalCredits).toBe(119);
  });

  it('converts each explicit TTL price at the supplied exchange rate before rounding', () => {
    const pricing: Pricing = {
      currency: 'CNY',
      units: [
        {
          lookup: { prices: { '1h': 0.16, '5m': 0.1 }, pricingParams: ['ttl'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
      ],
    };

    // 213 short writes cost 21.3 / 7.1 = 3 credits. The long write costs a fraction of one.
    const result = computeChatCost(
      pricing,
      { inputWriteCacheTokens: 214, inputWriteCacheTokens1h: 1 },
      { usdToCnyRate: 7.1 },
    );

    expect(result?.breakdown.map(({ credits }) => credits)).toEqual([3, 1]);
    expect(result?.totalCredits).toBe(4);
  });

  it('applies the 1h weight to a lookup card with only a 5m price', () => {
    const pricing: Pricing = {
      units: [
        {
          lookup: { prices: { '5m': 5 }, pricingParams: ['ttl'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
      ],
    };

    expect(priceWrites(pricing, 4_613, 4_613)?.totalCredits).toBe(36_904);
  });

  it('rounds up a decimal TTL charge just above a whole credit', () => {
    const pricing: Pricing = {
      units: [
        {
          name: 'textInput_cacheWrite',
          rate: 0.2777777777777778,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
      ],
    };

    // The exact decimal product is 3.6 × 0.2777777777777778 = 1.00000000000000008.
    expect(priceWrites(pricing, 3, 1)?.totalCredits).toBe(2);
  });

  it('rounds fractional credits up at the 100K prompt boundary', () => {
    // 99,992 * 0.2 + 8 * 0.125 = 19,999.4. The weighted quantity exceeds 100K.
    expect(priceWrites(haiku, 100_000, 99_992)?.totalCredits).toBe(20_000);
  });
});
