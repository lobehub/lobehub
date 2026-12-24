import type { ModelTokensUsage } from '@lobechat/types';
import { weighCacheWriteTokens } from '@lobechat/utils/pricing';
import debug from 'debug';
import type {
  FixedPricingUnit,
  LookupPricingUnit,
  Pricing,
  PricingUnit,
  PricingUnitName,
  TieredPricingUnit,
} from 'model-bank';

import { CREDITS_PER_DOLLAR, USD_TO_CNY } from '../../../const/currency';
import { DEFAULT_CACHE_TTL } from '../../protocols/anthropicMessages/resolveCacheTTL';

const log = debug('lobe-cost:computeChatPricing');

export interface PricingUnitBreakdown {
  cost: number;
  credits: number;
  currency: string | 'USD' | 'CNY';
  /**
   * For lookup strategies we expose the resolved key.
   */
  lookupKey?: string;
  quantity: number;
  /**
   * Extra details for tiered strategies to help consumers render ladders.
   */
  segments?: Array<{ credits: number; quantity: number; rate: number }>;
  unit: PricingUnit;
}

export interface PricingComputationIssue {
  reason: string;
  unit: PricingUnit;
}

export interface ComputeChatCostOptions {
  /**
   * Input parameters used by lookup strategies (e.g. ttl, thinkingMode).
   */
  lookupParams?: Record<string, string | number | boolean>;
  /**
   * Exchange rate for CNY to USD conversion. Defaults to USD_TO_CNY constant.
   * Useful for testing with fixed exchange rates.
   */
  usdToCnyRate?: number;
}

export interface PricingComputationResult {
  breakdown: PricingUnitBreakdown[];
  issues: PricingComputationIssue[];
  totalCost: number;
  totalCredits: number;
}

interface UnitQuantityResolverContext {
  hasDedicatedAudioCacheReadUnit: boolean;
  hasDedicatedAudioInputUnit: boolean;
  hasDedicatedImageCacheReadUnit: boolean;
  hasDedicatedModalityCacheReadUnit: boolean;
}

type UnitQuantityResolver = (
  usage: ModelTokensUsage,
  context: UnitQuantityResolverContext,
) => number | undefined;

const hasCachedModalityBreakdown = (usage: ModelTokensUsage) =>
  typeof usage.inputCachedTextTokens === 'number' ||
  typeof usage.inputCachedImageTokens === 'number' ||
  typeof usage.inputCachedAudioTokens === 'number' ||
  typeof usage.inputCachedVideoTokens === 'number';

const subtractCachedTokens = (
  totalTokens: number | undefined,
  cachedTokens: number | undefined,
): number | undefined => {
  if (typeof totalTokens !== 'number') return undefined;

  return Math.max(0, totalTokens - (cachedTokens ?? 0));
};

const resolveInputTextTokens = (usage: ModelTokensUsage) => {
  if (hasCachedModalityBreakdown(usage)) {
    return subtractCachedTokens(usage.inputTextTokens, usage.inputCachedTextTokens);
  }

  return usage.inputTextTokens;
};

const resolveInputImageTokens = (usage: ModelTokensUsage) => {
  if (hasCachedModalityBreakdown(usage)) {
    return subtractCachedTokens(usage.inputImageTokens, usage.inputCachedImageTokens);
  }

  return usage.inputImageTokens;
};

const resolveInputAudioTokens = (usage: ModelTokensUsage) => {
  if (hasCachedModalityBreakdown(usage)) {
    return subtractCachedTokens(usage.inputAudioTokens, usage.inputCachedAudioTokens);
  }

  return usage.inputAudioTokens;
};

const resolveInputVideoTokens = (usage: ModelTokensUsage) => {
  if (hasCachedModalityBreakdown(usage)) {
    return subtractCachedTokens(usage.inputVideoTokens, usage.inputCachedVideoTokens);
  }

  return usage.inputVideoTokens;
};

