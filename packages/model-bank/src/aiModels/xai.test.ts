import { describe, expect, it } from 'vitest';

import type { AIImageModelCard, LookupPricingUnit } from '../types/aiModel';
import { allModels } from './xai';

describe('xai model cards', () => {
  /** @see https://docs.x.ai/developers/pricing */
  it('bills grok-4.5 prompts of 200K+ tokens at double rates', () => {
    const card = allModels.find((model) => model.id === 'grok-4.5');

    expect(card?.pricing?.units).toEqual([
      {
        name: 'textInput_cacheRead',
        strategy: 'tiered',
        tiers: [
          { rate: 0.3, upTo: 199_999 },
          { rate: 0.6, upTo: 'infinity' },
        ],
        unit: 'millionTokens',
      },
      {
        name: 'textInput',
        strategy: 'tiered',
        tiers: [
          { rate: 2, upTo: 199_999 },
          { rate: 4, upTo: 'infinity' },
        ],
        unit: 'millionTokens',
      },
      {
        name: 'textOutput',
        strategy: 'tiered',
        tiers: [
          { rate: 6, upTo: 199_999 },
          { rate: 12, upTo: 'infinity' },
        ],
        unit: 'millionTokens',
      },
    ]);
  });

  /**
   * Consumers size per-request output budgets from `maxOutput`, so every
   * official chat card must declare it.
   */
  it('declares maxOutput on every official chat card', () => {
    const missing = allModels
      .filter((model) => model.type === 'chat' && model.isOfficial && model.maxOutput == null)
      .map((model) => model.id);

    expect(missing).toEqual([]);
  });

  /** @see https://docs.x.ai/developers/pricing */
  it('offers 1k, 1.5k, and 2k resolutions with matching lookup prices for grok-imagine-image-2.0', () => {
    const card = allModels.find(
      (model): model is AIImageModelCard =>
        model.id === 'grok-imagine-image-2.0' && model.type === 'image',
    );

    expect(card).toBeDefined();
    expect(card?.parameters?.resolution).toEqual({
      default: '1k',
      enum: ['1k', '1.5k', '2k'],
    });
    expect(card?.parameters?.quality).toEqual({
      default: 'low',
      enum: ['low', 'medium'],
    });
    expect(card?.pricing?.units).toEqual([
      {
        lookup: {
          prices: {
            'low_1.5k': 0.05,
            'low_1k': 0.04,
            'low_2k': 0.06,
            'medium_1.5k': 0.07,
            'medium_1k': 0.06,
            'medium_2k': 0.08,
          },
          pricingParams: ['quality', 'resolution'],
        },
        name: 'imageGeneration',
        strategy: 'lookup',
        unit: 'image',
      },
      { name: 'imageInput', rate: 0.01, strategy: 'fixed', unit: 'image' },
    ]);

    const lookupUnit = card?.pricing?.units.find(
      (unit): unit is LookupPricingUnit =>
        unit.name === 'imageGeneration' && unit.strategy === 'lookup',
    );
    expect(lookupUnit).toBeDefined();

    for (const quality of card?.parameters?.quality?.enum ?? []) {
      for (const resolution of card?.parameters?.resolution?.enum ?? []) {
        expect(typeof lookupUnit?.lookup.prices[`${quality}_${resolution}`]).toBe('number');
      }
    }
  });
});
