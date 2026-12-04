import type { ChatMethodOptions } from '@lobechat/model-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  initModelRuntimeFromServerConfig,
  resolveServerDefaultHeterogeneousModel,
} from '@/server/modules/ModelRuntime';

import { invokeServerDefaultModel } from './heterogeneous-direct.service';

const { mockAddServerDefaultRelayUsage, mockGetServerDB } = vi.hoisted(() => ({
  mockAddServerDefaultRelayUsage: vi.fn(),
  mockGetServerDB: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: mockGetServerDB }));
vi.mock('@/database/models/agentOperationRelayUsage', () => ({
  addServerDefaultRelayUsage: mockAddServerDefaultRelayUsage,
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromServerConfig: vi.fn(),
  resolveServerDefaultHeterogeneousModel: vi.fn(),
}));

describe('server-default relay usage accounting', () => {
  const usage = {
    cost: 0.0105,
    totalInputTokens: 1200,
    totalOutputTokens: 454,
    totalTokens: 1654,
  };

  const setupRuntime = (chat: ReturnType<typeof vi.fn>) => {
    vi.mocked(resolveServerDefaultHeterogeneousModel).mockResolvedValue({
      model: 'gpt-5.4',
      provider: 'lobehub',
      supportsAdaptiveThinking: false,
    });
    vi.mocked(initModelRuntimeFromServerConfig).mockResolvedValue({
      chat,
    } as unknown as Awaited<ReturnType<typeof initModelRuntimeFromServerConfig>>);
  };

  const captureChatOptions = (
    onOptions: (options: ChatMethodOptions) => void,
  ): ReturnType<typeof vi.fn> =>
    vi.fn(async (_payload: unknown, options: ChatMethodOptions) => {
      onOptions(options);
      return new Response('stream');
    });

  const invoke = (operationId?: string) =>
    invokeServerDefaultModel({
      agentType: 'codex',
      model: 'gpt-5.4',
      operationId,
      payload: { messages: [], model: 'lobehub-default' },
      signal: new AbortController().signal,
      userId: 'user-1',
      workspaceId: 'workspace-1',
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerDB.mockResolvedValue({});
    mockAddServerDefaultRelayUsage.mockReset();
    mockAddServerDefaultRelayUsage.mockResolvedValue(true);
  });

  it('records the terminal usage cost on the bound operation', async () => {
    let options: ChatMethodOptions | undefined;
    setupRuntime(captureChatOptions((value) => (options = value)));

    await invoke('operation-relay-usage');
    await options?.callback?.onFinal?.({ text: '', usage });

    expect(mockGetServerDB).toHaveBeenCalled();
    expect(mockAddServerDefaultRelayUsage).toHaveBeenCalledTimes(1);
    expect(mockAddServerDefaultRelayUsage).toHaveBeenCalledWith(
      {},
      { userId: 'user-1', workspaceId: 'workspace-1' },
      'operation-relay-usage',
      {
        costUsd: 0.0105,
        inputTokens: 1200,
        outputTokens: 454,
        totalTokens: 1654,
      },
    );
  });

  it('keeps the stream alive and does not throw when recording fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let options: ChatMethodOptions | undefined;
    setupRuntime(captureChatOptions((value) => (options = value)));
    mockAddServerDefaultRelayUsage.mockRejectedValueOnce(new Error('database unavailable'));

    const result = await invoke('operation-relay-usage-failure');
    expect(await result.response.text()).toBe('stream');
    await expect(options?.callback?.onFinal?.({ text: '', usage })).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith(
      '[hetero-relay] record relay usage failed',
      expect.objectContaining({
        error: expect.any(Error),
        operationId: 'operation-relay-usage-failure',
      }),
    );
    consoleError.mockRestore();
  });

  it('logs a false return instead of failing the stream', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let options: ChatMethodOptions | undefined;
    setupRuntime(captureChatOptions((value) => (options = value)));
    mockAddServerDefaultRelayUsage.mockResolvedValueOnce(false);

    await invoke('operation-relay-usage-missing');
    await expect(options?.callback?.onFinal?.({ text: '', usage })).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith(
      '[hetero-relay] record relay usage failed',
      expect.objectContaining({ operationId: 'operation-relay-usage-missing' }),
    );
    consoleError.mockRestore();
  });

  it('records nothing without an operation id', async () => {
    let options: ChatMethodOptions | undefined;
    setupRuntime(captureChatOptions((value) => (options = value)));

    await invoke();
    await options?.callback?.onFinal?.({ text: '', usage });

    expect(mockGetServerDB).not.toHaveBeenCalled();
    expect(mockAddServerDefaultRelayUsage).not.toHaveBeenCalled();
  });
});
