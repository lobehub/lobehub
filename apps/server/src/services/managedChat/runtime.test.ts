import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { createManagedChatRuntime } from './runtime';

const { createProviderRuntime, upstreamChat, takeRequest } = vi.hoisted(() => ({
  createProviderRuntime: vi.fn(),
  takeRequest: vi.fn(),
  upstreamChat: vi.fn(),
}));

vi.mock('model-bank', () => ({ ModelProvider: { OpenAI: 'openai' }, openaiChatModels: [] }));
vi.mock('./quota', () => ({ takeManagedChatRequest: takeRequest }));
vi.mock('@lobechat/model-runtime', () => ({
  AgentRuntimeError: {
    createError: (errorType: string | number, error: unknown) => ({ error, errorType }),
  },
  AgentRuntimeErrorType: { InsufficientQuota: 'InsufficientQuota' },
  ModelRuntime: class {
    static createProviderRuntime = createProviderRuntime;

    constructor(runtime: object) {
      Object.assign(this, runtime);
    }
  },
}));

const db = {} as LobeChatDatabase;
const userId = 'user_1';

describe('managed model requests', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('HYX_CHAT_API_KEY', 'configured-key');
    vi.stubEnv('HYX_CHAT_BASE_URL', 'https://managed.example/v1');
    vi.stubEnv('HYX_CHAT_MODELS', 'allowed, backup');
    createProviderRuntime.mockReturnValue({ chat: upstreamChat });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('blocks disallowed providers and models before deducting quota or calling upstream', async () => {
    expect(() => createManagedChatRuntime(db, userId, 'anthropic')).toThrow();
    const runtime = createManagedChatRuntime(db, userId, 'openai');
    await expect(runtime.chat({ messages: [], model: 'unlisted' })).rejects.toMatchObject({
      errorType: 403,
    });
    expect(takeRequest).not.toHaveBeenCalled();
    expect(upstreamChat).not.toHaveBeenCalled();
  });

  it('does not call upstream if the account cannot deduct a request', async () => {
    takeRequest.mockResolvedValue(false);
    const runtime = createManagedChatRuntime(db, userId, 'openai');
    await expect(runtime.chat({ messages: [], model: 'allowed' })).rejects.toMatchObject({
      errorType: 'InsufficientQuota',
    });
    expect(takeRequest).toHaveBeenCalledWith(db, userId);
    expect(upstreamChat).not.toHaveBeenCalled();
  });

  it('uses deployment credentials and forces one result even for a direct API request', async () => {
    takeRequest.mockResolvedValue(true);
    const runtime = createManagedChatRuntime(db, userId, 'openai');
    await runtime.chat({
      deploymentName: 'unlisted',
      messages: [],
      mockResponse: true,
      model: 'allowed',
      n: 10,
      provider: 'anthropic',
    });
    expect(createProviderRuntime).toHaveBeenCalledWith('openai', {
      apiKey: 'configured-key',
      baseURL: 'https://managed.example/v1',
      maxRetries: 0,
    });
    expect(upstreamChat).toHaveBeenCalledWith(
      expect.objectContaining({
        deploymentName: undefined,
        mockResponse: false,
        model: 'allowed',
        n: 1,
        provider: 'openai',
      }),
      undefined,
    );
  });
});
