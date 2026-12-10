import type {
  CompressionModelConfig,
  CompressionModelRates,
  CompressionTransport,
} from '../transport';
import type { CompressionCacheSignal } from '../types';
import { hasEnoughCompressibleHistory, type TokenCountOptions } from './tokenCounter';

/**
 * Estimated output tokens of a compression summary. The hand-off snapshot prompt
 * sets no length limit; overestimating it only makes the cold-cache check more
 * reluctant to compress.
 */
export const DEFAULT_COLD_SUMMARY_TOKENS = 4000;

/**
 * Requests after the next one that read the shortened prefix from cache before
 * it goes cold again. 1 assumes only one more step, which is conservative: every
 * further step or quick follow-up adds savings.
 */
export const DEFAULT_COLD_EXPECTED_CACHE_READS = 1;

export interface ColdCacheCompressionInput {
  /** History tokens the compression would summarize away (beyond the kept tail). */
  compressibleTokens: number;
  /** See {@link DEFAULT_COLD_EXPECTED_CACHE_READS}. */
  expectedCacheReads?: number;
  /** Prices of the run's own model. */
  mainRates: CompressionModelRates;
  /** Prices of the model that writes the summary on a cold cache. */
  summarizerRates: CompressionModelRates;
  /** See {@link DEFAULT_COLD_SUMMARY_TOKENS}. */
  summaryTokens?: number;
}

export interface ColdCacheCompressionEstimate {
  /** Cost of the summarization call. */
  cost: number;
  /** Cost the shorter prompt saves on the next request and its expected cache reads. */
  savings: number;
  worthIt: boolean;
}

/**
 * Whether compressing now beats sending the history as is, once the provider
 * prompt cache has expired.
 *
 * A cold cache makes the next request pay for its whole prompt again (at the
 * cache-write price under explicit caching, plain input otherwise), so every
 * token removed first is saved at that price, then at the cache-read price on
 * each later request that reuses the prefix. Summarizing costs the summarizer
 * reading the compressible history and writing the summary.
 *
 * Prices come from the first tier of tiered pricing, so a long context that
 * bills at a higher tier only understates the savings.
 */
export const estimateColdCacheCompression = ({
  compressibleTokens,
  expectedCacheReads = DEFAULT_COLD_EXPECTED_CACHE_READS,
  mainRates,
  summarizerRates,
  summaryTokens = DEFAULT_COLD_SUMMARY_TOKENS,
}: ColdCacheCompressionInput): ColdCacheCompressionEstimate => {
  const removedTokens = Math.max(0, compressibleTokens - summaryTokens);
  const rewritePrice = mainRates.cacheWrite ?? mainRates.input;
  const readPrice = mainRates.cacheRead ?? mainRates.input;

  const savings = removedTokens * (rewritePrice + readPrice * expectedCacheReads);
  const cost = compressibleTokens * summarizerRates.input + summaryTokens * summarizerRates.output;

  return { cost, savings, worthIt: savings > cost };
};

const isSameModel = (a: CompressionModelConfig, b: CompressionModelConfig) =>
  a.model === b.model && a.provider === b.provider;

export interface ColdCacheCompressionCheckInput {
  cache: CompressionCacheSignal;
  /**
   * History tokens the compression would summarize away (beyond the kept tail).
   * Lazy: counting walks the whole history, so it runs only for a cold cache.
   */
  compressibleTokens: () => number;
  /** Explicit `modelRuntimeConfig.compressionModel` of the run, which `compress_context` prefers. */
  compressionModel?: CompressionModelConfig;
  compressionTransport?: CompressionTransport;
  /**
   * Gap since the latest known request, erring toward warm (see
   * `resolveLatestRequestGapMs`). It must exceed the cache TTL as well: `cache`
   * errs toward cold, which is safe for picking a summarizer but would price a
   * cache write the next request does not pay.
   */
  latestRequestGapMs: number | undefined;
  mainModel?: Partial<CompressionModelConfig>;
  /** Ordinary compression threshold, which scales the minimum compressible floor. */
  threshold: number;
  thresholdOptions?: Pick<TokenCountOptions, 'driftMultiplier' | 'minCompressibleTokens'>;
}

/**
 * Whether to compress below the ordinary threshold because the prompt cache has
 * expired and summarizing first is cheaper than resending the history.
 *
 * Applies only to a cache measured cold by both the signal and the newest known
 * request time, a history above the minimum compressible floor, and known prices
 * for both the run's model and the cold-path summarizer, picked the way
 * `compress_context` picks it. Anything unknown keeps the ordinary threshold.
 */
export const shouldCompressOnColdCache = async ({
  cache,
  compressionModel,
  compressionTransport,
  compressibleTokens,
  latestRequestGapMs,
  mainModel,
  threshold,
  thresholdOptions,
}: ColdCacheCompressionCheckInput): Promise<boolean> => {
  if (cache.warm || cache.gapMs === undefined || cache.gapMs < 0) return false;
  if (latestRequestGapMs === undefined || latestRequestGapMs <= cache.ttlMs) return false;

  if (!compressionTransport?.resolveRates || !mainModel?.model || !mainModel.provider) return false;
  const compressible = compressibleTokens();
  if (!hasEnoughCompressibleHistory(compressible, threshold, thresholdOptions)) return false;

  const main = { model: mainModel.model, provider: mainModel.provider };
  // Called on the transport: a server adapter is a class that reads `this`.
  const resolveRates = (model: CompressionModelConfig) => compressionTransport.resolveRates!(model);
  try {
    const summarizer = compressionModel ?? (await compressionTransport.resolveModel?.()) ?? main;
    const [mainRates, summarizerRates] = await Promise.all([
      resolveRates(main),
      isSameModel(summarizer, main) ? undefined : resolveRates(summarizer),
    ]);
    if (!mainRates) return false;

    const resolvedSummarizerRates = isSameModel(summarizer, main) ? mainRates : summarizerRates;
    if (!resolvedSummarizerRates) return false;

    return estimateColdCacheCompression({
      compressibleTokens: compressible,
      mainRates,
      summarizerRates: resolvedSummarizerRates,
    }).worthIt;
  } catch (error) {
    console.warn('[call_llm] Failed to price a cold-cache compression:', error);
    return false;
  }
};
