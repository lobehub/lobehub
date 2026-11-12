import { describe, expect, it } from 'vitest';

import { getCompressionThresholdFor } from '../compressionBudget';

const fresh = [{ content: 'Hello', id: 'user-message', role: 'user' }];
const compressed = [
  { content: 'Earlier decisions', id: 'compressed-group', role: 'compressedGroup' },
  { content: 'A follow-up', id: 'user-message', role: 'user' },
];

/** The threshold the agent measures the next request against. */
const thresholdFor = (
  compressionConfig: Parameters<typeof getCompressionThresholdFor>[0],
  messages: unknown[],
) => getCompressionThresholdFor({ enabled: true, ...compressionConfig }, messages);

describe('compression threshold source', () => {
  it('keeps a 200k-window model at a 100k threshold', () => {
    expect(thresholdFor({ maxWindowToken: 200_000 }, fresh)).toBe(100_000);
  });

  it('uses the model-bank ratio for the first compression', () => {
    expect(thresholdFor({ maxWindowToken: 200_000, modelThresholdRatio: 0.8 }, fresh)).toBe(
      160_000,
    );
  });

  it('follows a custom 400k window instead of the default', () => {
    expect(thresholdFor({ maxWindowToken: 400_000 }, fresh)).toBe(200_000);
  });

  it('falls back to the default window × 0.5 when the window is unknown', () => {
    // Canary's DEFAULT_MAX_CONTEXT is 1M tokens.
    expect(thresholdFor({}, fresh)).toBe(500_000);
  });

  it('never recompresses below the model ratio', () => {
    expect(thresholdFor({ maxWindowToken: 200_000, modelThresholdRatio: 0.8 }, compressed)).toBe(
      160_000,
    );
  });

  it('keeps the recompression watermark above a lower model ratio', () => {
    expect(thresholdFor({ maxWindowToken: 200_000, modelThresholdRatio: 0.4 }, compressed)).toBe(
      130_000,
    );
  });

  it.each([0, -0.5, Number.NaN, 1.5])(
    'treats an out-of-range model ratio %s as unset, before and after a summary',
    (modelThresholdRatio) => {
      expect(thresholdFor({ maxWindowToken: 200_000, modelThresholdRatio }, fresh)).toBe(100_000);
      expect(thresholdFor({ maxWindowToken: 200_000, modelThresholdRatio }, compressed)).toBe(
        130_000,
      );
    },
  );
});
