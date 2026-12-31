import type { ModelTokensUsage } from '@lobechat/types';
import type { LookupPricingUnit, Pricing, PricingUnit, PricingUnitName } from 'model-bank';

/**
 * Cache TTL a request uses unless it asks for a longer one; Anthropic's prompt caching
 * defaults to 5 minutes, and cache-write lookups key their prices by `ttl`.
 */
const DEFAULT_CACHE_TTL_KEY = '5m';

/**
 * Lookup key whose price represents the unit in a single-price display.
 * Keys are sorted alphabetically in model-bank, so the first key of a TTL lookup is `1h`;
 * showing it would quote the 1-hour cache write as the model's cache-write price.
 */
const getDisplayLookupKey = (unit: LookupPricingUnit): string | undefined => {
  const prices = unit.lookup?.prices || {};
  if (unit.lookup?.pricingParams?.includes('ttl') && DEFAULT_CACHE_TTL_KEY in prices) {
    return DEFAULT_CACHE_TTL_KEY;
  }
  return Object.keys(prices)[0];
};

/**
 * Internal helper to extract the displayed unit rate from a pricing unit by strategy
 * - fixed: rate
 * - tiered: tiers[0].rate
 * - lookup: the default-TTL (`5m`) price for TTL lookups, otherwise the first price value
 */
const getRateFromUnit = (unit: PricingUnit): number | undefined => {
  switch (unit.strategy) {
    case 'fixed': {
      return unit.rate;
    }
    case 'tiered': {
      return unit.tiers?.[0]?.rate;
    }
    case 'lookup': {
      const key = getDisplayLookupKey(unit);
      return key ? unit.lookup.prices[key] : undefined;
    }
    default: {
      return undefined;
    }
  }
};

const getOriginalRateFromUnit = (unit: PricingUnit): number | undefined => {
  switch (unit.strategy) {
    case 'fixed': {
      return unit.originalRate;
    }
    case 'tiered': {
      return unit.tiers?.[0]?.originalRate;
    }
    case 'lookup': {
      const key = getDisplayLookupKey(unit);
      return key ? unit.lookup.originalPrices?.[key] : undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Get unit rate by unit name, used to deduplicate logic across helpers
 */
export const getUnitRateByName = (
  pricing?: Pricing,
  unitName?: PricingUnitName,
): number | undefined => {
  if (!pricing?.units || !unitName) return undefined;
  const unit = pricing.units.find((u) => u.name === unitName);
  if (!unit) return undefined;
  return getRateFromUnit(unit);
};

/**
 * Get unit original rate by unit name when it is higher than the current rate.
 */
export const getOriginalUnitRateByName = (
  pricing?: Pricing,
  unitName?: PricingUnitName,
): number | undefined => {
  if (!pricing?.units || !unitName) return undefined;
  const unit = pricing.units.find((u) => u.name === unitName);
  if (!unit) return undefined;

  const originalRate = getOriginalRateFromUnit(unit);
  const currentRate = getRateFromUnit(unit);
  if (typeof originalRate !== 'number' || typeof currentRate !== 'number') return undefined;

  return originalRate > currentRate ? originalRate : undefined;
};

/**
 * Get text input unit rate from pricing
 * - fixed: rate
 * - tiered: tiers[0].rate
 * - lookup: Object.values(lookup.prices)[0]
 */
export function getTextInputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'textInput');
}

/**
 * Get text output unit rate from pricing
 */
export function getTextOutputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'textOutput');
}

/**
 * Get audio input unit rate from pricing
 */
export function getAudioInputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'audioInput');
}

/**
 * Get audio output unit rate from pricing
 */
export function getAudioOutputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'audioOutput');
}

/**
 * Get cached text input unit rate from pricing
 */
export function getCachedTextInputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'textInput_cacheRead');
}

/**
 * Get write cache input unit rate from pricing (TextInputCacheWrite)
 */
export function getWriteCacheInputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'textInput_cacheWrite');
}

type CacheWriteUsage = Pick<ModelTokensUsage, 'inputWriteCacheTokens' | 'inputWriteCacheTokens1h'>;

// A 1h write costs 8/5 of a 5m write and is already included once in the total.
const cacheWriteFifths = (total = 0, oneHour = 0) => total * 5 + oneHour * 3;

/** Cache-write tokens expressed in 5-minute writes. */
export const weighCacheWriteTokens = (usage: CacheWriteUsage): number =>
  cacheWriteFifths(usage.inputWriteCacheTokens, usage.inputWriteCacheTokens1h) / 5;

