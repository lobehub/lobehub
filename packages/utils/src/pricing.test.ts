import type { Pricing } from 'model-bank';
import { describe, expect, it } from 'vitest';

import {
  computeCacheWriteCredits,
  getAudioInputUnitRate,
  getAudioOutputUnitRate,
  getCachedAudioInputUnitRate,
  getCachedTextInputUnitRate,
  getOriginalUnitRateByName,
  getTextInputUnitRate,
  getTextOutputUnitRate,
  getUnitRateByName,
  getWriteCacheInputUnitRate,
  weighCacheWriteTokens,
} from './pricing';

const tieredAudioInputUnit = (): NonNullable<Pricing['units']>[number] => ({
  name: 'audioInput',
  strategy: 'tiered',
  unit: 'second',
  tiers: [
    { rate: 0.01, upTo: 3600 },
    { rate: 0.008, upTo: 'infinity' },
  ],
});

describe('pricing utilities (new)', () => {
  describe('getUnitRateByName', () => {
    it('returns undefined when pricing or unitName is missing', () => {
      expect(getUnitRateByName()).toBeUndefined();
      const p = { units: [] } as Pricing;
      expect(getUnitRateByName(p)).toBeUndefined();
    });

    it('returns undefined when unit not found', () => {
      const pricing: Pricing = {
        units: [{ name: 'textOutput', strategy: 'fixed', unit: 'millionTokens', rate: 0.002 }],
      };
      expect(getUnitRateByName(pricing, 'textInput')).toBeUndefined();
    });

    it('handles fixed strategy', () => {
      const pricing: Pricing = {
        units: [{ name: 'textInput', strategy: 'fixed', unit: 'millionTokens', rate: 0.001 }],
      };
      expect(getUnitRateByName(pricing, 'textInput')).toBe(0.001);
    });

    it('handles tiered strategy (first tier)', () => {
      const pricing: Pricing = {
        units: [tieredAudioInputUnit()],
      };
      expect(getUnitRateByName(pricing, 'audioInput')).toBe(0.01);
    });

    it('returns undefined when tiered.tiers is absent or empty', () => {
      const noTiers: Pricing = {
        units: [
          { name: 'textInput', strategy: 'tiered', unit: 'millionTokens', tiers: undefined as any },
        ],
      };
      const emptyTiers: Pricing = {
        units: [{ name: 'textInput', strategy: 'tiered', unit: 'millionTokens', tiers: [] }],
      };
      expect(getUnitRateByName(noTiers, 'textInput')).toBeUndefined();
      expect(getUnitRateByName(emptyTiers, 'textInput')).toBeUndefined();
    });

    it('handles lookup strategy (first price value)', () => {
      const pricing: Pricing = {
        units: [
          {
            name: 'textInput',
            strategy: 'lookup',
            unit: 'millionTokens',
            lookup: {
              pricingParams: ['model'],
              prices: { a: 0.001, b: 0.03 },
            },
          },
        ],
      };
      expect(getUnitRateByName(pricing, 'textInput')).toBe(0.001);
    });

    it('returns undefined when lookup missing or has no prices', () => {
      const missingLookup: Pricing = {
        units: [
          {
            name: 'textInput',
            strategy: 'lookup',
            unit: 'millionTokens',
            lookup: undefined as any,
          },
        ],
      } as any;
      const emptyPrices: Pricing = {
        units: [
          {
            name: 'textInput',
            strategy: 'lookup',
            unit: 'millionTokens',
            lookup: { pricingParams: ['model'], prices: {} },
          },
        ],
      };
      expect(getUnitRateByName(missingLookup, 'textInput')).toBeUndefined();
      expect(getUnitRateByName(emptyPrices, 'textInput')).toBeUndefined();
    });

    it('works with multiple units', () => {
      const pricing: Pricing = {
        units: [
          { name: 'textInput', strategy: 'fixed', unit: 'millionTokens', rate: 0.001 },
          { name: 'textOutput', strategy: 'fixed', unit: 'millionTokens', rate: 0.002 },
          tieredAudioInputUnit(),
        ],
      };
      expect(getUnitRateByName(pricing, 'textInput')).toBe(0.001);
      expect(getUnitRateByName(pricing, 'textOutput')).toBe(0.002);
      expect(getUnitRateByName(pricing, 'audioInput')).toBe(0.01);
    });
  });

  describe('getOriginalUnitRateByName', () => {
    it('returns fixed originalRate when it is higher than the current rate', () => {
      const pricing: Pricing = {
        units: [
          {
            name: 'textInput',
            originalRate: 0.435,
            rate: 0.0435,
            strategy: 'fixed',
            unit: 'millionTokens',
          },
        ],
      };

      expect(getOriginalUnitRateByName(pricing, 'textInput')).toBe(0.435);
    });

    it('returns undefined when originalRate is absent or not higher than current rate', () => {
      const pricing: Pricing = {
        units: [
          { name: 'textInput', strategy: 'fixed', unit: 'millionTokens', rate: 0.0435 },
          {
            name: 'textOutput',
            originalRate: 0.087,
            rate: 0.087,
            strategy: 'fixed',
            unit: 'millionTokens',
          },
        ],
      };

      expect(getOriginalUnitRateByName(pricing, 'textInput')).toBeUndefined();
      expect(getOriginalUnitRateByName(pricing, 'textOutput')).toBeUndefined();
    });

    it('returns tiered and lookup original prices when they are higher than current rates', () => {
      const pricing: Pricing = {
        units: [
          {
            name: 'textInput',
            strategy: 'tiered',
            tiers: [{ originalRate: 0.2, rate: 0.1, upTo: 'infinity' }],
            unit: 'millionTokens',
          },
          {
            lookup: {
              originalPrices: { default: 0.4 },
              prices: { default: 0.2 },
              pricingParams: ['quality'],
            },
            name: 'textOutput',
            strategy: 'lookup',
            unit: 'millionTokens',
          },
        ],
      };

      expect(getOriginalUnitRateByName(pricing, 'textInput')).toBe(0.2);
      expect(getOriginalUnitRateByName(pricing, 'textOutput')).toBe(0.4);
    });
  });

  describe('TTL cache-write lookups', () => {
    it('display the default 5-minute price instead of the alphabetically first 1-hour price', () => {
      const pricing: Pricing = {
        units: [
          {
            lookup: {
              originalPrices: { '1h': 24, '5m': 15 },
              prices: { '1h': 20, '5m': 12.5 },
              pricingParams: ['ttl'],
            },
            name: 'textInput_cacheWrite',
            strategy: 'lookup',
            unit: 'millionTokens',
          },
        ],
      };

      expect(getWriteCacheInputUnitRate(pricing)).toBe(12.5);
      expect(getOriginalUnitRateByName(pricing, 'textInput_cacheWrite')).toBe(15);
    });
  });

  describe('wrapper helpers', () => {
    it('return the same values as getUnitRateByName for each unit', () => {
      const pricing: Pricing = {
        units: [
          { name: 'textInput', strategy: 'fixed', unit: 'millionTokens', rate: 0.001 },
          { name: 'textOutput', strategy: 'fixed', unit: 'millionTokens', rate: 0.002 },
          tieredAudioInputUnit(),
          { name: 'audioOutput', strategy: 'fixed', unit: 'second', rate: 0.015 },
          { name: 'textInput_cacheRead', strategy: 'fixed', unit: 'millionTokens', rate: 0.0005 },
          {
            name: 'textInput_cacheWrite',
            strategy: 'lookup',
            unit: 'millionTokens',
            lookup: { pricingParams: ['ttl'], prices: { '5': 0.2, '60': 0.6 } },
          },
          { name: 'audioInput_cacheRead', strategy: 'fixed', unit: 'second', rate: 0.005 },
        ],
      };

      expect(getTextInputUnitRate(pricing)).toBe(getUnitRateByName(pricing, 'textInput'));
      expect(getTextOutputUnitRate(pricing)).toBe(getUnitRateByName(pricing, 'textOutput'));
      expect(getAudioInputUnitRate(pricing)).toBe(getUnitRateByName(pricing, 'audioInput'));
      expect(getAudioOutputUnitRate(pricing)).toBe(getUnitRateByName(pricing, 'audioOutput'));
      expect(getCachedTextInputUnitRate(pricing)).toBe(
        getUnitRateByName(pricing, 'textInput_cacheRead'),
      );
      expect(getWriteCacheInputUnitRate(pricing)).toBe(
        getUnitRateByName(pricing, 'textInput_cacheWrite'),
      );
      expect(getCachedAudioInputUnitRate(pricing)).toBe(
        getUnitRateByName(pricing, 'audioInput_cacheRead'),
      );

      // also validate expected concrete values for clarity
      expect(getTextInputUnitRate(pricing)).toBe(0.001);
      expect(getTextOutputUnitRate(pricing)).toBe(0.002);
      expect(getAudioInputUnitRate(pricing)).toBe(0.01);
      expect(getAudioOutputUnitRate(pricing)).toBe(0.015);
      expect(getCachedTextInputUnitRate(pricing)).toBe(0.0005);
      expect(getWriteCacheInputUnitRate(pricing)).toBe(0.2);
      expect(getCachedAudioInputUnitRate(pricing)).toBe(0.005);
    });
  });
});

describe('cache write rates', () => {
  it('keeps fractional weighted tokens separate from their charge', () => {
    const usage = { inputWriteCacheTokens: 7, inputWriteCacheTokens1h: 3 };

    expect(weighCacheWriteTokens(usage)).toBe(8.8);
    expect(computeCacheWriteCredits(usage, 6.25)).toBe(55);
  });

  it('returns exact whole credits for an inexactly represented decimal rate', () => {
    // 3,000 × (17/1000) is exactly 51 raw credits.
    expect(computeCacheWriteCredits({ inputWriteCacheTokens: 3_000 }, 0.017)).toBe(51);
  });

  it('preserves a whole weighted quantity before applying a decimal rate', () => {
    const usage = { inputWriteCacheTokens: 4400, inputWriteCacheTokens1h: 1000 };

    expect(computeCacheWriteCredits(usage, 0.017)).toBe(85);
  });
});
