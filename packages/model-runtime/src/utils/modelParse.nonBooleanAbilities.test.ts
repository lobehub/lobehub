import type * as ModelBank from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { processMultiProviderModelList } from './modelParse';

// Keep the known-model lists empty so abilities come only from the upstream
// payload and keyword detection, while the schemas stay the real ones.
vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBank>();

  return {
    AiModelTypeSchema: actual.AiModelTypeSchema,
    LOBE_DEFAULT_MODEL_LIST: [],
    loadModels: vi.fn().mockResolvedValue([]),
    ModelProvider: actual.ModelProvider,
    UpdateAiModelSchema: actual.UpdateAiModelSchema,
  };
});

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

// OpenRouter's /models returns `reasoning` as a metadata object, not a boolean
const modelList = [
  {
    id: 'deepseek/deepseek-r1',
    reasoning: {
      default_effort: 'medium',
      default_enabled: true,
      mandatory: false,
      supported_efforts: ['low', 'medium', 'high'],
    },
  },
  { id: 'custom/plain-chat-model', reasoning: { mandatory: false }, vision: 'yes' },
];

describe('processMultiProviderModelList with non-boolean ability fields', () => {
  it('should ignore non-boolean ability values from upstream model metadata', async () => {
    const result = await processMultiProviderModelList(modelList);

    const r1 = result.find((m) => m.id === 'deepseek/deepseek-r1')!;
    expect(r1.reasoning).toBe(true);

    const plain = result.find((m) => m.id === 'custom/plain-chat-model')!;
    expect(plain.reasoning).toBe(false);
    expect(plain.vision).toBe(false);
  });

  it('should produce abilities accepted by UpdateAiModelSchema', async () => {
    const { UpdateAiModelSchema } = await import('model-bank');
    const result = await processMultiProviderModelList(modelList);

    for (const model of result) {
      const abilities = {
        functionCall: model.functionCall,
        imageOutput: model.imageOutput,
        reasoning: model.reasoning,
        search: model.search,
        video: model.video,
        vision: model.vision,
      };

      expect(UpdateAiModelSchema.safeParse({ abilities }).success).toBe(true);
    }
  });
});
