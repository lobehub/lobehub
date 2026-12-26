// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeSidehopAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const provider = ModelProvider.Sidehop;
const defaultBaseURL = 'https://api.sidehop.com/v1';

testProvider({
  Runtime: LobeSidehopAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_SIDEHOP_CHAT_COMPLETION',
  chatModel: 'glm-5.3',
  test: {
    skipAPICall: true,
  },
});

describe('LobeSidehopAI - custom features', () => {
  let instance: InstanceType<typeof LobeSidehopAI>;

  beforeEach(() => {
    instance = new LobeSidehopAI({ apiKey: 'test_api_key' });
  });

  it('should use the sidehop provider id', () => {
    expect(params.provider).toBe('sidehop');
  });

  it('should list chat models and skip the decisions-only model', async () => {
    vi.spyOn(instance['client'].models, 'list').mockResolvedValue({
      data: [
        { endpoint: '/v1/chat/completions', id: 'glm-5.3', object: 'model', owned_by: 'Z.ai' },
        {
          endpoint: '/v1/chat/completions',
          id: 'deepseek-v4.1-flash-uncensored',
          object: 'model',
          owned_by: 'DeepSeek',
        },
        { endpoint: '/v1/decisions', id: 'jev-1.14', object: 'model', owned_by: 'TypeSafe' },
      ],
    } as any);

    const models = await instance.models();
    const ids = models.map((m) => m.id);

    expect(ids).toEqual(['glm-5.3', 'deepseek-v4.1-flash-uncensored']);
    expect(models.find((m) => m.id === 'glm-5.3')).toMatchObject({
      contextWindowTokens: 1_048_576,
      displayName: 'GLM-5.3',
      functionCall: true,
    });
  });
});
