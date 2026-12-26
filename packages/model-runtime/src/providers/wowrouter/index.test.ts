// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

describe('LobeWowRouterAI - custom features', () => {
  it('exports params for the WowRouter OpenAI-compatible endpoint', () => {
    expect(params.provider).toBe(ModelProvider.WowRouter);
    expect(params.baseURL).toBe('https://api.wowrouter.org/v1');
    expect(typeof params.models).toBe('function');
  });

  it('maps /v1/models entries, converting per-token pricing to per-1M', async () => {
    const client = {
      models: {
        list: vi.fn().mockResolvedValue({
          data: [
            {
              context_length: 1_048_576,
              id: 'deepseek/deepseek-v4.1-flash-free',
              max_output: 943_718,
              name: 'DeepSeek V4.1 Flash (free)',
              object: 'model',
              owned_by: 'deepseek',
              pricing: { completion: '0', prompt: '0' },
            },
            {
              context_length: 1_000_000,
              id: 'anthropic/claude-sonnet-5.5',
              max_output: 128_000,
              name: 'Claude Sonnet 5.5',
              object: 'model',
              owned_by: 'anthropic',
              pricing: { completion: '0.00001', prompt: '0.000002' },
            },
          ],
        }),
      },
    };

    const models = await params.models({ client } as any);
    const byId = Object.fromEntries(models.map((m: any) => [m.id, m]));

    expect(byId['deepseek/deepseek-v4.1-flash-free']).toMatchObject({
      contextWindowTokens: 1_048_576,
      displayName: 'DeepSeek V4.1 Flash (free)',
      maxOutput: 943_718,
    });
    expect(byId['anthropic/claude-sonnet-5.5'].pricing).toMatchObject({
      units: expect.arrayContaining([
        expect.objectContaining({ name: 'textInput', rate: 2 }),
        expect.objectContaining({ name: 'textOutput', rate: 10 }),
      ]),
    });
  });

  it('debug flag follows DEBUG_WOWROUTER_CHAT_COMPLETION', () => {
    delete process.env.DEBUG_WOWROUTER_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);
    process.env.DEBUG_WOWROUTER_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_WOWROUTER_CHAT_COMPLETION;
  });
});
