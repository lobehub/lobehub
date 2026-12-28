import type { Pricing } from 'model-bank';
import anthropic from 'model-bank/anthropic';
import bedrock from 'model-bank/bedrock';
import { describe, expect, it } from 'vitest';

import { computeChatCost } from './computeChatCost';

const haiku = anthropic.find((model) => model.id === 'claude-haiku-5-5')?.pricing;
const opus = bedrock.find((model) => model.id === 'global.anthropic.claude-opus-4-7')?.pricing;

const priceWrites = (pricing: Pricing | undefined, total: number, oneHour: number) =>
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

  it('rounds fractional credits up at the 100K prompt boundary', () => {
    // 99,992 * 0.2 + 8 * 0.125 = 19,999.4. The weighted quantity exceeds 100K.
    expect(priceWrites(haiku, 100_000, 99_992)?.totalCredits).toBe(20_000);
  });
});