const sumDefinedTokens = (...values: Array<number | undefined>) => {
  const definedValues = values.filter((value): value is number => typeof value === 'number');
  if (definedValues.length === 0) return undefined;

  return definedValues.reduce((sum, value) => sum + value, 0);
};

const hasAudioInputBreakdown = (usage: ModelTokensUsage) =>
  typeof usage.inputAudioTokens === 'number';

const resolveTextPricedAudioTokens = (
  usage: ModelTokensUsage,
  context: UnitQuantityResolverContext,
) =>
  sumDefinedTokens(
    resolveInputTextTokens(usage),
    context.hasDedicatedAudioInputUnit ? undefined : resolveInputAudioTokens(usage),
  );

// reasoning tokens cost within output tokens
const resolveOutputTokens = (usage: ModelTokensUsage) => {
  const { outputTextTokens, totalOutputTokens, outputReasoningTokens = 0 } = usage;
  const reasoningTokens = outputReasoningTokens;

  if (typeof outputTextTokens === 'number') {
    return outputTextTokens + reasoningTokens;
  }

  if (typeof totalOutputTokens === 'number') {
    return totalOutputTokens;
  }

  if (typeof usage.outputReasoningTokens === 'number') {
    return usage.outputReasoningTokens;
  }

  return undefined;
};

const UNIT_QUANTITY_RESOLVERS: Partial<Record<PricingUnitName, UnitQuantityResolver>> = {
  textInput: (usage, context) => {
    const toolTokens = usage.inputToolTokens ?? 0;

    if (hasCachedModalityBreakdown(usage)) {
      const textPricedTokens = resolveTextPricedAudioTokens(usage, context);
      if (textPricedTokens === undefined && toolTokens === 0) return undefined;

      return (textPricedTokens ?? 0) + toolTokens;
    }

    if (usage.inputCacheMissTokens !== undefined) {
      // inputCacheMissTokens only covers non-cached prompt tokens;
      // tool-use tokens (e.g. grounding results) are billed at the same input rate
      // and must be added here because there is no separate toolInput pricing unit.
      // Provider aggregate miss counts include audio. Subtract it only when a dedicated audio
      // unit exists; image/video allocation intentionally keeps its pre-audio behavior.
      const dedicatedAudioTokens = context.hasDedicatedAudioInputUnit
        ? (usage.inputAudioTokens ?? 0)
        : 0;

      return Math.max(0, usage.inputCacheMissTokens - dedicatedAudioTokens) + toolTokens;
    }

    if (typeof usage.inputCachedTokens === 'number' && typeof usage.totalInputTokens === 'number') {
      throw new Error(
        'Missing inputCacheMissTokens! You can set it by inputCacheMissTokens = totalInputTokens - inputCachedTokens',
      );
    }

    if (hasAudioInputBreakdown(usage)) {
      const textPricedTokens = resolveTextPricedAudioTokens(usage, context) ?? 0;
      const knownPromptTokens =
        (usage.inputTextTokens ?? 0) +
        (usage.inputAudioTokens ?? 0) +
        (usage.inputImageTokens ?? 0) +
        (usage.inputVideoTokens ?? 0);
      const promptTokensFromTotal = Math.max(0, (usage.totalInputTokens ?? 0) - toolTokens);
      // Keep unclassified provider tokens (for example citations) in the text bucket.
      const unclassifiedTokens = Math.max(0, promptTokensFromTotal - knownPromptTokens);

      return textPricedTokens + unclassifiedTokens + toolTokens;
    }

    // When tool tokens are present, totalInputTokens already includes them
    // (set by the converter as promptTokenCount + toolUsePromptTokenCount).
    // Prefer totalInputTokens over inputTextTokens to avoid underbilling.
    if (toolTokens > 0) {
      return usage.totalInputTokens;
    }

    return resolveInputTextTokens(usage) ?? usage.totalInputTokens;
  },
  textInput_cacheRead: (usage, context) => {
    if (hasCachedModalityBreakdown(usage) && context.hasDedicatedModalityCacheReadUnit) {
      if (typeof usage.inputCachedTokens === 'number') {
        return Math.max(
          0,
          usage.inputCachedTokens -
            (context.hasDedicatedAudioCacheReadUnit ? (usage.inputCachedAudioTokens ?? 0) : 0) -
            (context.hasDedicatedImageCacheReadUnit ? (usage.inputCachedImageTokens ?? 0) : 0),
        );
      }

      // `textInput_cacheRead` is the fallback bucket for same-price cached modalities.
      // For Gemini 3.1 Flash-Lite, text/image/video cache reads share one rate while
      // audio has a dedicated higher rate.
      return sumDefinedTokens(
        usage.inputCachedTextTokens,
        context.hasDedicatedImageCacheReadUnit ? undefined : usage.inputCachedImageTokens,
        context.hasDedicatedAudioCacheReadUnit ? undefined : usage.inputCachedAudioTokens,
        usage.inputCachedVideoTokens,
      );
    }

    return usage.inputCachedTokens;
  },
  textInput_cacheWrite: (usage) => usage.inputWriteCacheTokens,
  textOutput: resolveOutputTokens,

  imageInput: resolveInputImageTokens,
  imageInput_cacheRead: (usage) => usage.inputCachedImageTokens,
  imageOutput: (usage) => usage.outputImageTokens,

  videoInput: resolveInputVideoTokens,
  videoGeneration: (usage) => usage.outputVideoTokens,

  imageGeneration: () => undefined,

  audioInput: resolveInputAudioTokens,
  audioInput_cacheRead: (usage) => usage.inputCachedAudioTokens,
  audioOutput: (usage) => usage.outputAudioTokens,
};

