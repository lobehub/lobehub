import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { aiChatService } from '@/services/aiChat';
import { getSessionStoreState } from '@/store/session';

import { useChatStore } from '../../../../store';
import { createMockAgentConfig, TEST_IDS } from './fixtures';
import { resetTestEnvironment, setupMockSelectors, spyOnMessageService } from './helpers';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } },
  },
}));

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

/** The server keeps a builder conversation about a private agent to its author by this record. */
describe('client-mode sendMessage records what a builder conversation configures', () => {
  const newTopicMetadata = async (context: object) => {
    const sendMessageInServer = vi.spyOn(aiChatService, 'sendMessageInServer').mockResolvedValue({
      assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
      messages: [],
      userMessageId: TEST_IDS.USER_MESSAGE_ID,
    } as any);
    act(() => {
      useChatStore.setState({
        activeAgentId: 'edited-agent',
        activeTopicId: undefined,
        executeClientAgent: vi.fn(),
        isGatewayModeEnabled: () => false,
        mainInputEditor: null,
        refreshMessages: vi.fn(),
        refreshTopic: vi.fn(),
      });
    });
    await act(async () => {
      await useChatStore.getState().sendMessage({
        context: { agentId: TEST_IDS.SESSION_ID, threadId: null, topicId: null, ...context },
        message: 'Make it friendlier',
      });
    });
    return sendMessageInServer.mock.calls[0][0].newTopic?.metadata;
  };

  it('stamps the agent an agent builder edits', async () => {
    expect(await newTopicMetadata({ scope: 'agent_builder' })).toMatchObject({
      editingAgentId: 'edited-agent',
    });
  });

  it('stamps the group a group builder edits', async () => {
    expect(
      await newTopicMetadata({ editingGroupId: 'edited-group', scope: 'group_agent_builder' }),
    ).toMatchObject({ editingGroupId: 'edited-group' });
  });

  it('leaves an ordinary conversation alone', async () => {
    expect((await newTopicMetadata({}))?.editingAgentId).toBeUndefined();
  });
});
