import type * as LobechatConstModule from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentService } from '@/services/agent';
import { aiChatService } from '@/services/aiChat';
import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { getSessionStoreState } from '@/store/session';

import { createMockAgentConfig, createMockMessage, TEST_IDS } from '../__tests__/fixtures';
import {
  resetTestEnvironment,
  setupMockSelectors,
  spyOnMessageService,
} from '../__tests__/helpers';
import { sendQueuedMessagesNow } from '../lifecycle/sendQueuedNow';

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { session: { updateSession: { mutate: vi.fn().mockResolvedValue(undefined) } } },
}));

const executor = vi.hoisted(() => vi.fn());
vi.mock('../transports/hetero/heterogeneousAgentExecutor', () => ({
  executeHeterogeneousAgent: executor,
}));
vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<typeof LobechatConstModule>()),
  isDesktop: true,
}));

const context = { agentId: TEST_IDS.SESSION_ID, threadId: null, topicId: TEST_IDS.TOPIC_ID };
const contextKey = messageMapKey(context);
const getChat = useChatStore.getState;
const queued = {
  content: 'change direction',
  createdAt: 4,
  id: 'queued',
  interruptMode: 'soft' as const,
};

beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState());
  resetTestEnvironment();
  spyOnMessageService();
  vi.spyOn(getSessionStoreState(), 'triggerSessionUpdate').mockResolvedValue(undefined);
  vi.spyOn(agentService, 'getAgentConfigById').mockResolvedValue(createMockAgentConfig() as any);
  useChatStore.setState({
    executeClientAgent: vi.fn(),
    queuedMessages: { [contextKey]: [queued] },
    refreshMessages: vi.fn(),
    refreshTopic: vi.fn(),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  executor.mockReset();
});

describe.each(['client', 'hetero'])('Send now during a %s stream', (runtime) => {
  it.each(['partial', 'lagging', 'confirmed'])(
    'retains the interrupted reply on a %s response',
    async (snapshot) => {
      setupMockSelectors(
        runtime === 'hetero'
          ? {
              agentConfig: {
                agencyConfig: { heterogeneousProvider: { command: 'codex', type: 'codex' } },
              },
            }
          : {},
      );
      const prompt = createMockMessage({ createdAt: 1, id: 'question' });
      const first = createMockMessage({
        content: 'first step',
        createdAt: 2,
        id: 'step',
        parentId: prompt.id,
        role: 'assistant',
      });
      const reply = createMockMessage({
        content: 'streamed so far',
        createdAt: 3,
        id: 'reply',
        parentId: first.id,
        role: 'assistant',
      });
      getChat().replaceMessages([prompt, first, reply], { context });
      const { operationId } = getChat().startOperation({
        context,
        type: runtime === 'hetero' ? 'execHeterogeneousAgent' : 'execAgentRuntime',
      });
      getChat().associateMessageWithOperation(reply.id, operationId);
      const send = vi
        .spyOn(aiChatService, 'sendMessageInServer')
        .mockImplementation(async ({ newUserMessage, newAssistantMessage }) => {
          const user = createMockMessage({
            content: queued.content,
            createdAt: 5,
            id: newUserMessage.id,
            parentId: reply.id,
          });
          const answer = createMockMessage({
            createdAt: 6,
            id: newAssistantMessage.id,
            parentId: user.id,
            role: 'assistant',
          });
          const history =
            snapshot === 'partial'
              ? []
              : [
                  prompt,
                  first,
                  { ...reply, content: snapshot === 'lagging' ? '' : 'confirmed text' },
                ];
          return {
            __isPartialMessages: snapshot === 'partial',
            assistantMessageId: answer.id,
            isCreateNewTopic: false,
            messages: [...history, user, answer],
            topicId: context.topicId,
            userMessageId: user.id,
          } as any;
        });
      await sendQueuedMessagesNow({
        context,
        contextKey,
        getChat,
        msgs: [queued],
        withdraw: async () => {
          useChatStore.setState({ queuedMessages: {} });
          return true;
        },
      });
      expect(send).toHaveBeenCalledOnce();
      expect(runtime === 'hetero' ? executor : getChat().executeClientAgent).toHaveBeenCalledOnce();
      const rows = getChat().dbMessagesMap[contextKey];
      expect(rows.map((row) => row.id).slice(0, 3)).toEqual(['question', 'step', 'reply']);
      expect(rows[2].content).toBe(snapshot === 'confirmed' ? 'confirmed text' : 'streamed so far');
      expect(rows.filter((row) => row.content === queued.content)).toHaveLength(1);
      expect(rows[3].metadata?.steer).toBe(true);
    },
  );
});