// Preserve the quoted decimal digits, including rates printed in scientific notation.
const decimalParts = (value: number) => {
  if (Number.isSafeInteger(value)) return { digits: value, exponent: 0 };

  const text = String(value);
  const e = text.indexOf('e');
  const mantissa = e === -1 ? text : text.slice(0, e);
  const exponent = e === -1 ? 0 : Number(text.slice(e + 1));
  const dot = mantissa.indexOf('.');
  if (dot === -1) return { digits: mantissa, exponent };

  return {
    digits: mantissa.slice(0, dot) + mantissa.slice(dot + 1),
    exponent: exponent - (mantissa.length - dot - 1),
  };
};

/** Unrounded amount for display. Keep the decimal scale until after multiplication. */
export const computeCacheWriteCredits = (usage: CacheWriteUsage, rate: number): number => {
  const fifths = cacheWriteFifths(usage.inputWriteCacheTokens, usage.inputWriteCacheTokens1h);
  if (!Number.isFinite(rate) || !Number.isFinite(fifths)) return (fifths / 5) * rate;

  const { digits, exponent } = decimalParts(rate);
  const product = fifths * Number(digits);
  const divisor = 5 * 10 ** -exponent;
  if (
    Number.isSafeInteger(fifths) &&
    Number.isSafeInteger(product) &&
    Number.isSafeInteger(divisor)
  )
    return product / divisor;

  return fifths % 5 === 0 ? (fifths / 5) * rate : (fifths * rate) / 5;
};

// Keep the 3/5 premium separate from the display weight until settlement.
const billableQuantity = (quantity: number, oneHour: number) => {
  if (oneHour === 0) return decimalParts(quantity);

  const tenths = cacheWriteFifths(quantity, oneHour) * 2;
  if (Number.isInteger(quantity) && Number.isInteger(oneHour) && Number.isSafeInteger(tenths))
    return { digits: tenths, exponent: -1 };

  const total = decimalParts(quantity);
  const long = decimalParts(oneHour);
  const exponent = Math.min(total.exponent, long.exponent);
  const totalUnits = BigInt(total.digits) * 10n ** BigInt(total.exponent - exponent);
  const longUnits = BigInt(long.digits) * 10n ** BigInt(long.exponent - exponent);
  return { digits: totalUnits * 10n + longUnits * 6n, exponent: exponent - 1 };
};

/** Round one billable portion only after applying the rate and converting to USD. */
export const ceilUsageCredits = (
  quantity: number,
  rate: number,
  exchange: number,
  oneHour = 0,
): number => {
  if (
    !Number.isFinite(quantity) ||
    !Number.isFinite(oneHour) ||
    !Number.isFinite(rate) ||
    !Number.isFinite(exchange) ||
    exchange <= 0
  )
    return Math.ceil(((quantity + oneHour * 0.6) * rate) / exchange);

  if ((quantity === 0 && oneHour === 0) || rate === 0) return 0;
  if (
    oneHour === 0 &&
    exchange === 1 &&
    Number.isSafeInteger(quantity) &&
    Number.isSafeInteger(rate)
  )
    return quantity * rate;

  const amount = billableQuantity(quantity, oneHour);
  const price = decimalParts(rate);
  const fx = decimalParts(exchange);
  const shift = amount.exponent + price.exponent - fx.exponent;
  // Stay in safe integers for ordinary token counts and rates. Divide only after
  // removing the remainder so a near-integer quotient cannot hide a fraction.
  const numerator = Number(amount.digits) * Number(price.digits) * 10 ** Math.max(shift, 0);
  const denominator = Number(fx.digits) * 10 ** Math.max(-shift, 0);
  if (Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)) {
    const remainder = numerator % denominator;
    return (numerator - remainder) / denominator + (remainder > 0 ? 1 : 0);
  }

  const exactNumerator =
    BigInt(amount.digits) * BigInt(price.digits) * 10n ** BigInt(Math.max(shift, 0));
  const exactDenominator = BigInt(fx.digits) * 10n ** BigInt(Math.max(-shift, 0));
  const quotient = exactNumerator / exactDenominator;
  return Number(exactNumerator % exactDenominator > 0n ? quotient + 1n : quotient);
};

/**
 * Get cached audio input unit rate from pricing
 */
export function getCachedAudioInputUnitRate(pricing?: Pricing): number | undefined {
  return getUnitRateByName(pricing, 'audioInput_cacheRead');
}
