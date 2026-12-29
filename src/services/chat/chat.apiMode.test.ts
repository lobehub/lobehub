import { fetchSSE } from '@lobechat/fetch-sse';
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAiInfraStore } from '@/store/aiInfra';

import { chatService } from './index';

vi.mock(import('@lobechat/fetch-sse'), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchSSE: vi.fn(),
}));

const sentPayload = async (provider: string, model: string) => {
  await chatService.getChatCompletion({ messages: [], model, provider }, {});

  return JSON.parse(vi.mocked(fetchSSE).mock.calls[0][1]!.body as string);
};

const setProvider = (id: string, config: { enableResponseApi?: boolean }) =>
  useAiInfraStore.setState({
    aiProviderRuntimeConfig: { [id]: { config, keyVaults: {}, settings: {} } },
  } as any);

describe('getChatCompletion apiMode', () => {
  beforeEach(() => {
    vi.mocked(fetchSSE)
      .mockReset()
      .mockResolvedValue(new Response('ok') as any);
    useAiInfraStore.setState({ aiProviderRuntimeConfig: {}, enabledAiModels: [] } as any);
  });

  it('leaves the API of a Volcengine model to the runtime while the switch is untouched', async () => {
    setProvider(ModelProvider.Volcengine, {});

    const payload = await sentPayload(ModelProvider.Volcengine, 'doubao-seed-evolving');
    expect(payload).not.toHaveProperty('apiMode');
  });

  it.each([
    [true, 'responses'],
    [false, 'chatCompletion'],
  ])('follows the Volcengine switch when it is %s', async (enableResponseApi, apiMode) => {
    setProvider(ModelProvider.Volcengine, { enableResponseApi });

    const payload = await sentPayload(ModelProvider.Volcengine, 'doubao-seed-evolving');
    expect(payload.apiMode).toBe(apiMode);
  });

  it('keeps Chat Completions as the default of other providers', async () => {
    const payload = await sentPayload(ModelProvider.DeepSeek, 'deepseek-reasoner');
    expect(payload.apiMode).toBe('chatCompletion');
  });

  it('sends the logical Volcengine id next to its endpoint', async () => {
    useAiInfraStore.setState({
      enabledAiModels: [
        {
          config: { deploymentName: 'ep-20261218163639-s7pjq' },
          id: 'doubao-seed-evolving',
          providerId: ModelProvider.Volcengine,
        },
      ],
    } as any);

    const payload = await sentPayload(ModelProvider.Volcengine, 'doubao-seed-evolving');
    expect(payload).toMatchObject({
      deploymentName: 'ep-20261218163639-s7pjq',
      model: 'doubao-seed-evolving',
    });
  });
});
