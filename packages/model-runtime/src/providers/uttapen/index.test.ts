// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeUttapenAI, params } from './index';

testProvider({
  Runtime: LobeUttapenAI,
  chatDebugEnv: 'DEBUG_UTTAPEN_CHAT_COMPLETION',
  chatModel: 'uttapen/piko',
  defaultBaseURL: 'https://api.uttapen.com/v1',
  provider: ModelProvider.Uttapen,
});

describe('LobeUttapenAI', () => {
  it('uses the Uttapen OpenAI-compatible baseURL and provider enum', () => {
    expect(params.provider).toBe(ModelProvider.Uttapen);
    expect(params.baseURL).toBe('https://api.uttapen.com/v1');
  });

  it('maps /v1/models chat entries and filters non-chat models', async () => {
    const client = {
      models: {
        list: vi.fn().mockResolvedValue({
          data: [
            {
              context_length: 400_000,
              created: 1_754_587_413,
              id: 'openai/gpt-5',
              input_modalities: ['text', 'image', 'file'],
              kind: 'text',
              name: 'OpenAI: GPT-5',
              object: 'model',
              output_modalities: ['text'],
              owned_by: 'openai',
              supported_parameters: ['reasoning', 'reasoning_effort', 'tools', 'tool_choice'],
              top_provider: { max_completion_tokens: 128_000 },
            },
            {
              context_length: 1_000_000,
              id: 'uttapen/piko',
              input_modalities: ['text', 'image'],
              name: 'Uttapen Piko 1.0',
              object: 'model',
              output_modalities: ['text'],
              owned_by: 'uttapen',
              supported_parameters: ['max_tokens', 'tools', 'tool_choice'],
              top_provider: null,
            },
            {
              context_length: 65_536,
              id: 'qwen/qwen-image-2.1-turbo',
              input_modalities: ['text'],
              kind: 'image',
              name: 'Qwen: Qwen Image 2.1 Turbo',
              object: 'model',
              output_modalities: ['image'],
              owned_by: 'qwen',
            },
          ],
        }),
      },
    };

    const models = await params.models({ client } as any);

    expect(models.map((m: any) => m.id)).toEqual(['openai/gpt-5', 'uttapen/piko']);
    expect(models[0]).toMatchObject({
      contextWindowTokens: 400_000,
      displayName: 'GPT-5',
      functionCall: true,
      maxOutput: 128_000,
      reasoning: true,
      vision: true,
    });
    expect(models[1]).toMatchObject({
      contextWindowTokens: 1_000_000,
      displayName: 'Uttapen Piko 1.0',
      functionCall: true,
      vision: true,
    });
  });

  it('returns an empty list when the gateway returns no data', async () => {
    const client = { models: { list: vi.fn().mockResolvedValue({}) } };

    expect(await params.models({ client } as any)).toEqual([]);
  });
});
