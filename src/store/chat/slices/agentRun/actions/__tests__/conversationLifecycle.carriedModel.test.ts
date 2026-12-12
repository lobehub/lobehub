import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { aiAgentService } from '@/services/aiAgent';
import { getSessionStoreState } from '@/store/session';

import { useChatStore } from '../../../../store';
import { createMockAgentConfig, TEST_IDS } from './fixtures';
import { resetTestEnvironment, setupMockSelectors, spyOnMessageService } from './helpers';

vi.mock('@/services/resourcePermission', () => ({
  resourcePermissionService: { getGeneralAccess: vi.fn() },
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } },
  },
}));

const agentId = TEST_IDS.SESSION_ID;
const staged = { agentId, model: 'gemini-4-argon', provider: 'lobehub' };

beforeEach(() => {
  resetTestEnvironment();
  spyOnMessageService();
  setupMockSelectors();
  vi.spyOn(getSessionStoreState(), 'triggerSessionUpdate').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'getAgentConfigById').mockResolvedValue(createMockAgentConfig() as any);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * "Start a new conversation" from the cache notice opens a blank conversation on the model the
 * old one was switched to; its first send creates the topic on that model.
 */
describe('sendMessage from a blank conversation that carried a model over', () => {
  const send = async (executeGatewayAgent: ReturnType<typeof vi.fn>) => {
    act(() => {
      useChatStore.setState({
        activeAgentId: agentId,
        activeTopicId: undefined,
        executeGatewayAgent,
        isGatewayModeEnabled: () => true,
        mainInputEditor: null,
        pendingNewTopicModel: staged,
        refreshMessages: vi.fn(),
        refreshTopic: vi.fn(),
      });
    });

    const { result } = renderHook(() => useChatStore());
    await act(async () => {
      await result.current.sendMessage({
        context: { agentId, threadId: null, topicId: null },
        message: 'A new question',
      });
    });
    return result;
  };

  it('asks the server to create the topic on the carried model', async () => {
    const executeGatewayAgent = vi.fn().mockResolvedValue({ success: true, topicId: 'topic-new' });

    const result = await send(executeGatewayAgent);

    expect(executeGatewayAgent.mock.calls[0][0].newTopicModel).toEqual({
      model: staged.model,
      provider: staged.provider,
    });
    expect(result.current.pendingNewTopicModel).toBeUndefined();
  });

  it('keeps the carried model when the first send is refused', async () => {
    const executeGatewayAgent = vi.fn().mockRejectedValue(new Error('Insufficient balance'));

    const result = await send(executeGatewayAgent);

    expect(executeGatewayAgent).toHaveBeenCalled();
    expect(result.current.activeTopicId).toBeFalsy();
    expect(result.current.pendingNewTopicModel).toEqual(staged);
  });

  it('submits a worktree first send on the carried model', async () => {
    const submit = vi
      .spyOn(aiAgentService, 'submitWorktreeTurn')
      .mockRejectedValue(new Error('offline'));
    const worktree = { deviceId: 'device-1', path: '/repo', repoType: 'git' as const };
    act(() => {
      useChatStore.setState({
        activeAgentId: agentId,
        activeTopicId: undefined,
        isGatewayModeEnabled: () => true,
        pendingNewTopicModel: staged,
      });
    });

    await act(async () => {
      await useChatStore.getState().sendMessage({
        context: { agentId, threadId: null, topicId: null },
        firstSendWorktree: worktree,
        message: 'Work in isolation',
      });
    });

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ model: staged.model, provider: staged.provider, worktree }),
      null,
    );
  });
});
