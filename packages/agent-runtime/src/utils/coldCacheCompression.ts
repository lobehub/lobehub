import type { CompressionModelConfig, CompressionTransport } from '../transport';
import type { CompressionCacheSignal } from '../types';
import { hasEnoughCompressibleHistory, type TokenCountOptions } from './tokenCounter';

/**
 * Smallest raw history beyond the kept tail that compresses early. Compression is
 * lossy, so a short conversation keeps its full history. Counting excludes an
 * existing summary, so a compressed conversation must grow this much again before
 * the next early compression.
 */
export const COLD_CACHE_MIN_COMPRESSIBLE_TOKENS = 80_000;

/**
 * Shortest idle gap that compresses early, unless the cache lives longer. The
 * summary runs before the user's request and delays its reply, so a reading
 * pause never triggers it; only a return after a real break does.
 */
export const COLD_CACHE_MIN_IDLE_MS = 3_600_000;

/**
 * Lowest input price, in USD per 1M tokens, of a model whose history compresses
 * early. Resending a cheap model's history costs little, so it keeps the
 * ordinary threshold.
 */
export const COLD_CACHE_MIN_MAIN_INPUT_RATE = 2;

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
   * `resolveLatestRequestGapMs`). `cache` errs toward cold, which is safe for
   * picking a summarizer but not for compressing early.
   */
  latestRequestGapMs: number | undefined;
  mainModel?: Partial<CompressionModelConfig>;
  /** Ordinary compression threshold, which scales the minimum compressible floor. */
  threshold: number;
  thresholdOptions?: Pick<TokenCountOptions, 'driftMultiplier' | 'minCompressibleTokens'>;
}

/**
 * Whether to compress below the ordinary threshold because the user returns to
 * a long conversation of an expensive model after its prompt cache expired, so
 * the next request would resend the whole history at full price.
 *
 * Requires all of: a cold cache and an idle gap of at least
 * {@link COLD_CACHE_MIN_IDLE_MS}; {@link COLD_CACHE_MIN_COMPRESSIBLE_TOKENS} of
 * history; a main model priced at least {@link COLD_CACHE_MIN_MAIN_INPUT_RATE};
 * and a cheaper summarizer, picked the way `compress_context` picks it. The
 * compression then never falls back to the main model. Anything unknown keeps
 * the ordinary threshold.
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
  if (
    latestRequestGapMs === undefined ||
    latestRequestGapMs < Math.max(cache.ttlMs, COLD_CACHE_MIN_IDLE_MS)
  )
    return false;

  if (!compressionTransport?.resolveInputRate || !mainModel?.model || !mainModel.provider)
    return false;
  const compressible = compressibleTokens();
  if (
    compressible < COLD_CACHE_MIN_COMPRESSIBLE_TOKENS ||
    !hasEnoughCompressibleHistory(compressible, threshold, thresholdOptions)
  )
    return false;

  const main = { model: mainModel.model, provider: mainModel.provider };
  // Called on the transport: a server adapter is a class that reads `this`.
  const resolveInputRate = (model: CompressionModelConfig) =>
    compressionTransport.resolveInputRate!(model);
  try {
    const summarizer = compressionModel ?? (await compressionTransport.resolveModel?.());
    if (!summarizer || isSameModel(summarizer, main)) return false;

    const [mainRate, summarizerRate] = await Promise.all([
      resolveInputRate(main),
      resolveInputRate(summarizer),
    ]);
    if (mainRate === undefined || summarizerRate === undefined) return false;

    return mainRate >= COLD_CACHE_MIN_MAIN_INPUT_RATE && summarizerRate < mainRate;
  } catch (error) {
    console.warn('[call_llm] Failed to price a cold-cache compression:', error);
    return false;
  }
};
