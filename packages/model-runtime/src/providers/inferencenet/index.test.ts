// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeInferenceNetAI, params } from './index';

testProvider({
  Runtime: LobeInferenceNetAI,
  bizErrorType: 'ProviderBizError',
  chatDebugEnv: 'DEBUG_INFERENCENET_CHAT_COMPLETION',
  chatModel: 'deepseek-v4.1-flash-1017',
  defaultBaseURL: 'https://api.inference.net/v1',
  invalidErrorType: 'InvalidProviderAPIKey',
  provider: ModelProvider.InferenceNet,
  test: {
    skipAPICall: true,
    skipErrorHandle: true,
  },
});

describe('LobeInferenceNetAI custom features', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exports default baseURL and debug flags', () => {
    expect(params.provider).toBe(ModelProvider.InferenceNet);
    expect(params.baseURL).toBe('https://api.inference.net/v1');

    delete process.env.DEBUG_INFERENCENET_CHAT_COMPLETION;
    delete process.env.DEBUG_INFERENCENET_RESPONSES;
    expect(params.debug?.chatCompletion()).toBe(false);
    expect(params.debug?.responses?.()).toBe(false);

    process.env.DEBUG_INFERENCENET_CHAT_COMPLETION = '1';
    process.env.DEBUG_INFERENCENET_RESPONSES = '1';
    expect(params.debug?.chatCompletion()).toBe(true);
    expect(params.debug?.responses?.()).toBe(true);

    delete process.env.DEBUG_INFERENCENET_CHAT_COMPLETION;
    delete process.env.DEBUG_INFERENCENET_RESPONSES;
  });

  it('maps /v1/models capabilities, limits, and per-million pricing', async () => {
    const client = {
      models: {
        list: vi.fn().mockResolvedValue({
          data: [
            {
              context_length: 1_040_000,
              id: 'deepseek-v4.1-flash-1017',
              input_modalities: ['text', 'image'],
              max_output_tokens: 393_216,
              pricing: {
                completion: '0.000000635000',
                input_cache_read: '0.000000007000',
                prompt: '0.000000080000',
              },
              reasoning_efforts: ['none', 'low', 'high', 'max'],
              supports_tools: true,
            },
            {
              context_length: 1_040_000,
              id: 'deepseek-v4.1-flash-1017-cyber',
              input_modalities: ['text', 'image'],
              max_output_tokens: 393_216,
              pricing: {
                completion: '0.000001000000',
                input_cache_read: '0.000000007000',
                prompt: '0.000000300000',
              },
              reasoning_efforts: null,
              supports_tools: true,
            },
            {
              context_length: 128_000,
              id: 'inference-net/schematron-v2-turbo',
              input_modalities: ['text'],
              max_output_tokens: 8192,
              pricing: {
                completion: '0.000000150000',
                input_cache_read: '0.000000030000',
                prompt: '0.000000030000',
              },
              reasoning_efforts: [],
              supports_tools: false,
            },
          ],
        }),
      },
    };

    const models = await params.models!({ client: client as any });
    expect(models).toHaveLength(3);

    const flash = models.find((m) => m.id === 'deepseek-v4.1-flash-1017');
    expect(flash).toBeDefined();
    expect(flash?.contextWindowTokens).toBe(1_040_000);
    expect(flash?.functionCall).toBe(true);
    expect(flash?.reasoning).toBe(true);
    expect(flash?.vision).toBe(true);

    const cyber = models.find((m) => m.id === 'deepseek-v4.1-flash-1017-cyber');
    expect(cyber).toBeDefined();
    expect(cyber?.reasoning).toBe(false);

    const schematron = models.find((m) => m.id === 'inference-net/schematron-v2-turbo');
    expect(schematron).toBeDefined();
    expect(schematron?.contextWindowTokens).toBe(128_000);
    expect(schematron?.functionCall).toBe(false);
    expect(schematron?.reasoning).toBe(false);
    expect(schematron?.vision).toBe(false);
  });

  it('handles empty model list responses gracefully', async () => {
    const client = {
      models: {
        list: vi.fn().mockResolvedValue({ data: [] }),
      },
    };

    const models = await params.models!({ client: client as any });
    expect(models).toEqual([]);
  });
});
