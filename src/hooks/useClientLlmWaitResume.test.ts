import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CLIENT_LLM_WAIT_POLL_MAX_MS,
  CLIENT_LLM_WAIT_POLL_MIN_MS,
  clientLlmWaitPollInterval,
  useClientLlmWaitResume,
} from './useClientLlmWaitResume';

const listClientLlmWaits = vi.fn();
const continueClientLlmWait = vi.fn();

const storeState = vi.hoisted(() => ({
  aiProviders: [{ id: 'lmstudio' }] as { id: string }[],
  enableLlmRelay: true,
}));

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { listClientLlmWaits: (providers?: string[]) => listClientLlmWaits(providers) },
}));
vi.mock('@/services/llmRelay', () => ({
  buildLlmExecutorDeclaration: () => ({ clientId: 'tab-a', providers: ['lmstudio'] }),
  getLlmExecutorDeclarationFor: (provider: string) =>
    provider === 'lmstudio' ? { clientId: 'tab-a', providers: ['lmstudio'] } : undefined,
}));
vi.mock('@/store/chat', () => ({
  useChatStore: { getState: () => ({ continueClientLlmWait }) },
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: any) => selector({ isSignedIn: true, isUserStateInit: true }),
}));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: any) =>
    selector({
      featureFlags: { enableLlmRelay: storeState.enableLlmRelay },
      serverConfig: { agentGatewayUrl: 'wss://gateway', llmRelayAvailable: true },
    }),
}));
vi.mock('@/store/aiInfra', () => ({
  useAiInfraStore: (selector: any) => selector({ enabledAiProviders: storeState.aiProviders }),
}));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(SWRConfig, { value: { dedupingInterval: 0, provider: () => new Map() } }, children);

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('useClientLlmWaitResume', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listClientLlmWaits.mockReset();
    continueClientLlmWait.mockReset().mockResolvedValue(undefined);
    storeState.aiProviders = [{ id: 'lmstudio' }];
    storeState.enableLlmRelay = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('picks up a run that parks after this client opened the app', async () => {
    const parked = { operationId: 'op-1', provider: 'lmstudio', topicId: 'tpc-1' };
    listClientLlmWaits.mockResolvedValueOnce([]).mockResolvedValue([parked]);

    renderHook(() => useClientLlmWaitResume(), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(listClientLlmWaits).toHaveBeenCalledTimes(1);
    expect(continueClientLlmWait).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(CLIENT_LLM_WAIT_POLL_MIN_MS);
    await flush();

    expect(listClientLlmWaits).toHaveBeenCalledTimes(2);
    // Only the providers this client can run, so the server limit applies after.
    expect(listClientLlmWaits).toHaveBeenLastCalledWith(['lmstudio']);
    expect(continueClientLlmWait).toHaveBeenCalledWith(parked);
  });

  it('keeps polling after a failed list, so a later wait is still picked up', async () => {
    const parked = { operationId: 'op-3', provider: 'lmstudio', topicId: 'tpc-3' };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listClientLlmWaits.mockRejectedValueOnce(new Error('502')).mockResolvedValue([parked]);

    renderHook(() => useClientLlmWaitResume(), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(listClientLlmWaits).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CLIENT_LLM_WAIT_POLL_MIN_MS);
    await flush();

    expect(listClientLlmWaits).toHaveBeenCalledTimes(2);
    expect(continueClientLlmWait).toHaveBeenCalledWith(parked);
  });

  it('leaves runs for providers this client cannot reach', async () => {
    listClientLlmWaits.mockResolvedValue([
      { operationId: 'op-2', provider: 'ollama', topicId: 'tpc-2' },
    ]);

    renderHook(() => useClientLlmWaitResume(), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(continueClientLlmWait).not.toHaveBeenCalled();
  });

  it('polls for local providers without the rollout flag when the deployment can relay', async () => {
    storeState.enableLlmRelay = false;
    listClientLlmWaits.mockResolvedValue([]);

    renderHook(() => useClientLlmWaitResume(), { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(listClientLlmWaits).toHaveBeenCalledTimes(1);
  });
});

describe('clientLlmWaitPollInterval', () => {
  it('backs off while nothing waits, capped well inside the wait window', () => {
    expect(clientLlmWaitPollInterval(0)).toBe(CLIENT_LLM_WAIT_POLL_MIN_MS);
    expect(clientLlmWaitPollInterval(1)).toBe(CLIENT_LLM_WAIT_POLL_MIN_MS * 2);
    expect(clientLlmWaitPollInterval(10)).toBe(CLIENT_LLM_WAIT_POLL_MAX_MS);
    expect(clientLlmWaitPollInterval(-1)).toBe(CLIENT_LLM_WAIT_POLL_MIN_MS);
  });
});
