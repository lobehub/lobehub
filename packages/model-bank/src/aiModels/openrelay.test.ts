import { describe, expect, it } from 'vitest';

import { DEFAULT_MODEL_PROVIDER_LIST } from '../modelProviders';
import { LOBE_DEFAULT_MODEL_LIST } from './index';
import openrelayModels from './openrelay';

const card = (id: string) => openrelayModels.find((model) => model.id === id) as any;

describe('OpenRelay models', () => {
  it('registers the provider with a connection-check model from its own list', () => {
    const provider = DEFAULT_MODEL_PROVIDER_LIST.find((item) => item.id === 'openrelay');

    expect(provider?.settings.showModelFetcher).toBe(false);
    expect(openrelayModels.map((model) => model.id)).toContain(provider?.checkModel);
    expect(
      LOBE_DEFAULT_MODEL_LIST.filter((model) => model.providerId === 'openrelay').map(
        (model) => model.id,
      ),
    ).toEqual([
      'openrelay/kimi-k3.1-pro',
      'openrelay/deepseek-v4.1-flash',
      'openrelay/glm-5.3-flash',
      'openrelay/gemma-4-31b',
      'openrelay/bge-m3',
    ]);
  });

  it('marks image input only on the models that accept images', () => {
    const vision = openrelayModels
      .filter((model) => model.type === 'chat' && (model as any).abilities?.vision)
      .map((model) => model.id);

    expect(vision).toEqual([
      'openrelay/kimi-k3.1-pro',
      'openrelay/deepseek-v4.1-flash',
      'openrelay/glm-5.3-flash',
    ]);
  });

  it('hides the penalty parameters Kimi K3.1 Pro rejects', () => {
    expect(card('openrelay/kimi-k3.1-pro').settings.disabledParams).toEqual([
      'frequency_penalty',
      'presence_penalty',
    ]);
  });

  it('declares reasoning effort levels as the API accepts them', () => {
    expect(card('openrelay/kimi-k3.1-pro').settings.reasoningEffort.levels).toEqual([
      'none',
      'low',
      'high',
      'max',
    ]);
    expect(card('openrelay/deepseek-v4.1-flash').settings.reasoningEffort.levels).toEqual([
      'none',
      'low',
      'high',
      'max',
    ]);
    expect(card('openrelay/gemma-4-31b').settings.reasoningEffort).toEqual({
      default: 'none',
      levels: ['none', 'high'],
    });
    expect(card('openrelay/glm-5.3-flash').settings).toBeUndefined();
  });

  it('lists per-token prices in USD', () => {
    expect(card('openrelay/glm-5.3-flash').pricing).toEqual({
      currency: 'USD',
      units: [
        { name: 'textInput_cacheRead', rate: 0.009, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 0.18, strategy: 'fixed', unit: 'millionTokens' },
      ],
    });
    expect(card('openrelay/bge-m3')).toEqual(
      expect.objectContaining({ maxDimension: 1024, type: 'embedding' }),
    );
  });
});
