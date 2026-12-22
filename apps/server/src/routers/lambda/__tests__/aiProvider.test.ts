// @vitest-environment node
import type * as BusinessConst from '@lobechat/business-const';
import { OFFICIAL_PROVIDER_DISABLE_ERROR } from '@lobechat/business-const';
import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiModelModel } from '@/database/models/aiModel';
import { AiProviderModel } from '@/database/models/aiProvider';
import { OAuthHandoffModel } from '@/database/models/oauthHandoff';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { getLLMConfig } from '@/envs/llm';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import type * as LobeBaseOAuth from '@/server/services/lobebaseOAuth';
import {
  exchangeLobeBaseOAuthCode,
  LobeBaseOAuthExchangeError,
} from '@/server/services/lobebaseOAuth';
import { type AiProviderDetailItem, type AiProviderRuntimeState } from '@/types/aiProvider';

import { aiProviderRouter } from '../aiProvider';

const mockGetHiddenBuiltinModelsForUser = vi.hoisted(() => vi.fn());

vi.mock('@/business/server/aiProvider', () => ({
  getHiddenBuiltinModelsForUser: mockGetHiddenBuiltinModelsForUser,
  getModelRedirects: vi.fn(async () => ({})),
}));
vi.mock('@/server/globalConfig');
vi.mock('@/server/modules/KeyVaultsEncrypt');
vi.mock('@/database/repositories/aiInfra');
vi.mock('@/database/models/aiModel');
vi.mock('@/database/models/aiProvider');
vi.mock('@/database/models/oauthHandoff');
vi.mock('@/database/models/user');
vi.mock('@/envs/llm', () => ({
  getLLMConfig: vi.fn(() => ({})),
}));
vi.mock('@/server/services/lobebaseOAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof LobeBaseOAuth>();
  return {
    ...actual,
    exchangeLobeBaseOAuthCode: vi.fn(),
  };
});
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: vi.fn((fn: () => unknown) => {
    void fn();
  }),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

const resolveProviderRelay = vi.hoisted(() => vi.fn());
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay,
}));
// A deployment that can relay (Agent Gateway + Redis); one that cannot keeps
// calling the provider from the server.
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => ({}) }));
vi.mock('@/server/modules/AgentRuntime/factory', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStreamEventManager: () => ({ openLlmRelayChannel: vi.fn(), sendLlmExecute: vi.fn() }),
}));
vi.mock('@lobechat/business-const', async () => {
  const actual = await vi.importActual<typeof BusinessConst>('@lobechat/business-const');

  return {
    ...actual,
    BRANDING_PROVIDER: 'lobehub',
    ENABLE_BUSINESS_FEATURES: true,
    isOfficialProvider: (id: string) => id === 'lobehub',
  };
});

