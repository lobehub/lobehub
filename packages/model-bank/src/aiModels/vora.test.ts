import { describe, expect, it } from 'vitest';

import VoraProvider from '../modelProviders/vora';
import voraModels from './vora';

describe('Vora Compute bundled catalog', () => {
  it('bundles the provider checkModel with verified capabilities and limits', () => {
    const checkModel = voraModels.find((model) => model.id === VoraProvider.checkModel);

    expect(checkModel).toBeDefined();
    expect(checkModel).toMatchObject({
      abilities: {
        functionCall: true,
        reasoning: true,
        structuredOutput: true,
        vision: true,
      },
      contextWindowTokens: 1_000_000,
      enabled: true,
      id: 'qwen4-35b-a3b',
      maxOutput: 32_768,
      settings: {
        reasoningEffort: {
          default: 'medium',
          levels: ['none', 'low', 'medium', 'high'],
        },
      },
      type: 'chat',
    });
  });

  it('does not mark subscription models as vendor-priced isOfficial entries', () => {
    expect(voraModels.filter((model) => 'isOfficial' in model)).toEqual([]);
  });
});
