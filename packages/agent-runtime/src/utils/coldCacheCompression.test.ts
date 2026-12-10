import { describe, expect, it, vi } from 'vitest';

import type { CompressionModelRates, CompressionTransport } from '../transport';
import { estimateColdCacheCompression, shouldCompressOnColdCache } from './coldCacheCompression';

/** USD per 1M tokens. */
const SONNET: CompressionModelRates = { cacheRead: 0.3, cacheWrite: 3.75, input: 3, output: 15 };
const FLASH: CompressionModelRates = { cacheRead: 0.03, input: 0.3, output: 2.5 };
const DEEPSEEK: CompressionModelRates = { cacheRead: 0.028, input: 0.28, output: 0.42 };

const main = { model: 'claude-sonnet', provider: 'lobehub' };
const flash = { model: 'gemini-flash', provider: 'lobehub' };

const coldCache = { gapMs: 600_000, ttlMs: 300_000, warm: false };

const createTransport = (
  rates: Record<string, CompressionModelRates | undefined>,
  summarizer: typeof flash | null = flash,
) =>
  ({
    resolveModel: vi.fn().mockResolvedValue(summarizer ?? undefined),
    resolveRates: vi.fn(async ({ model }: { model: string }) => rates[model]),
  }) as unknown as CompressionTransport;

describe('estimateColdCacheCompression', () => {
  it('pays off when a cheap model summarizes for a cache-write-priced model', () => {
    // Saves 56k × (3.75 + 0.3); costs 60k × 0.3 + 4k × 2.5.
    expect(
      estimateColdCacheCompression({
        compressibleTokens: 60_000,
        mainRates: SONNET,
        summarizerRates: FLASH,
      }),
    ).toEqual({ cost: 28_000, savings: 226_800, worthIt: true });
  });

  it('does not pay off when the main model has to summarize itself', () => {
    expect(
      estimateColdCacheCompression({
        compressibleTokens: 60_000,
        mainRates: SONNET,
        summarizerRates: SONNET,
      }).worthIt,
    ).toBe(false);
  });

  it('does not pay off for a model whose input is already cheaper than the summarizer', () => {
    expect(
      estimateColdCacheCompression({
        compressibleTokens: 60_000,
        mainRates: DEEPSEEK,
        summarizerRates: FLASH,
      }).worthIt,
    ).toBe(false);
  });

  it('prices a model without cache prices at its plain input', () => {
    const { savings } = estimateColdCacheCompression({
      compressibleTokens: 14_000,
      mainRates: { input: 1, output: 1 },
      summarizerRates: FLASH,
    });
    // 10k removed × (1 rewrite + 1 read)
    expect(savings).toBe(20_000);
  });
});

describe('shouldCompressOnColdCache', () => {
  const check = (overrides: Partial<Parameters<typeof shouldCompressOnColdCache>[0]> = {}) =>
    shouldCompressOnColdCache({
      cache: coldCache,
      compressibleTokens: () => 60_000,
      compressionTransport: createTransport({ [flash.model]: FLASH, [main.model]: SONNET }),
      latestRequestGapMs: 600_000,
      mainModel: main,
      threshold: 100_000,
      ...overrides,
    });

  it('compresses a cold cache when the cheap summarizer pays off', async () => {
    await expect(check()).resolves.toBe(true);
  });

  it('keeps the threshold while the cache is warm or its age is unknown', async () => {
    const compressibleTokens = vi.fn(() => 60_000);
    await expect(check({ cache: { ...coldCache, warm: true }, compressibleTokens })).resolves.toBe(
      false,
    );
    // A warm cache never pays for counting the history.
    expect(compressibleTokens).not.toHaveBeenCalled();
    await expect(check({ cache: { ttlMs: 300_000, warm: false } })).resolves.toBe(false);
  });

  it('keeps the threshold when the newest known request is still within the TTL', async () => {
    // The signal reads a stale group promptCache as cold; a later step refreshed the cache.
    await expect(check({ latestRequestGapMs: 60_000 })).resolves.toBe(false);
    await expect(check({ latestRequestGapMs: undefined })).resolves.toBe(false);
  });

  it('skips history below the minimum compressible floor', async () => {
    // Floor is 15k (15% of the 100k threshold), compared after the 1.25 drift.
    await expect(check({ compressibleTokens: () => 11_000 })).resolves.toBe(false);
  });

  it('skips when either price is unknown or the transport cannot price', async () => {
    await expect(
      check({ compressionTransport: createTransport({ [main.model]: SONNET }) }),
    ).resolves.toBe(false);
    await expect(
      check({ compressionTransport: createTransport({ [flash.model]: FLASH }) }),
    ).resolves.toBe(false);
    await expect(
      check({ compressionTransport: { resolveModel: vi.fn() } as unknown as CompressionTransport }),
    ).resolves.toBe(false);
  });

  it('prices the run model as the summarizer when no cheaper one is configured', async () => {
    const compressionTransport = createTransport({ [main.model]: SONNET }, null);
    await expect(check({ compressionTransport })).resolves.toBe(false);
    expect(compressionTransport.resolveRates).toHaveBeenCalledTimes(1);
  });

  it('prefers the run explicit compression model over the transport pick', async () => {
    const compressionTransport = createTransport({
      [main.model]: SONNET,
      'explicit-cheap': FLASH,
    });
    await expect(
      check({
        compressionModel: { model: 'explicit-cheap', provider: 'lobehub' },
        compressionTransport,
      }),
    ).resolves.toBe(true);
    expect(compressionTransport.resolveModel).not.toHaveBeenCalled();
  });

  it('keeps the threshold when pricing fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const compressionTransport = {
      resolveModel: vi.fn().mockRejectedValue(new Error('db down')),
      resolveRates: vi.fn(),
    } as unknown as CompressionTransport;
    await expect(check({ compressionTransport })).resolves.toBe(false);
    warn.mockRestore();
  });
});
