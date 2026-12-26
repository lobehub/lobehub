import { describe, expect, it } from 'vitest';

import InferenceNetProvider from '../modelProviders/inferencenet';
import inferencenetModels from './inferencenet';

describe('Inference.net bundled catalog', () => {
  it('includes checkModel in the bundled model list', () => {
    const modelIds = inferencenetModels.map((model) => model.id);

    expect(modelIds).toContain(InferenceNetProvider.checkModel);
    expect(new Set(modelIds).size).toBe(modelIds.length);
  });

  it('defines positive USD pricing and context windows for all bundled models', () => {
    for (const model of inferencenetModels) {
      expect(model.contextWindowTokens).toBeGreaterThan(0);
      expect(model.pricing?.currency).toBe('USD');
      expect(model.pricing?.units.length).toBeGreaterThanOrEqual(2);
    }
  });
});