/**
 * Convert currency-specific credits to USD credits and ceil to integer
 * @param credits - Credits in the original currency
 * @param currency - The currency of the credits ('USD' or 'CNY')
 * @param usdToCnyRate - Exchange rate for CNY to USD conversion (defaults to USD_TO_CNY constant)
 * @returns USD-equivalent credits (ceiled to integer)
 */
const toUSDCredits = (
  credits: number,
  currency: string = 'USD',
  usdToCnyRate = USD_TO_CNY,
): number => {
  const usdCredits = currency === 'CNY' ? credits / usdToCnyRate : credits;
  return Math.ceil(usdCredits);
};

/**
 * Convert credits to USD dollar amount
 * @param credits - USD credits
 * @returns USD dollar amount
 */
const creditsToUSD = (credits: number) => credits / CREDITS_PER_DOLLAR;

/**
 * Returns raw credits, which will be rounded up uniformly at the final aggregation stage.
 */
const computeFixedCredits = (unit: FixedPricingUnit, quantity: number) => quantity * unit.rate;

/**
 * Google provider uses new pricing for entire input and output when exceeding threshold, not tiered calculation
 * TODO: Some providers do use tiered calculation, such as Zhipu
 */
const computeTieredCredits = (
  unit: TieredPricingUnit,
  quantity: number,
  tierQuantity?: number,
): { credits: number; segments: Array<{ credits: number; quantity: number; rate: number }> } => {
  if (quantity <= 0) return { credits: 0, segments: [] };

  const segments: Array<{ credits: number; quantity: number; rate: number }> = [];
  const tiers = unit.tiers ?? [];
  if (tiers.length === 0) return { credits: 0, segments };

  // Use tierQuantity (from tierBy) to select the tier, but bill based on actual quantity
  const lookupQuantity = tierQuantity ?? quantity;

  // Google and other providers charge the entire quantity at the new rate when exceeding threshold
  const matchedTier =
    tiers.find((tier) => {
      const limit = tier.upTo === 'infinity' ? Number.POSITIVE_INFINITY : tier.upTo;
      return lookupQuantity <= limit;
    }) ?? tiers.at(-1);

  if (!matchedTier) return { credits: 0, segments };

  const credits = quantity * matchedTier.rate;
  segments.push({ credits, quantity, rate: matchedTier.rate });

  return { credits, segments };
};

