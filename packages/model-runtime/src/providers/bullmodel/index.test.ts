// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { LobeBullModelAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const clientWith = (data: unknown) => ({ models: { list: vi.fn().mockResolvedValue({ data }) } });

describe('LobeBullModelAI', () => {
  it('points at the BullModel OpenAI-compatible API endpoint', () => {
    expect(params.baseURL).toBe('https://api.bullmodel.com/v1');
    expect(params.provider).toBe(ModelProvider.BullModel);
    expect(new LobeBullModelAI({ apiKey: 'test_api_key' }).baseURL).toBe(
      'https://api.bullmodel.com/v1',
    );
  });

  it('toggles debug logging via DEBUG_BULLMODEL_CHAT_COMPLETION', () => {
    delete process.env.DEBUG_BULLMODEL_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);
    process.env.DEBUG_BULLMODEL_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_BULLMODEL_CHAT_COMPLETION;
  });

  describe('models', () => {
    it('fetches models via client.models.list()', async () => {
      const client = clientWith([
        { id: 'claude-sonnet-4.6', object: 'model', owned_by: 'anthropic' },
        { id: 'deepseek-v4.1-flash', object: 'model', owned_by: 'deepseek' },
      ]);

      const models = await params.models!({ client: client as any });
      expect(client.models.list).toHaveBeenCalledTimes(1);
      expect(models.map((m) => m.id)).toEqual(['claude-sonnet-4.6', 'deepseek-v4.1-flash']);
    });

    it('returns an empty list when data is missing or empty', async () => {
      expect(await params.models!({ client: clientWith([]) as any })).toEqual([]);
      expect(
        await params.models!({ client: { models: { list: vi.fn().mockResolvedValue({}) } } as any }),
      ).toEqual([]);
    });
  });
});
