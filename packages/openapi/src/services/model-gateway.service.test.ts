import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseService } from '../common/base.service';
import { ModelGatewayService } from './model-gateway.service';

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderRelay: vi.fn(),
  runtimeState: vi.fn(),
}));

vi.mock('@/server/globalConfig', () => ({
  getServerGlobalConfig: async () => ({ aiProvider: {} }),
}));
vi.mock('@/database/repositories/aiInfra', () => ({
  AiInfraRepos: class {
    getAiProviderRuntimeState = mocks.runtimeState;
  },
}));
vi.mock('@/server/services/aiProviderAccess', () => ({
  getUserScopedAiProviderRuntimeState: (_userId: string, load: () => unknown) => load(),
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay: mocks.resolveProviderRelay,
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: mocks.initModelRuntimeFromDB,
}));

const model = (providerId: string, id: string, type = 'chat') => ({
  abilities: {},
  displayName: id.toUpperCase(),
  id,
  providerId,
  type,
});

const service = () => new ModelGatewayService({} as never, 'user-1', 'ws-1');

describe('ModelGatewayService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mocks.runtimeState.mockResolvedValue({
      enabledAiModels: [
        model('openai', 'gpt-5'),
        model('openrouter', 'openai/gpt-5'),
        model('openai', 'dall-e-3', 'image'),
        model('disabled-provider', 'ghost'),
        model('ollama', 'llama3'),
        model('anthropic', 'claude-sonnet-4'),
      ],
      enabledAiProviders: [
        { id: 'openai' },
        { id: 'openrouter' },
        { id: 'ollama' },
        { id: 'anthropic' },
      ],
    });
    mocks.resolveProviderRelay.mockImplementation(async ({ provider }: { provider: string }) =>
      provider === 'ollama' ? { runtimeProvider: 'ollama' } : undefined,
    );
    mocks.chat.mockResolvedValue(new Response('event: text\ndata: "hi"\n\n'));
    mocks.initModelRuntimeFromDB.mockResolvedValue({ chat: mocks.chat });
    vi.spyOn(BaseService.prototype as any, 'resolveOperationPermission').mockResolvedValue({
      isPermitted: true,
    });
  });

  it('lists enabled chat models a server-side call can reach, as provider/model ids', async () => {
    const models = await service().listChatModels();

    expect(models.map((item) => item.id)).toEqual([
      'openai/gpt-5',
      'openrouter/openai/gpt-5',
      'anthropic/claude-sonnet-4',
    ]);
    expect(models[0]).toMatchObject({ displayName: 'GPT-5', model: 'gpt-5', provider: 'openai' });
  });

  it('resolves a full id exactly and a bare model id to its first provider', async () => {
    await expect(service().resolveModel('openrouter/openai/gpt-5')).resolves.toMatchObject({
      model: 'openai/gpt-5',
      provider: 'openrouter',
    });
    await expect(service().resolveModel('gpt-5')).resolves.toMatchObject({ provider: 'openai' });
    // "openai/gpt-5" is OpenAI's gpt-5 before it is OpenRouter's bare model id.
    await expect(service().resolveModel('openai/gpt-5')).resolves.toMatchObject({
      provider: 'openai',
    });
  });

  it.each(['ollama/llama3', 'ghost', 'openai/dall-e-3'])(
    'answers 404 for %s, which the caller cannot call here',
    async (id) => {
      await expect(service().resolveModel(id)).rejects.toMatchObject({ status: 404 });
    },
  );

  it('refuses a model the caller may not invoke', async () => {
    vi.spyOn(BaseService.prototype as any, 'resolveOperationPermission').mockResolvedValue({
      isPermitted: false,
      message: 'no access',
    });

    await expect(service().resolveModel('gpt-5')).rejects.toMatchObject({
      message: 'no access',
      status: 403,
    });
  });

  it('calls the model with the caller’s provider settings and tags the call as API spend', async () => {
    const target = await service().resolveModel('anthropic/claude-sonnet-4');
    await service().invoke(target, {
      messages: [{ content: 'hi', role: 'user' }],
      tools: [
        {
          function: {
            name: 'lookup',
            parameters: { properties: { q: { format: 'uri', type: 'string' } }, type: 'object' },
          },
          type: 'function',
        },
      ],
    });

    expect(mocks.initModelRuntimeFromDB).toHaveBeenCalledWith({}, 'user-1', 'anthropic', 'ws-1');
    const [payload, options] = mocks.chat.mock.calls[0];
    expect(payload).toMatchObject({ model: 'claude-sonnet-4', stream: true });
    expect(options).toMatchObject({ metadata: { trigger: 'api' }, user: 'user-1' });
  });
});