/**
 * Lookup params a chat card can key on the request's own usage. Callers never pass these:
 * the ranges are in million tokens (e.g. `[0.032, 0.128]`) and the thinking flag is
 * `[true]`/`[false]`, so they are resolved here from the reported token counts.
 */
const resolveUsageLookupParam = (
  param: string,
  usage: ModelTokensUsage,
): number | boolean | undefined => {
  switch (param) {
    // Providers such as Qwen pick the input tier from the whole prompt, cached part included.
    case 'textInputRange': {
      return usage.totalInputTokens ?? usage.inputTextTokens;
    }
    case 'textOutputRange': {
      return resolveOutputTokens(usage);
    }
    // Thinking output is only billed at the thinking rate when the model actually reasoned.
    case 'thinkingMode': {
      return (usage.outputReasoningTokens ?? 0) > 0;
    }
  }
};

const RANGE_SEGMENT = /^\[\s*([\d.]+)\s*,\s*([\d.]+|infinity)\s*\]$/;
const LITERAL_SEGMENT = /^\[([^,]*)\]$/;

/**
 * Matches one `_`-separated lookup key segment against a param value.
 * Ranges are left-open and right-closed (`(lo, hi]`, with 0 included), matching vendor
 * wording such as "32K < tokens ≤ 128K".
 */
const matchesKeySegment = (segment: string, value: string | number | boolean) => {
  const range = RANGE_SEGMENT.exec(segment);
  if (range) {
    if (typeof value !== 'number') return false;
    const millions = value / 1_000_000;
    const lower = Number(range[1]);
    const upper = range[2] === 'infinity' ? Number.POSITIVE_INFINITY : Number(range[2]);

    return (millions > lower || (lower === 0 && millions === 0)) && millions <= upper;
  }

  const literal = LITERAL_SEGMENT.exec(segment);
  if (literal) return literal[1] === String(value);

  return segment === String(value);
};

const resolveLookupKey = (
  unit: LookupPricingUnit,
  usage: ModelTokensUsage,
  options: ComputeChatCostOptions | undefined,
): { key?: string; missingParams?: string[] } => {
  if (!unit.lookup?.pricingParams?.length) return { key: undefined };

  const missingParams: string[] = [];
  const values = unit.lookup.pricingParams.map((param) => {
    // Paths that never resolve a TTL (e.g. OpenAI-compatible providers falling back to an
    // Anthropic card) still write to the cache, which the API does for its default 5 minutes.
    const source =
      options?.lookupParams?.[param] ??
      (param === 'ttl' && DEFAULT_CACHE_TTL in unit.lookup.prices
        ? DEFAULT_CACHE_TTL
        : resolveUsageLookupParam(param, usage));
    if (source === undefined || source === null) missingParams.push(param);

    return source;
  });

  if (missingParams.length > 0) return { key: undefined, missingParams };

  const resolvedValues = values as Array<string | number | boolean>;
  const exactKey = resolvedValues.map(String).join('_');
  if (exactKey in unit.lookup.prices) return { key: exactKey };

  const matchedKey = Object.keys(unit.lookup.prices).find((key) => {
    const segments = key.split('_');
    return (
      segments.length === resolvedValues.length &&
      segments.every((segment, index) => matchesKeySegment(segment, resolvedValues[index]))
    );
  });

  return { key: matchedKey ?? exactKey };
};

