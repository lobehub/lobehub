import { USD_TO_CNY } from '@lobechat/const';
import { LOBE_DEFAULT_MODEL_LIST, modellix, ModelProvider, type Pricing } from 'model-bank';

import { type ModelUsage } from '@/types/message';
import {
  getCachedTextInputUnitRate,
  getTextInputUnitRate,
  getTextOutputUnitRate,
  getWriteCacheInputUnitRate,
} from '@/utils/pricing';

const PER_MILLION = 1_000_000;

// Keep the first priced card as the fallback for messages with a different provider.
const pricingByKey = new Map<string, Pricing | undefined>();
for (const { id, pricing, providerId } of LOBE_DEFAULT_MODEL_LIST) {
  pricingByKey.set(`${providerId}/${id}`, pricing);
  if (pricing && !pricingByKey.has(id)) pricingByKey.set(id, pricing);
}
// Modellix prices apply only to its own provider, never to bare IDs on other providers.
const modellixPricing = new Map(modellix.map(({ id, pricing }) => [id, pricing]));

const pricingProviders = new Map([
  ['antigravity', 'google'],
  ['claude-code', 'anthropic'],
  ['codex', 'openai'],
  ['deepseek-harness', 'deepseek'],
  ['grok-build', 'xai'],
  ['kimi-code', 'moonshot'],
]);

const lookupPricing = (provider?: string | null, model?: string | null): Pricing | undefined => {
  if (!model) return undefined;

  const pricingProvider = provider ? (pricingProviders.get(provider) ?? provider) : undefined;
  const exactKey = pricingProvider ? `${pricingProvider}/${model}` : undefined;
  if (exactKey && pricingByKey.has(exactKey)) return pricingByKey.get(exactKey);

  const lookup = (modelId: string) => {
    if (provider === ModelProvider.Modellix && modellixPricing.has(modelId))
      return modellixPricing.get(modelId);
    const segments = modelId.toLowerCase().split('/');
    const vendor = segments.length > 1 ? segments[0] : undefined;
    const short = segments.at(-1)!.replace(/\[1m\]$/, '');
    const normalized = short.startsWith('claude-') ? short.replaceAll('.', '-') : short;
    const unversioned = normalized.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, '');

    return (
      (pricingProvider && pricingByKey.get(`${pricingProvider}/${modelId}`)) ||
      (vendor && pricingByKey.get(`${vendor}/${normalized}`)) ||
      pricingByKey.get(modelId) ||
      (pricingProvider && pricingByKey.get(`${pricingProvider}/${normalized}`)) ||
      pricingByKey.get(normalized) ||
      (pricingProvider && pricingByKey.get(`${pricingProvider}/${unversioned}`)) ||
      pricingByKey.get(unversioned)
    );
  };

  const withoutEffort = model.replace(/-(?:minimal|low|medium|high|xhigh|max)(?=\[1m\]$|$)/i, '');
  return lookup(model) ?? (withoutEffort === model ? undefined : lookup(withoutEffort));
};

// Pricing rates live in the model's currency (per million tokens). Normalize to
// USD so every aggregate is comparable regardless of the model's listed currency.
const toUsdRate = (rate: number | undefined, currency?: string): number | undefined =>
  rate === undefined ? undefined : currency === 'CNY' ? rate / USD_TO_CNY : rate;

export interface MessageCostSplit {
  cachedInputCost: number;
  /** Input tokens that missed the cache and were freshly processed. */
  cacheMissTokens: number;
  /** Cached input tokens that were read (cache hits). */
  cacheReadTokens: number;
  /** USD saved by reading from cache instead of paying full input rate. */
  cacheSavings: number;
  cacheWriteCost: number;
  cacheWriteTokens: number;
  /** Input cost for tokens that missed the cache (USD). */
  inputCost: number;
  inputTokens: number;
  outputCost: number;
  outputTokens: number;
  priced: boolean;
  totalCost: number;
  totalTokens: number;
}

