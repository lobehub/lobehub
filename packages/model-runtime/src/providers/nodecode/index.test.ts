// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { params } from './index';

describe('LobeNodecodeAI', () => {
  it('uses Nodecode OpenAI-compatible baseURL and provider enum', () => {
    expect(params.provider).toBe(ModelProvider.Nodecode);
    expect(params.baseURL).toBe('https://api.nodecode.ai/v1');
    expect(typeof params.models).toBe('function');
  });

  it('maps /v1/models chat entries and filters image models', async () => {
    const client = {
      models: {
        list: vi.fn().mockResolvedValue({
          data: [
            {
              context_length: 1_048_576,
              id: 'nodecode-cyber-v1',
              kind: 'chat',
              max_output_tokens: 131_072,
              name: 'Cyber v1 (security model)',
              object: 'model',
              owned_by: 'nodecode',
              pricing: {
                cached_input_per_million: 0.009,
                input_per_million: 0.33,
                output_per_million: 1.32,
              },
            },
            {
              context_length: null,
              id: 'nodecode-image-v1',
              kind: 'image',
              max_output_tokens: null,
              name: 'Image v1',
              object: 'model',
              owned_by: 'nodecode',
            },
          ],
        }),
      },
    };

    const models = await params.models({ client } as any);
    expect(models.map((m: any) => m.id)).toEqual(['nodecode-cyber-v1']);
    expect(models[0]).toMatchObject({
      contextWindowTokens: 1_048_576,
      displayName: 'Cyber v1 (security model)',
      maxOutput: 131_072,
    });
  });

  it('debug flag follows DEBUG_NODECODE_CHAT_COMPLETION', () => {
    delete process.env.DEBUG_NODECODE_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);
    process.env.DEBUG_NODECODE_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_NODECODE_CHAT_COMPLETION;
  });
});