const computeLookupCredits = (
  unit: LookupPricingUnit,
  quantity: number,
  usage: ModelTokensUsage,
  options: ComputeChatCostOptions | undefined,
): { credits: number; issues?: PricingComputationIssue; key?: string } => {
  const { key, missingParams } = resolveLookupKey(unit, usage, options);

  if (missingParams && missingParams.length > 0) {
    return {
      credits: 0,
      issues: {
        reason: `Missing lookup params: ${missingParams.join(', ')}`,
        unit,
      },
    };
  }

  if (!key) {
    return {
      credits: 0,
      issues: {
        reason: 'Lookup key could not be resolved',
        unit,
      },
    };
  }

  const lookupRate = unit.lookup.prices?.[key];
  if (typeof lookupRate !== 'number') {
    return {
      credits: 0,
      issues: {
        reason: `Lookup price not found for key "${key}"`,
        unit,
      },
      key,
    };
  }

  return {
    credits: quantity * lookupRate,
    key,
  };
};

const resolveQuantity = (
  unit: PricingUnit,
  usage: ModelTokensUsage,
  context: UnitQuantityResolverContext,
) => {
  // Character-billed units (e.g. TTS) count input characters instead of tokens.
  if (unit.unit === 'millionCharacters') {
    return unit.name === 'textInput' ? usage.inputCharacters : undefined;
  }

  const resolver = UNIT_QUANTITY_RESOLVERS[unit.name as PricingUnitName];
  const quantity = resolver?.(usage, context);
  return typeof quantity === 'number' ? quantity : undefined;
};

/**
 * Splits cache writes between the TTL prices a lookup card quotes. Everything else, including
 * writes whose split is unknown, is priced as one quantity with the caller's params.
 */
const resolveLookupPortions = (
  unit: LookupPricingUnit,
  quantity: number,
  usage: ModelTokensUsage,
  options: ComputeChatCostOptions | undefined,
): { options: ComputeChatCostOptions | undefined; quantity: number }[] => {
  const oneHourTokens = usage.inputWriteCacheTokens1h;
  if (
    unit.name !== 'textInput_cacheWrite' ||
    oneHourTokens === undefined ||
    !unit.lookup.pricingParams.includes('ttl')
  ) {
    return [{ options, quantity }];
  }

  // A card may quote the default TTL alone.
  if (!('1h' in unit.lookup.prices)) {
    const lookupParams = { ...options?.lookupParams, ttl: DEFAULT_CACHE_TTL };
    return [{ options: { ...options, lookupParams }, quantity: weighCacheWriteTokens(usage) }];
  }

  return [
    { quantity: quantity - oneHourTokens, ttl: DEFAULT_CACHE_TTL },
    { quantity: oneHourTokens, ttl: '1h' },
  ]
    .filter((portion) => portion.quantity > 0)
    .map(({ quantity, ttl }) => ({
      options: { ...options, lookupParams: { ...options?.lookupParams, ttl } },
      quantity,
    }));
};

/**
 * 1. Keep raw credits for each item (may be decimal)
 * 2. Round up uniformly at the totals stage to prevent cost undercounting
 */
