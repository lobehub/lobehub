import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { aiChatService } from '@/services/aiChat';
import { getSessionStoreState } from '@/store/session';

import { useChatStore } from '../../../../store';
import * as runCwd from '../entries/conversationLifecycle/runCwd';
import { createMockAgentConfig, createMockMessage, TEST_IDS } from './fixtures';
import { resetTestEnvironment, setupMockSelectors, spyOnMessageService } from './helpers';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } } },
}));

const agentId = TEST_IDS.SESSION_ID;
const topicId = TEST_IDS.TOPIC_ID;
const context = { agentId, threadId: null, topicId };
const send = (params: object = {}) =>
  act(async () => {
    await useChatStore.getState().sendMessage({ context, message: 'hello', ...params });
  });

beforeEach(() => {
  resetTestEnvironment();
  setupMockSelectors();
  spyOnMessageService();
  vi.spyOn(getSessionStoreState(), 'triggerSessionUpdate').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'getAgentConfigById').mockResolvedValue(createMockAgentConfig() as any);
  vi.spyOn(aiChatService, 'sendMessageInServer').mockResolvedValue({
    assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
    messages: [
      createMockMessage({ id: TEST_IDS.USER_MESSAGE_ID, role: 'user' }),
      createMockMessage({ id: TEST_IDS.ASSISTANT_MESSAGE_ID, role: 'assistant' }),
    ],
    topicId,
    userMessageId: TEST_IDS.USER_MESSAGE_ID,
  } as any);
  useChatStore.setState({
    activeAgentId: agentId,
    activeTopicId: topicId,
    executeClientAgent: vi.fn(),
    executeGatewayAgent: vi.fn(),
    mainInputEditor: null,
    refreshMessages: vi.fn(),
    refreshThreads: vi.fn(),
    refreshTopic: vi.fn(),
    topicDataMap: {},
    topicDetailMap: { [topicId]: { id: topicId, metadata: {} } } as never,
  });
});

afterEach(() => vi.restoreAllMocks());

describe('where a send runs', () => {
  it('resolves where /newTopic runs from the topic it was typed in', async () => {
    const resolveRun = vi.spyOn(runCwd, 'resolveSendProjectRun');

    await send({
      editorData: {
        root: {
          children: [
            {
              children: [
                {
                  actionCategory: 'command',
                  actionLabel: 'New Topic',
                  actionType: 'newTopic',
                  type: 'action-tag',
                },
                { text: 'hello', type: 'text' },
              ],
              type: 'paragraph',
            },
          ],
        },
      },
    });

    expect(resolveRun.mock.calls.map(([run]) => run.context.topicId)).toEqual([topicId]);
  });

  it('answers the last message on screen once the checks before the send are done', async () => {
    const rows = [
      createMockMessage({ createdAt: 1, id: 'question', role: 'user' }),
      createMockMessage({ createdAt: 2, id: 'answer', parentId: 'question', role: 'assistant' }),
    ];
    act(() => useChatStore.getState().replaceMessages(rows.slice(0, 1), { context }));
    const resolveRun = runCwd.resolveSendProjectRun;
    vi.spyOn(runCwd, 'resolveSendProjectRun').mockImplementation(async (params) => {
      useChatStore.getState().replaceMessages(rows, { context });
      return resolveRun(params);
    });

    await send();

    expect(vi.mocked(aiChatService.sendMessageInServer).mock.calls[0][0]).toMatchObject({
      newUserMessage: { parentId: 'answer' },
    });
  });

  it('gives the draft back and starts nothing when the device refuses the run', async () => {
    vi.spyOn(runCwd, 'resolveSendProjectRun').mockResolvedValue(undefined);
    const onPreflightFailure = vi.fn();

    await send({ onPreflightFailure });

    expect(onPreflightFailure).toHaveBeenCalledOnce();
    expect(useChatStore.getState().operationsByType.sendMessage ?? []).toHaveLength(0);
    expect(aiChatService.sendMessageInServer).not.toHaveBeenCalled();
  });
});
