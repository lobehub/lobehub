import type * as LobechatConstModule from '@lobechat/const';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { agentService } from '@/services/agent';
import { aiAgentService } from '@/services/aiAgent';
import { aiChatService } from '@/services/aiChat';
import * as agentStore from '@/store/agent';
import { getSessionStoreState } from '@/store/session';
import { useUserStore } from '@/store/user';

import { useChatStore } from '../../../../store';
import { executeHeterogeneousAgent } from '../transports/hetero/heterogeneousAgentExecutor';
import { createMockAgentConfig, createMockMessage, TEST_IDS } from './fixtures';
import { resetTestEnvironment, setupMockSelectors, spyOnMessageService } from './helpers';

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<typeof LobechatConstModule>()),
  isDesktop: true,
}));
vi.mock('../transports/hetero/heterogeneousAgentExecutor', () => ({
  executeHeterogeneousAgent: vi.fn(),
}));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: {
    session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } },
  },
}));

const owner = TEST_IDS.SESSION_ID;
const mentioned = 'agent-mentioned';
const topicId = TEST_IDS.TOPIC_ID;

const useAgent = (config: Record<string, any>) => {
  setupMockSelectors({ agentConfig: config });
  vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
    ...agentStore.getAgentStoreState(),
    agentMap: { [mentioned]: config, [owner]: { chatConfig: { newTopicHarness: 'go-v1' } } },
  } as never);
};

const ask = () =>
  act(async () => {
    await useChatStore.getState().sendMessage({
      context: { agentId: owner, threadId: null, topicId },
      editorData: {
        root: {
          children: [
            {
              children: [
                { label: 'B', metadata: { id: mentioned, type: 'agent' }, type: 'mention' },
                { text: ' hello', type: 'text' },
              ],
              type: 'paragraph',
            },
          ],
        },
      },
      message: '@B hello',
    });
  });

beforeEach(() => {
  resetTestEnvironment();
  spyOnMessageService();
  vi.spyOn(getSessionStoreState(), 'triggerSessionUpdate').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'getAgentConfigById').mockResolvedValue(createMockAgentConfig() as any);
  vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({
    agentGatewayUrl: 'https://gateway.example',
    goAgentGatewayUrl: 'https://go.example',
  } as never);
  vi.spyOn(aiChatService, 'sendMessageInServer').mockResolvedValue({
    assistantMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
    messages: [
      createMockMessage({ id: TEST_IDS.USER_MESSAGE_ID, role: 'user' }),
      createMockMessage({ id: TEST_IDS.ASSISTANT_MESSAGE_ID, role: 'assistant' }),
    ],
    topicId,
    userMessageId: TEST_IDS.USER_MESSAGE_ID,
  } as any);
  useUserStore.setState({ workspaceUserPreference: {} });
  useChatStore.setState({
    activeAgentId: owner,
    activeTopicId: topicId,
    connectToGateway: vi.fn(),
    executeClientAgent: vi.fn(),
    executeGatewayAgent: vi.fn(),
    mainInputEditor: null,
    refreshMessages: vi.fn(),
    refreshThreads: vi.fn(),
    refreshTopic: vi.fn(),
    topicDetailMap: { [topicId]: { id: topicId, metadata: { harness: 'go-v1' } } } as never,
  });
});

afterEach(() => vi.restoreAllMocks());

const stored = {
  newAssistantMessage: expect.objectContaining({ agentId: mentioned }),
  topicId,
};

it('asks a mentioned agent in a topic of the Go engine', async () => {
  useAgent({});
  const run = vi.spyOn(aiAgentService, 'execSubAgentTask').mockResolvedValue({
    assistantMessageId: 'thread-answer',
    engine: 'go-v1',
    operationId: 'op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
    success: true,
    threadId: 'thread',
  });
  vi.spyOn(aiAgentService, 'getSubAgentTaskStatus').mockResolvedValue({
    result: 'Answer.',
    status: 'completed',
  } as any);
  await ask();

  const { connectToGateway, executeClientAgent, executeGatewayAgent } = useChatStore.getState();
  expect(vi.mocked(aiChatService.sendMessageInServer).mock.calls[0][0]).toMatchObject(stored);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      agentId: mentioned,
      parentMessageId: TEST_IDS.ASSISTANT_MESSAGE_ID,
      topicId,
    }),
  );
  expect(connectToGateway).toHaveBeenCalledWith(
    expect.objectContaining({
      engine: 'go-v1',
      gatewayUrl: 'https://go.example',
      operationId: 'op_1798459200000_agt_a_tpc_child_go_0123456789abcdef',
      threadId: 'thread',
    }),
  );
  expect(executeGatewayAgent).not.toHaveBeenCalled();
  expect(executeClientAgent).not.toHaveBeenCalled();
});

it('runs a mentioned external agent on this computer in a topic of the Go engine', async () => {
  useAgent({ agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } });
  const task = vi.spyOn(aiAgentService, 'createClientTaskThread').mockResolvedValue({
    assistantMessageId: 'thread-answer',
    threadId: 'thread',
    threadMessages: [],
    userMessageId: 'thread-question',
  } as any);
  await ask();

  expect(vi.mocked(aiChatService.sendMessageInServer).mock.calls[0][0]).toMatchObject(stored);
  expect(task).toHaveBeenCalledWith(expect.objectContaining({ agentId: mentioned, topicId }));
  expect(executeHeterogeneousAgent).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      assistantMessageId: 'thread-answer',
      context: expect.objectContaining({ agentId: mentioned, threadId: 'thread', topicId }),
    }),
  );
});