export const computeChatCost = (
  pricing: Pricing | undefined,
  usage: ModelTokensUsage,
  options?: ComputeChatCostOptions,
): PricingComputationResult | undefined => {
  if (!pricing) return undefined;

  const breakdown: PricingUnitBreakdown[] = [];
  const issues: PricingComputationIssue[] = [];
  const currency = pricing.currency || 'USD';
  const usdToCnyRate = options?.usdToCnyRate ?? USD_TO_CNY;
  const pricingUnitNames = new Set(pricing.units.map((unit) => unit.name));
  const hasDedicatedAudioCacheReadUnit = pricingUnitNames.has('audioInput_cacheRead');
  const hasDedicatedAudioInputUnit = pricingUnitNames.has('audioInput');
  const hasDedicatedImageCacheReadUnit = pricingUnitNames.has('imageInput_cacheRead');

  if (
    typeof usage.inputCachedTokens === 'number' &&
    usage.inputCachedTokens > 0 &&
    typeof usage.inputAudioTokens === 'number' &&
    usage.inputAudioTokens > 0 &&
    typeof usage.inputCachedAudioTokens !== 'number' &&
    (hasDedicatedAudioInputUnit || hasDedicatedAudioCacheReadUnit)
  ) {
    // Aggregate cache usage does not reveal how many audio tokens received cache pricing.
    // Dedicated audio units make that split material, so returning a cost would require guessing.
    return undefined;
  }

  const resolverContext: UnitQuantityResolverContext = {
    hasDedicatedAudioCacheReadUnit,
    hasDedicatedAudioInputUnit,
    hasDedicatedImageCacheReadUnit,
    hasDedicatedModalityCacheReadUnit:
      hasDedicatedAudioCacheReadUnit || hasDedicatedImageCacheReadUnit,
  };

  for (const unit of pricing.units) {
    const quantity = resolveQuantity(unit, usage, resolverContext);
    if (quantity === undefined) continue;

    // Only lookup cards can quote a 1h cache-write price; the others quote the 5m one.
    const pricedQuantity =
      unit.name === 'textInput_cacheWrite' ? weighCacheWriteTokens(usage) : quantity;

    if (unit.strategy === 'fixed') {
      if (unit.unit !== 'millionTokens' && unit.unit !== 'millionCharacters')
        throw new Error(`Unsupported chat pricing unit: ${unit.unit}`);

      const fixedUnit = unit as FixedPricingUnit;
      const rawCredits = computeFixedCredits(fixedUnit, pricedQuantity);
      const usdCredits = toUSDCredits(rawCredits, currency, usdToCnyRate);
      breakdown.push({
        cost: creditsToUSD(usdCredits),
        credits: usdCredits,
        quantity,
        currency,
        unit,
      });
      continue;
    }

    if (unit.strategy === 'tiered') {
      const tieredUnit = unit as TieredPricingUnit;
      // Use totalInputTokens to determine the tier — providers like OpenAI and Google
      // set pricing tiers based on total prompt size, not per-unit quantity.
      const tierQuantity = usage.totalInputTokens ?? usage.inputTextTokens;
      const { credits: rawCredits, segments } = computeTieredCredits(
        tieredUnit,
        pricedQuantity,
        tierQuantity,
      );
      const usdCredits = toUSDCredits(rawCredits, currency, usdToCnyRate);
      breakdown.push({
        cost: creditsToUSD(usdCredits),
        credits: usdCredits,
        quantity,
        currency,
        segments,
        unit,
      });
      continue;
    }

    if (unit.strategy === 'lookup') {
      const lookupUnit = unit as LookupPricingUnit;
      for (const portion of resolveLookupPortions(lookupUnit, quantity, usage, options)) {
        const {
          credits: rawCredits,
          key,
          issues: lookupIssue,
        } = computeLookupCredits(lookupUnit, portion.quantity, usage, portion.options);

        if (lookupIssue) issues.push(lookupIssue);

        const usdCredits = toUSDCredits(rawCredits, currency, usdToCnyRate);
        breakdown.push({
          cost: creditsToUSD(usdCredits),
          credits: usdCredits,
          lookupKey: key,
          quantity: portion.quantity,
          currency,
          unit,
        });
      }
      continue;
    }

    issues.push({ reason: 'Unsupported pricing strategy', unit });
  }

  // Sum up USD credits from all breakdown items
  const rawTotalCredits = breakdown.reduce((sum, item) => sum + item.credits, 0);
  const totalCredits = Math.ceil(rawTotalCredits);
  // !: totalCredits has been uniformly rounded up to integer USD credits, divided by CREDITS_PER_DOLLAR naturally retains only 6 decimal places, no additional processing needed
  const totalCost = creditsToUSD(totalCredits);

  log(`computeChatPricing breakdown: ${JSON.stringify(breakdown, null, 2)}`);

  return {
    breakdown,
    issues,
    totalCost,
    totalCredits,
  };
};