/**
 * Split a single assistant message's usage into input / output / cache-write
 * cost + token components, using model-bank pricing. The cost split is scaled to
 * the authoritative billed `storedCost` so per-bucket sums always match the
 * headline cost; when pricing is unknown the whole billed cost falls into input.
 */
export const computeMessageCostSplit = (
  usage: ModelUsage | undefined,
  provider?: string | null,
  model?: string | null,
  storedCost = 0,
): MessageCostSplit => {
  const pricing = lookupPricing(provider, model);
  const currency = pricing?.currency;

  const inputRate = toUsdRate(getTextInputUnitRate(pricing), currency);
  const cachedRate = toUsdRate(getCachedTextInputUnitRate(pricing), currency) ?? inputRate;
  const writeRate = toUsdRate(getWriteCacheInputUnitRate(pricing), currency) ?? inputRate;
  const outputRate = toUsdRate(getTextOutputUnitRate(pricing), currency);

  const cacheReadTokens = usage?.inputCachedTokens ?? 0;
  const totalInputTokens = usage?.totalInputTokens ?? 0;
  const cacheMissTokens =
    usage?.inputCacheMissTokens ?? Math.max(0, totalInputTokens - cacheReadTokens);
  const toolTokens = usage?.inputToolTokens ?? 0;
  const cacheWriteTokens = usage?.inputWriteCacheTokens ?? 0;
  const outputTokens = usage?.totalOutputTokens ?? 0;

  let freshInputCost =
    inputRate === undefined ? 0 : ((cacheMissTokens + toolTokens) * inputRate) / PER_MILLION;
  let cacheReadCost = cachedRate === undefined ? 0 : (cacheReadTokens * cachedRate) / PER_MILLION;
  let cacheWriteCost = writeRate === undefined ? 0 : (cacheWriteTokens * writeRate) / PER_MILLION;
  let outputCost = outputRate === undefined ? 0 : (outputTokens * outputRate) / PER_MILLION;
  let computedTotal = freshInputCost + cacheReadCost + cacheWriteCost + outputCost;

  // Reconcile the split with the billed cost so cards == chart.
  if (storedCost > 0) {
    if (computedTotal > 0) {
      const scale = storedCost / computedTotal;
      freshInputCost *= scale;
      cacheReadCost *= scale;
      cacheWriteCost *= scale;
      outputCost *= scale;
    } else {
      // No pricing data — attribute the whole billed cost to input.
      freshInputCost = storedCost;
    }
    computedTotal = storedCost;
  }

  const cacheSavings =
    inputRate !== undefined && cachedRate !== undefined
      ? Math.max(0, (cacheReadTokens * (inputRate - cachedRate)) / PER_MILLION)
      : 0;

  return {
    cacheMissTokens,
    cacheReadTokens,
    cacheSavings,
    cachedInputCost: cacheReadCost,
    cacheWriteCost,
    cacheWriteTokens,
    inputCost: freshInputCost,
    inputTokens: totalInputTokens,
    outputCost,
    outputTokens,
    priced: storedCost > 0 || inputRate !== undefined || outputRate !== undefined,
    totalCost: computedTotal,
    totalTokens: usage?.totalTokens ?? totalInputTokens + outputTokens,
  };
};

/** Keep message totals and component sums in sync with the allocated run cost. */
export const reconcileRunCost = (split: MessageCostSplit, cost: number): MessageCostSplit => {
  if (!split.totalCost) return { ...split, inputCost: cost, priced: true, totalCost: cost };
  const ratio = cost / split.totalCost;
  return {
    ...split,
    cachedInputCost: split.cachedInputCost * ratio,
    cacheWriteCost: split.cacheWriteCost * ratio,
    inputCost: split.inputCost * ratio,
    outputCost: split.outputCost * ratio,
    priced: true,
    totalCost: cost,
  };
};
