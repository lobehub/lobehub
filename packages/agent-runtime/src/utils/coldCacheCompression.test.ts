import { describe, expect, it, vi } from 'vitest';

import type { CompressionTransport } from '../transport';
import { shouldCompressOnColdCache } from './coldCacheCompression';

/** USD per 1M input tokens. */
const RATES: Record<string, number> = {
  'claude-sonnet': 3,
  'deepseek': 0.28,
  'gemini-flash': 0.3,
  'gemini-pro': 1.25,
};

const main = { model: 'claude-sonnet', provider: 'lobehub' };
const flash = { model: 'gemini-flash', provider: 'lobehub' };

const HOUR = 3_600_000;
const coldCache = { gapMs: 2 * HOUR, ttlMs: 300_000, warm: false };

const createTransport = (summarizer: typeof flash | null = flash, rates = RATES) =>
  ({
    resolveInputRate: vi.fn(async ({ model }: { model: string }) => rates[model]),
    resolveModel: vi.fn().mockResolvedValue(summarizer ?? undefined),
  }) as unknown as CompressionTransport;

describe('shouldCompressOnColdCache', () => {
  const check = (overrides: Partial<Parameters<typeof shouldCompressOnColdCache>[0]> = {}) =>
    shouldCompressOnColdCache({
      cache: coldCache,
      compressibleTokens: () => 120_000,
      compressionTransport: createTransport(),
      latestRequestGapMs: 2 * HOUR,
      mainModel: main,
      threshold: 500_000,
      ...overrides,
    });

  it('compresses a long, expensive conversation after an hour away with a cheaper summarizer', async () => {
    await expect(check()).resolves.toBe(true);
  });

  it('keeps the threshold while the cache is warm or its age is unknown', async () => {
    const compressibleTokens = vi.fn(() => 120_000);
    await expect(check({ cache: { ...coldCache, warm: true }, compressibleTokens })).resolves.toBe(
      false,
    );
    // A warm cache never pays for counting the history.
    expect(compressibleTokens).not.toHaveBeenCalled();
    await expect(check({ cache: { ttlMs: 300_000, warm: false } })).resolves.toBe(false);
  });

  it('keeps the threshold for a pause under an hour, even past a 5-minute TTL', async () => {
    await expect(check({ latestRequestGapMs: 10 * 60_000 })).resolves.toBe(false);
    await expect(check({ latestRequestGapMs: undefined })).resolves.toBe(false);
  });

  it('waits for the cache TTL when it is longer than an hour', async () => {
    await expect(
      check({ cache: { ...coldCache, ttlMs: 2 * HOUR }, latestRequestGapMs: 90 * 60_000 }),
    ).resolves.toBe(false);
  });

  it('keeps a history under 80K verbatim', async () => {
    await expect(check({ compressibleTokens: () => 60_000 })).resolves.toBe(false);
  });

  it('leaves a cheap main model to the ordinary threshold', async () => {
    await expect(check({ mainModel: { model: 'gemini-pro', provider: 'google' } })).resolves.toBe(
      false,
    );
    await expect(check({ mainModel: { model: 'deepseek', provider: 'deepseek' } })).resolves.toBe(
      false,
    );
  });

  it('needs a summarizer cheaper than the main model, never the main model itself', async () => {
    await expect(check({ compressionTransport: createTransport(null) })).resolves.toBe(false);
    await expect(check({ compressionTransport: createTransport(main) })).resolves.toBe(false);
    await expect(
      check({
        compressionTransport: createTransport(
          { model: 'claude-opus', provider: 'lobehub' },
          {
            ...RATES,
            'claude-opus': 5,
          },
        ),
      }),
    ).resolves.toBe(false);
  });

  it('prefers the run explicit compression model over the transport pick', async () => {
    const compressionTransport = createTransport(null);
    await expect(check({ compressionModel: flash, compressionTransport })).resolves.toBe(true);
    expect(compressionTransport.resolveModel).not.toHaveBeenCalled();
  });

  it('keeps the threshold when a price is unknown or pricing fails', async () => {
    await expect(
      check({ compressionTransport: createTransport(flash, { 'gemini-flash': 0.3 }) }),
    ).resolves.toBe(false);
    await expect(
      check({ compressionTransport: { resolveModel: vi.fn() } as unknown as CompressionTransport }),
    ).resolves.toBe(false);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = {
      resolveInputRate: vi.fn(),
      resolveModel: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as CompressionTransport;
    await expect(check({ compressionTransport: failing })).resolves.toBe(false);
    warn.mockRestore();
  });
});
