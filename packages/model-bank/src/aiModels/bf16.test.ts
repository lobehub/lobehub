import { describe, expect, it } from 'vitest';

import bf16Models from './bf16';

describe('bf16.ai bundled catalog', () => {
  it('uses unique model ids', () => {
    const ids = bf16Models.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('does not mark gateway cards as official vendor list prices', () => {
    expect(bf16Models.filter((model) => 'isOfficial' in model)).toEqual([]);
  });

  it('omits fixed pricing on dynamic smart-router aliases and prices concrete models in USD per 1M tokens', () => {
    for (const model of bf16Models) {
      if (model.id === 'bf16/auto' || model.id.startsWith('bf16/auto:')) {
        expect(model.pricing).toBeUndefined();
      } else {
        expect(model.pricing?.currency).toBe('USD');
        expect(model.pricing?.units).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'textInput',
              strategy: 'fixed',
              unit: 'millionTokens',
            }),
            expect.objectContaining({
              name: 'textInput_cacheRead',
              strategy: 'fixed',
              unit: 'millionTokens',
            }),
            expect.objectContaining({
              name: 'textOutput',
              strategy: 'fixed',
              unit: 'millionTokens',
            }),
          ]),
        );
      }
    }
  });

  it('marks zai-org/glm-5.3-uncensored as text-only while multimodal entries declare vision', () => {
    const flagship = bf16Models.find((model) => model.id === 'zai-org/glm-5.3-uncensored');
    const flash = bf16Models.find((model) => model.id === 'zai-org/glm-5.3-flash-uncensored');

    expect(flagship?.abilities?.vision).toBeUndefined();
    expect(flash?.abilities?.vision).toBe(true);
  });
});