describe('aiProviderRouter', () => {
  const mockUserId = 'test-user-id';
  const mockProviderId = 'test-provider-id';
  const mockEncrypt = vi.fn();
  const mockDecrypt = vi.fn();

  const mockGateKeeper = {
    encrypt: mockEncrypt,
    decrypt: mockDecrypt,
  };

  const mockProviderDetail: AiProviderDetailItem = {
    id: mockProviderId,
    name: 'Test Provider',
    enabled: true,
    description: 'Test Description',
    source: 'custom',
    settings: {},
  };

  const mockRuntimeState: AiProviderRuntimeState = {
    enabledAiModels: [],
    enabledAiProviders: [],
    enabledChatAiProviders: [],
    enabledImageAiProviders: [],
    enabledVideoAiProviders: [],
    runtimeConfig: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetHiddenBuiltinModelsForUser.mockResolvedValue([]);
    // Keep the automock default (no configs) so a per-test override doesn't leak
    vi.mocked(AiModelModel).prototype.getAllModelReasoningConfigs = vi.fn();

    vi.mocked(getServerGlobalConfig).mockReturnValue({
      aiProvider: {},
    } as any);

    vi.mocked(KeyVaultsGateKeeper.initWithEnvKey).mockResolvedValue(mockGateKeeper as any);
  });

  const createMockContext = () => ({
    userId: mockUserId,
  });

  describe('checkProviderConnectivity', () => {
    it('should pass api trigger metadata to the runtime connectivity check', async () => {
      const mockChat = vi.fn().mockResolvedValue(new Response('{}'));
      const mockGetDetail = vi
        .fn()
        .mockResolvedValue({ ...mockProviderDetail, checkModel: 'gpt-4' });

      vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = mockGetDetail;
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue({ chat: mockChat } as any);

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.checkProviderConnectivity({ id: mockProviderId });

      expect(result).toEqual({ model: 'gpt-4', ok: true });
      expect(mockChat).toHaveBeenCalledWith(
        {
          messages: [{ content: 'Hi', role: 'user' }],
          model: 'gpt-4',
          stream: false,
          temperature: 0,
        },
        {
          metadata: { trigger: RequestTrigger.Api },
        },
      );
    });

    // A relayed check streams even with `stream: false`: the device's provider
    // failure is an `error` event in a 200 body, not an error status.
    it('reports a provider error carried in the response stream as a failed check', async () => {
      const body = 'event: error\ndata: {"errorType":"OllamaServiceUnavailable"}\n\n';
      vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi
        .fn()
        .mockResolvedValue({ ...mockProviderDetail, checkModel: 'gpt-4' });
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
        chat: vi.fn().mockResolvedValue(new Response(body)),
      } as any);

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.checkProviderConnectivity({ id: mockProviderId });

      expect(result).toEqual({
        error: '{"errorType":"OllamaServiceUnavailable"}',
        model: 'gpt-4',
        ok: false,
      });
    });

    it('reports a device-only provider checked with no browser tab attached (CLI)', async () => {
      resolveProviderRelay.mockResolvedValueOnce({ runtimeProvider: 'ollama' });
      vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi
        .fn()
        .mockResolvedValue({ ...mockProviderDetail, checkModel: 'qwen3:1.7b' });

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.checkProviderConnectivity({ id: 'ollama' });

      // The type alone does not tell a CLI user what to do; the reason does.
      expect(result).toEqual({
        error:
          "ClientLlmExecutorUnavailable: ollama runs on the user's device, and no open LobeHub tab is attached to this request to run it.",
        model: 'qwen3:1.7b',
        ok: false,
      });
      expect(initModelRuntimeFromDB).not.toHaveBeenCalled();
    });

    describe('credentials check mode', () => {
      it('verifies a credentials-mode provider without a check model or chat', async () => {
        const mockChat = vi.fn();
        const mockCheckCredentials = vi.fn().mockResolvedValue({ balance: 100.5 });
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi.fn().mockResolvedValue({
          ...mockProviderDetail,
          id: 'fal',
          settings: { checkMode: 'credentials' },
          source: 'builtin',
        });
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
          chat: mockChat,
          checkCredentials: mockCheckCredentials,
        } as any);

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: 'fal' });

        expect(result).toEqual({ balance: 100.5, ok: true });
        expect(mockCheckCredentials).toHaveBeenCalledTimes(1);
        expect(mockChat).not.toHaveBeenCalled();
      });

      it('reports a rejected key with its error type and gateway message', async () => {
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi.fn().mockResolvedValue({
          ...mockProviderDetail,
          id: 'fal',
          settings: { checkMode: 'credentials' },
          source: 'builtin',
        });
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
          checkCredentials: vi.fn().mockRejectedValue({
            error: { code: 401, message: 'Unauthorized', provider: 'fal' },
            errorType: 'InvalidProviderAPIKey',
          }),
        } as any);

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: 'fal' });

        expect(result).toEqual({
          error: 'InvalidProviderAPIKey: Unauthorized',
          errorType: 'InvalidProviderAPIKey',
          ok: false,
        });
      });

      it('reports a missing key raised while building the runtime', async () => {
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi.fn().mockResolvedValue({
          ...mockProviderDetail,
          id: 'fal',
          settings: { checkMode: 'credentials' },
          source: 'builtin',
        });
        vi.mocked(initModelRuntimeFromDB).mockRejectedValue({
          errorType: 'InvalidProviderAPIKey',
        });

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: 'fal' });

        expect(result).toEqual({
          error: 'InvalidProviderAPIKey',
          errorType: 'InvalidProviderAPIKey',
          ok: false,
        });
      });

      it('honours checkMode stored on a provider detail', async () => {
        const mockCheckCredentials = vi.fn().mockResolvedValue({});
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi
          .fn()
          .mockResolvedValue({ ...mockProviderDetail, settings: { checkMode: 'credentials' } });
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
          checkCredentials: mockCheckCredentials,
        } as any);

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: mockProviderId });

        expect(result).toEqual({ ok: true });
      });

      it('fails clearly when the runtime has no credential check', async () => {
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi.fn().mockResolvedValue({
          ...mockProviderDetail,
          id: 'fal',
          settings: { checkMode: 'credentials' },
          source: 'builtin',
        });
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
          checkCredentials: vi.fn().mockResolvedValue(undefined),
        } as any);

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: 'fal' });

        expect(result).toEqual({
          error: 'This provider does not support a credential check.',
          ok: false,
        });
      });

      it('still chats when a model is passed explicitly', async () => {
        const mockChat = vi.fn().mockResolvedValue(new Response('{}'));
        const mockCheckCredentials = vi.fn();
        vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = vi.fn().mockResolvedValue({
          ...mockProviderDetail,
          id: 'fal',
          settings: { checkMode: 'credentials' },
          source: 'builtin',
        });
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
          chat: mockChat,
          checkCredentials: mockCheckCredentials,
        } as any);

        const caller = aiProviderRouter.createCaller(createMockContext());
        const result = await caller.checkProviderConnectivity({ id: 'fal', model: 'x' });

        expect(result).toEqual({ model: 'x', ok: true });
        expect(mockCheckCredentials).not.toHaveBeenCalled();
      });
    });
  });

  describe('createAiProvider', () => {
    it('should create a new AI provider', async () => {
      const mockCreate = vi.fn().mockResolvedValue({ id: mockProviderId });
      vi.mocked(AiProviderModel).prototype.create = mockCreate;

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.createAiProvider({
        id: mockProviderId,
        name: 'Test Provider',
        source: 'custom',
      });

      expect(result).toBe(mockProviderId);
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          id: mockProviderId,
          name: 'Test Provider',
        }),
        mockGateKeeper.encrypt,
      );
    });
  });

  describe('getAiProviderById', () => {
    it('should get AI provider by id', async () => {
      const mockGetDetail = vi.fn().mockResolvedValue(mockProviderDetail);
      vi.mocked(AiInfraRepos).prototype.getAiProviderDetail = mockGetDetail;

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderById({ id: mockProviderId });

      expect(result).toEqual(mockProviderDetail);
      expect(mockGetDetail).toHaveBeenCalledWith(
        mockProviderId,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );
    });
  });

  describe('getAiProviderList', () => {
    it('should get AI provider list', async () => {
      const mockList = [mockProviderDetail];
      const mockGetList = vi.fn().mockResolvedValue(mockList);
      vi.mocked(AiInfraRepos).prototype.getAiProviderList = mockGetList;

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderList();

      expect(result).toEqual(mockList);
      expect(mockGetList).toHaveBeenCalled();
    });
  });

  describe('getAiProviderRuntimeState', () => {
    it('should get AI provider runtime state', async () => {
      const mockGetState = vi.fn().mockResolvedValue(mockRuntimeState);
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = mockGetState;

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderRuntimeState({});

      expect(result).toEqual({
        ...mockRuntimeState,
        hiddenBuiltinModels: [],
        modelRedirects: {},
        providerBindingAgentTypes: {},
      });
      expect(mockGetState).toHaveBeenCalledWith(KeyVaultsGateKeeper.getUserKeyVaults);
    });

    it('returns the personal reasoning configs alongside the runtime state', async () => {
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = vi
        .fn()
        .mockResolvedValue(mockRuntimeState);
      const modelReasoningConfigs = { 'openai/gpt-5.6-sol': { reasoningEffort: 'high' } };
      vi.mocked(AiModelModel).prototype.getAllModelReasoningConfigs = vi
        .fn()
        .mockResolvedValue(modelReasoningConfigs);

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderRuntimeState({});

      expect(result.modelReasoningConfigs).toEqual(modelReasoningConfigs);
    });

    it('should append user-scoped hidden builtin models without changing runtime state loading', async () => {
      const mockGetState = vi.fn().mockResolvedValue(mockRuntimeState);
      const hiddenBuiltinModels = [{ id: 'hidden-model', providerId: 'lobehub' }];
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = mockGetState;
      mockGetHiddenBuiltinModelsForUser.mockResolvedValue(hiddenBuiltinModels);

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderRuntimeState({});

      expect(result).toEqual({
        ...mockRuntimeState,
        hiddenBuiltinModels,
        modelRedirects: {},
        providerBindingAgentTypes: {},
      });
      expect(mockGetHiddenBuiltinModelsForUser).toHaveBeenCalledWith(mockUserId);
      expect(mockGetState).toHaveBeenCalledWith(KeyVaultsGateKeeper.getUserKeyVaults);
    });

    it('derives a secret-free provider binding capability map on the server', async () => {
      const anthropicProvider = { id: 'anthropic-custom', source: 'custom' as const };
      const openaiProvider = { id: 'openai', source: 'builtin' as const };
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = vi.fn().mockResolvedValue({
        ...mockRuntimeState,
        enabledAiProviders: [anthropicProvider, openaiProvider],
        runtimeConfig: {
          'anthropic-custom': {
            config: {},
            keyVaults: {
              apiKey: 'anthropic-secret',
              baseURL: 'https://anthropic.example.com',
            },
            settings: { sdkType: 'anthropic' },
          },
          'openai': {
            config: {},
            keyVaults: { apiKey: 'openai-secret' },
            settings: { sdkType: 'openai' },
          },
        },
      });

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderRuntimeState({});

      expect(result.providerBindingAgentTypes).toEqual({
        'anthropic-custom': ['claude-code', 'grok-build', 'kimi-code', 'pi'],
        'openai': ['codex', 'grok-build', 'kimi-code', 'pi', 'trae'],
      });
      expect(JSON.stringify(result.providerBindingAgentTypes)).not.toContain('secret');
      expect(JSON.stringify(result.providerBindingAgentTypes)).not.toContain('example.com');
    });

    it('should remove hidden models and providers from the runtime state', async () => {
      const lobehubProvider = { id: 'lobehub', source: 'builtin' as const };
      const openaiProvider = { id: 'openai', source: 'builtin' as const };
      const hiddenImageModel = {
        abilities: {},
        enabled: true,
        id: 'hidden-image',
        providerId: 'lobehub',
        type: 'image' as const,
      };
      const visibleChatModel = {
        abilities: {},
        enabled: true,
        id: 'visible-chat',
        providerId: 'lobehub',
        type: 'chat' as const,
      };
      const visibleImageModel = {
        abilities: {},
        enabled: true,
        id: 'visible-image',
        providerId: 'openai',
        type: 'image' as const,
      };
      const runtimeState: AiProviderRuntimeState = {
        enabledAiModels: [hiddenImageModel, visibleChatModel, visibleImageModel],
        enabledAiProviders: [lobehubProvider, openaiProvider],
        enabledChatAiProviders: [lobehubProvider],
        enabledImageAiProviders: [lobehubProvider, openaiProvider],
        enabledVideoAiProviders: [],
        runtimeConfig: {},
      };
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = vi
        .fn()
        .mockResolvedValue(runtimeState);
      mockGetHiddenBuiltinModelsForUser.mockResolvedValue([
        { id: 'hidden-image', providerId: 'lobehub' },
      ]);

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getAiProviderRuntimeState({});

      expect(result.enabledAiModels).toEqual([visibleChatModel, visibleImageModel]);
      expect(result.enabledChatAiProviders).toEqual([lobehubProvider]);
      expect(result.enabledImageAiProviders).toEqual([openaiProvider]);
    });
  });

  describe('getProviderBindingRuntime', () => {
    it('returns credentials for only the selected enabled provider', async () => {
      const selectedRuntime = {
        config: {},
        keyVaults: { apiKey: 'selected-secret' },
        settings: { sdkType: 'anthropic' as const },
      };
      const otherRuntime = {
        config: {},
        keyVaults: { apiKey: 'other-secret' },
        settings: { sdkType: 'openai' as const },
      };
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = vi.fn().mockResolvedValue({
        ...mockRuntimeState,
        enabledAiProviders: [{ id: mockProviderId, source: 'custom' }],
        runtimeConfig: {
          [mockProviderId]: selectedRuntime,
          other: otherRuntime,
        },
      });

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getProviderBindingRuntime({ id: mockProviderId });

      expect(result).toEqual({ enabled: true, enabledModels: [], runtimeConfig: selectedRuntime });
      expect(JSON.stringify(result)).not.toContain('other-secret');
    });

    it('returns only the selected provider enabled models so Desktop main can validate the bound model', async () => {
      vi.mocked(AiInfraRepos).prototype.getAiProviderRuntimeState = vi.fn().mockResolvedValue({
        ...mockRuntimeState,
        enabledAiModels: [
          {
            abilities: { reasoning: true, vision: true },
            contextWindowTokens: 200_000,
            displayName: 'Claude Test',
            id: 'claude-test',
            maxOutput: 32_000,
            providerId: mockProviderId,
            type: 'chat',
          },
          { abilities: {}, id: 'embed-test', providerId: mockProviderId, type: 'embedding' },
          { abilities: {}, id: 'gpt-test', providerId: 'other', type: 'chat' },
        ],
        enabledAiProviders: [{ id: mockProviderId, source: 'custom' }],
        runtimeConfig: {
          [mockProviderId]: {
            config: {},
            keyVaults: { apiKey: 'selected-secret' },
            settings: { sdkType: 'anthropic' as const },
          },
        },
      });

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.getProviderBindingRuntime({ id: mockProviderId });

      expect(result.enabledModels).toEqual([
        {
          abilities: { reasoning: true, vision: true },
          contextWindowTokens: 200_000,
          displayName: 'Claude Test',
          id: 'claude-test',
          maxOutput: 32_000,
          providerId: mockProviderId,
          type: 'chat',
        },
        {
          abilities: { reasoning: undefined, vision: undefined },
          contextWindowTokens: undefined,
          displayName: undefined,
          id: 'embed-test',
          maxOutput: undefined,
          providerId: mockProviderId,
          type: 'embedding',
        },
      ]);
    });
  });

  describe('removeAiProvider', () => {
    it('should remove AI provider', async () => {
      const mockDelete = vi.fn();
      vi.mocked(AiProviderModel).prototype.delete = mockDelete;

      const caller = aiProviderRouter.createCaller(createMockContext());
      await caller.removeAiProvider({ id: mockProviderId });

      expect(mockDelete).toHaveBeenCalledWith(mockProviderId);
    });
  });

  describe('toggleProviderEnabled', () => {
    it('should toggle provider enabled state', async () => {
      const mockToggle = vi.fn();
      vi.mocked(AiProviderModel).prototype.toggleProviderEnabled = mockToggle;

      const caller = aiProviderRouter.createCaller(createMockContext());
      await caller.toggleProviderEnabled({
        id: mockProviderId,
        enabled: true,
      });

      expect(mockToggle).toHaveBeenCalledWith(mockProviderId, true);
    });

    it('should reject disabling the official provider', async () => {
      const mockToggle = vi.fn();
      vi.mocked(AiProviderModel).prototype.toggleProviderEnabled = mockToggle;

      const caller = aiProviderRouter.createCaller(createMockContext());

      await expect(
        caller.toggleProviderEnabled({
          enabled: false,
          id: 'lobehub',
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: OFFICIAL_PROVIDER_DISABLE_ERROR,
      });

      expect(mockToggle).not.toHaveBeenCalled();
    });
  });

  describe('updateAiProvider', () => {
    it('should update AI provider', async () => {
      const mockUpdate = vi.fn();
      vi.mocked(AiProviderModel).prototype.update = mockUpdate;

      const caller = aiProviderRouter.createCaller(createMockContext());
      await caller.updateAiProvider({
        id: mockProviderId,
        value: { name: 'Updated Provider' },
      });

      expect(mockUpdate).toHaveBeenCalledWith(mockProviderId, {
        name: 'Updated Provider',
      });
    });
  });

  describe('updateAiProviderConfig', () => {
    it('should update AI provider config', async () => {
      const mockUpdateConfig = vi.fn();
      vi.mocked(AiProviderModel).prototype.updateConfig = mockUpdateConfig;

      const caller = aiProviderRouter.createCaller(createMockContext());
      await caller.updateAiProviderConfig({
        id: mockProviderId,
        value: { checkModel: 'gpt-4' },
      });

      expect(mockUpdateConfig).toHaveBeenCalledWith(
        mockProviderId,
        { checkModel: 'gpt-4' },
        mockGateKeeper.encrypt,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );
    });
  });

  describe('updateAiProviderOrder', () => {
    it('should update AI provider order', async () => {
      const mockUpdateOrder = vi.fn();
      vi.mocked(AiProviderModel).prototype.updateOrder = mockUpdateOrder;

      const sortMap = [{ id: mockProviderId, sort: 1 }];
      const caller = aiProviderRouter.createCaller(createMockContext());
      await caller.updateAiProviderOrder({ sortMap });

      expect(mockUpdateOrder).toHaveBeenCalledWith(sortMap);
    });
  });

  describe('LobeBase OAuth', () => {
    it('returns the configured LobeBase OAuth base URL or defaults to https://lobebase.com', async () => {
      const caller = aiProviderRouter.createCaller(createMockContext());

      vi.mocked(getLLMConfig).mockReturnValue({} as any);
      expect(await caller.getLobeBaseOAuthConfig()).toEqual({
        authorizeBaseUrl: 'https://lobebase.com',
      });

      vi.mocked(getLLMConfig).mockReturnValue({
        LOBEBASE_OAUTH_BASE_URL: 'https://staging.lobebase.com/',
      } as any);
      expect(await caller.getLobeBaseOAuthConfig()).toEqual({
        authorizeBaseUrl: 'https://staging.lobebase.com',
      });
    });

    it('exchanges the code, encrypts the API key into keyVaults, enables lobebase, and omits plaintext key from response', async () => {
      const mockUpdateConfig = vi.fn();
      const mockToggleEnabled = vi.fn();
      vi.mocked(AiProviderModel).prototype.updateConfig = mockUpdateConfig;
      vi.mocked(AiProviderModel).prototype.toggleProviderEnabled = mockToggleEnabled;
      vi.mocked(getLLMConfig).mockReturnValue({
        LOBEBASE_OAUTH_BASE_URL: 'https://lobebase.com',
      } as any);
      vi.mocked(exchangeLobeBaseOAuthCode).mockResolvedValue({
        key: 'sk-lb-secret-key',
        keyId: 'key_123',
        keyName: 'LobeHub · my-lobe.example.com',
        organizationId: 'org_1',
        organizationName: 'Personal',
      });

      const caller = aiProviderRouter.createCaller(createMockContext());
      const result = await caller.exchangeLobeBaseOAuthCode({
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        code: 'lbc_abc',
        codeVerifier: 'v'.repeat(43),
      });

      expect(exchangeLobeBaseOAuthCode).toHaveBeenCalledWith({
        baseUrl: 'https://lobebase.com',
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        code: 'lbc_abc',
        codeVerifier: 'v'.repeat(43),
      });
      expect(mockUpdateConfig).toHaveBeenCalledWith(
        'lobebase',
        { keyVaults: { apiKey: 'sk-lb-secret-key' } },
        mockGateKeeper.encrypt,
        KeyVaultsGateKeeper.getUserKeyVaults,
      );
      expect(mockToggleEnabled).toHaveBeenCalledWith('lobebase', true);
      expect(result).toEqual({
        keyId: 'key_123',
        keyName: 'LobeHub · my-lobe.example.com',
        organizationId: 'org_1',
        organizationName: 'Personal',
      });
      expect(JSON.stringify(result)).not.toContain('sk-lb-secret-key');
    });

    it('maps upstream 400 invalid_grant to BAD_REQUEST TRPCError', async () => {
      vi.mocked(exchangeLobeBaseOAuthCode).mockRejectedValue(
        new LobeBaseOAuthExchangeError({
          description: 'Authorization code expired',
          errorCode: 'invalid_grant',
          status: 400,
        }),
      );

      const caller = aiProviderRouter.createCaller(createMockContext());

      await expect(
        caller.exchangeLobeBaseOAuthCode({
          callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
          code: 'expired',
          codeVerifier: 'v'.repeat(43),
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'Authorization code expired',
      });
    });

    it('stores a desktop OAuth handoff record and cleans up expired entries', async () => {
      const mockCreate = vi.fn().mockResolvedValue({ id: 'a'.repeat(32) });
      const mockCleanup = vi.fn().mockResolvedValue(0);
      vi.mocked(OAuthHandoffModel).prototype.create = mockCreate;
      vi.mocked(OAuthHandoffModel).prototype.cleanupExpired = mockCleanup;

      const caller = aiProviderRouter.createCaller({} as any);
      const state = 'a'.repeat(32);
      const result = await caller.submitLobeBaseOAuthHandoff({
        code: 'lbc_desktop_1',
        state,
      });

      expect(result).toEqual({ success: true });
      expect(mockCreate).toHaveBeenCalledWith({
        client: 'lobebase-desktop',
        id: state,
        payload: { code: 'lbc_desktop_1', state },
      });
      expect(mockCleanup).toHaveBeenCalled();
    });

    it('stores a desktop error handoff and rejects duplicate state with CONFLICT', async () => {
      const state = 'b'.repeat(32);
      const mockCreate = vi
        .fn()
        .mockResolvedValueOnce({ id: state })
        .mockResolvedValueOnce(undefined);
      vi.mocked(OAuthHandoffModel).prototype.create = mockCreate;
      vi.mocked(OAuthHandoffModel).prototype.cleanupExpired = vi.fn().mockResolvedValue(0);

      const caller = aiProviderRouter.createCaller({} as any);
      expect(
        await caller.submitLobeBaseOAuthHandoff({
          error: 'access_denied',
          state,
        }),
      ).toEqual({ success: true });
      expect(mockCreate).toHaveBeenCalledWith({
        client: 'lobebase-desktop',
        id: state,
        payload: { error: 'access_denied', state },
      });

      await expect(
        caller.submitLobeBaseOAuthHandoff({
          code: 'duplicate',
          state,
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });
  });
});
