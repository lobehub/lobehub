import { describe, expect, it, vi } from 'vitest';

import { cacheEconomicsForProvider } from '../StaleToolResultTrim';

// Older distributions may not supply a model-specific cache policy.
vi.mock('@lobechat/business-const', () => ({}));

describe('cacheEconomicsForProvider without model policies', () => {
  it('uses the provider policy when the model policy export is absent', () => {
    expect(cacheEconomicsForProvider('openai', 'example')).toEqual({
      readPrice: 0.5,
      ttlMs: 300_000,
      writePrice: 1,
    });
  });
});
