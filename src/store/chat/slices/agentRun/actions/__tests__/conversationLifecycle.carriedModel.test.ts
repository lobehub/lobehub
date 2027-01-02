import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { aiAgentService } from '@/services/aiAgent';
import { aiChatService } from '@/services/aiChat';
import { topicService } from '@/services/topic';
import { agentSelectors } from '@/store/agent/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';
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
        executeGatewayAgent: executeGatewayAgent as unknown as ReturnType<
          typeof useChatStore.getState
        >['executeGatewayAgent'],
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
    const worktree = {
      deviceId: 'device-1',
      path: '/repo',
      repoType: 'git' as const,
      sourcePath: '/repo',
    };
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

/**
 * Client-mode runs execute on the topic's pinned model, so the assistant placeholder the
 * server persists must carry that model too, or the reply's model tag names the agent default.
 */
describe('client-mode sendMessage records the model the run executes on', () => {
  const sendInClientMode = async (
    state: Partial<ReturnType<typeof useChatStore.getState>>,
    topicId: string | null,
  ) => {
    const sendMessageInServer = vi.spyOn(aiChatService, 'sendMessageInServer').mockResolvedValue({
      assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
      messages: [],
      userMessageId: TEST_IDS.USER_MESSAGE_ID,
    } as any);
    act(() => {
      useChatStore.setState({
        activeAgentId: agentId,
        activeTopicId: topicId ?? undefined,
        executeClientAgent: vi.fn(),
        isGatewayModeEnabled: () => false,
        mainInputEditor: null,
        refreshMessages: vi.fn(),
        refreshTopic: vi.fn(),
        ...state,
      });
    });

    await act(async () => {
      await useChatStore.getState().sendMessage({
        context: { agentId, threadId: null, topicId },
        message: 'A new question',
      });
    });
    return sendMessageInServer.mock.calls[0][0];
  };

  it('stamps the staged deep-link model on the first reply of a new topic', async () => {
    const request = await sendInClientMode({ pendingNewTopicModel: staged }, null);

    expect(request.newTopic).toEqual(
      expect.objectContaining({ model: staged.model, provider: staged.provider }),
    );
    expect(request.newAssistantMessage).toEqual(
      expect.objectContaining({ model: staged.model, provider: staged.provider }),
    );
  });

  it("stamps an existing topic's switched model on its reply", async () => {
    const topicId = TEST_IDS.TOPIC_ID;
    const request = await sendInClientMode(
      {
        topicDataMap: {
          [topicMapKey({ agentId })]: {
            currentPage: 0,
            hasMore: false,
            isExpandingPageSize: false,
            isLoadingMore: false,
            items: [{ id: topicId, model: staged.model, provider: staged.provider } as any],
            pageSize: 20,
            total: 1,
          },
        } as any,
      },
      topicId,
    );

    expect(request.newAssistantMessage).toEqual(
      expect.objectContaining({ model: staged.model, provider: staged.provider }),
    );
  });

  it('records and passes the fetched pin to the run when its topic is outside the loaded pages', async () => {
    const topicId = TEST_IDS.TOPIC_ID;
    const pin = { model: staged.model, provider: staged.provider };
    const fetchTopic = vi
      .spyOn(topicService, 'getTopicDetail')
      .mockResolvedValue({ id: topicId, ...pin } as Awaited<
        ReturnType<typeof topicService.getTopicDetail>
      >);
    const executeClientAgent = vi.fn();
    const request = await sendInClientMode(
      { executeClientAgent, topicDataMap: {}, topicDetailMap: {} },
      topicId,
    );

    expect(fetchTopic).toHaveBeenCalledWith(topicId);
    expect(request.newAssistantMessage).toEqual(expect.objectContaining(pin));
    expect(executeClientAgent).toHaveBeenCalledWith(
      expect.objectContaining({ modelOverride: pin }),
    );
  });

  it.each([null, { id: TEST_IDS.TOPIC_ID, ...staged }])(
    'cleans up an unpersisted send if the agent disappears while reading topic detail %j',
    async (detail) => {
      const context = { agentId, threadId: null, topicId: TEST_IDS.TOPIC_ID };
      const fail = vi.spyOn(useChatStore.getState(), 'failOperation');
      const send = vi
        .spyOn(aiChatService, 'sendMessageInServer')
        .mockRejectedValue(new Error('Unexpected server send'));
      const missingAgent = vi.fn();
      vi.spyOn(topicService, 'getTopicDetail').mockImplementation(async () => {
        vi.mocked(agentSelectors.getAgentConfigById).mockReturnValue(missingAgent);
        return detail as Awaited<ReturnType<typeof topicService.getTopicDetail>>;
      });

      await act(async () => {
        useChatStore.setState({
          activeAgentId: agentId,
          activeTopicId: context.topicId,
          isGatewayModeEnabled: () => false,
          mainInputEditor: null,
          topicDataMap: {},
          topicDetailMap: {},
        });
        await useChatStore.getState().sendMessage({ context, message: 'A new question' });
      });

      expect(missingAgent).toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(fail).toHaveBeenCalledOnce();
      expect(fail).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ message: 'Agent configuration is unavailable' }),
      );
      expect(useChatStore.getState().messagesMap[messageMapKey(context)] ?? []).toEqual([]);
    },
  );
});
