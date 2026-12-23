import { type LobeDefaultAiModelListItem, ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { resolveModelMediaCapabilities } from './resolveModelMediaCapabilities';

describe('resolveModelMediaCapabilities', () => {
  it('uses Modellix video support only for its own Kimi model', () => {
    const model = 'moonshot/kimi-k3.1-pro';
    const card: LobeDefaultAiModelListItem = {
      abilities: { video: true },
      enabled: true,
      id: model,
      providerId: ModelProvider.Modellix,
      type: 'chat',
    };
    const input = { builtinModels: [card], model };
    expect(
      resolveModelMediaCapabilities({ ...input, provider: ModelProvider.Modellix })?.video,
    ).toBe(true);
    expect(
      resolveModelMediaCapabilities({ ...input, provider: ModelProvider.VLLM }),
    ).toBeUndefined();
  });
});
