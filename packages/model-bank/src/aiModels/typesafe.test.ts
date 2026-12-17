import { describe, expect, it } from 'vitest';

import { typeSafeModels } from './typesafe';

describe('typeSafeModels', () => {
  it('publishes Jev 1.16 and Jev 1.14 as enabled official decision models', () => {
    const standardPricing = {
      currency: 'USD',
      units: [
        {
          name: 'textInput',
          rate: 0.042,
          strategy: 'fixed',
          unit: 'millionTokens',
        },
      ],
    };

    expect(typeSafeModels).toEqual([
      expect.objectContaining({
        contextWindowTokens: 65_536,
        displayName: 'Jev 1.16',
        enabled: true,
        family: 'jev',
        generation: 'jev-1.16',
        id: 'jev-1.16.0',
        isOfficial: true,
        pricing: standardPricing,
        releasedAt: '2026-12-16',
        type: 'decision',
      }),
      expect.objectContaining({
        contextWindowTokens: 65_536,
        displayName: 'Jev 1.14',
        enabled: true,
        family: 'jev',
        generation: 'jev-1.14',
        id: 'jev-1.14.0',
        isOfficial: true,
        pricing: standardPricing,
        releasedAt: '2026-10-14',
        type: 'decision',
      }),
    ]);
  });
});
