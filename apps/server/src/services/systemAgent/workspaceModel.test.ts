// @vitest-environment node
import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { resolveWorkspaceModel } from './workspaceModel';

const mocks = vi.hoisted(() => ({
  getAiProviderById: vi.fn(),
  llmConfig: {} as Record<string, string>,
  resolveProviderRelay: vi.fn(),
}));

vi.mock('@/database/models/aiProvider', () => ({
  AiProviderModel: class {
    constructor(_db: unknown, _userId: string, workspaceId?: string) {
      this.getAiProviderById = (id: string) => mocks.getAiProviderById(id, workspaceId);
    }
    getAiProviderById: (id: string) => unknown;
  },
}));
vi.mock('@/envs/llm', () => ({ getLLMConfig: () => mocks.llmConfig }));
vi.mock('@/server/globalConfig', () => ({ getServerAiProviderConfig: vi.fn() }));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay: mocks.resolveProviderRelay,
}));

const picked = { model: 'deepseek-v4-flash', provider: 'deepseek' };
const { model, provider } = DEFAULT_SYSTEM_AGENT_CONFIG.inputCompletion;

const resolve = (params: Partial<Parameters<typeof resolveWorkspaceModel>[0]> = {}) =>
  resolveWorkspaceModel({
    ...picked,
    db: {} as LobeChatDatabase,
    taskKey: 'inputCompletion',
    userId: 'user-1',
    workspaceId: 'ws-1',
    ...params,
  });

describe('resolveWorkspaceModel', () => {
  beforeEach(() => {
    mocks.getAiProviderById.mockReset().mockResolvedValue({ id: 'deepseek' });
    mocks.resolveProviderRelay.mockReset().mockResolvedValue(undefined);
    mocks.llmConfig = {};
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the default model in a workspace without a key for the picked provider', async () => {
    await expect(resolve()).resolves.toEqual({ model, provider });
    expect(mocks.getAiProviderById).toHaveBeenCalledWith('deepseek', 'ws-1');
  });

  it('keeps the picked model when the workspace has its key, even a wrong one', async () => {
    mocks.getAiProviderById.mockResolvedValue({ id: 'deepseek', keyVaults: { apiKey: 'sk-x' } });

    await expect(resolve()).resolves.toEqual(picked);
  });

  it('keeps the picked model when the deployment supplies the key', async () => {
    mocks.llmConfig = { DEEPSEEK_API_KEY: 'sk-server' };

    await expect(resolve()).resolves.toEqual(picked);
  });

  it.each([
    ['ollama', 'OLLAMA_PROXY_URL'],
    ['magpie', 'MAGPIE_PROXY_URL'],
    ['lmstudio', 'LMSTUDIO_PROXY_URL'],
    ['unsloth', 'UNSLOTH_PROXY_URL'],
  ])('keeps %s, which takes no key, when the deployment supplies its address', async (id, env) => {
    mocks.getAiProviderById.mockResolvedValue({ id });
    const local = { model: 'qwen3', provider: id };
    vi.stubEnv(env, '');
    await expect(resolve(local)).resolves.toEqual({ model, provider });

    vi.stubEnv(env, 'http://models.internal:1234');
    await expect(resolve(local)).resolves.toEqual(local);
  });

  it('uses the default model when the deployment supplies an address but no key', async () => {
    vi.stubEnv('DEEPSEEK_PROXY_URL', 'https://proxy.internal');

    await expect(resolve()).resolves.toEqual({ model, provider });
  });

  it('keeps a local model that runs on the device of the user', async () => {
    mocks.getAiProviderById.mockResolvedValue({ id: 'ollama' });
    mocks.resolveProviderRelay.mockResolvedValue({ runtimeProvider: 'ollama' });
    const local = { model: 'qwen3', provider: 'ollama' };

    await expect(resolve(local)).resolves.toEqual(local);
  });

  it('keeps the picked model in the personal space, where a missing key must show', async () => {
    await expect(resolve({ workspaceId: undefined })).resolves.toEqual(picked);
    expect(mocks.getAiProviderById).not.toHaveBeenCalled();
  });

  it('reads no provider settings for the default provider', async () => {
    await expect(resolve({ model: 'other', provider })).resolves.toEqual({
      model: 'other',
      provider,
    });
    expect(mocks.getAiProviderById).not.toHaveBeenCalled();
  });
});
