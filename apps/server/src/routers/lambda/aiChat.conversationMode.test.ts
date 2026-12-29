// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { aiChatRouter } from './aiChat';

const { resolveMode, savePair, getMessages, createTopic, useTopic, agentPolicy } = vi.hoisted(
  () => ({
    agentPolicy: vi.fn(),
    useTopic: vi.fn(),
    createTopic: vi.fn(),
    getMessages: vi.fn(),
    resolveMode: vi.fn(),
    savePair: vi.fn(),
  }),
);

vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    getAgentToolPolicy = agentPolicy;
    touchUpdatedAt = vi.fn();
  },
}));
vi.mock('@/database/models/message', () => ({
  MessageModel: class {
    createUserAndAssistantMessages = savePair;
    getLatestSpineMessageId = async () => undefined;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    releaseUnusedHarness = async () => [];
    resolveConversationMode = resolveMode;
  },
}));
vi.mock('@/database/models/thread');
vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanUseConversationTargets: vi.fn(),
  assertCanUseTopicTargets: useTopic,
}));
vi.mock('@/database/repositories/topic', () => ({
  TopicRepository: class {
    create = createTopic;
  },
}));
vi.mock('@/server/services/file', () => ({ FileService: vi.fn() }));
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: class {
    getMessagesAndTopics = getMessages;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/resolveContext', () => ({
  resolveContext: async (input: unknown) => input,
}));

const caller = () => aiChatRouter.createCaller({ userId: 'mode-user' } as never);
const input = () => ({
  conversationMode: 'chat' as const,
  newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
  newUserMessage: { content: 'hello' },
  topicId: 'mode-topic',
});

beforeEach(() => {
  vi.clearAllMocks();
  resolveMode.mockResolvedValue('agent');
  createTopic.mockResolvedValue({ id: 'new-topic' });
  getMessages.mockResolvedValue({ messages: [] });
  savePair.mockImplementation(async ({ userMessage }) => ({
    assistantMessage: { id: 'assistant' },
    userMessage: { ...userMessage, id: 'user' },
  }));
});

describe('local execution conversation mode contract', () => {
  useGoDeployment();

  it('checks topic USE permission before committing a legacy mode', async () => {
    useTopic.mockRejectedValueOnce(new Error('USE denied'));
    await expect(
      caller().resolveConversationMode({ topicId: 'mode-topic', fallback: 'chat' }),
    ).rejects.toThrow('USE denied');
    expect(resolveMode).not.toHaveBeenCalled();
  });
  it('does not let a client pre-lock an empty topic through its metadata', async () => {
    await caller().sendMessageInServer({
      ...input(),
      topicId: undefined,
      newTopic: { metadata: { conversationMode: 'agent', boundDeviceId: 'device' } },
    });
    expect(createTopic.mock.calls[0][0].metadata).toEqual({ boundDeviceId: 'device' });
  });
  it('normalizes a legacy enableAgentMode=false agent to agent mode', async () => {
    const { conversationMode: _mode, ...legacy } = input();
    agentPolicy.mockResolvedValue({ chatConfig: { enableAgentMode: false }, userId: 'mode-user' });
    resolveMode.mockImplementation(async (_topicId: string, fallback: string) => fallback);

    const result = await caller().sendMessageInServer({ ...legacy, agentId: 'agent-1' });

    expect(result.conversationMode).toBe('agent');
    expect(savePair.mock.calls[0][0].userMessage.metadata.conversationMode).toBe('agent');
  });

  it('normalizes a legacy client sending conversationMode=chat to agent mode without conflict', async () => {
    const result = await caller().sendMessageInServer(input());
    expect(result.conversationMode).toBe('agent');
    expect(savePair.mock.calls[0][0].userMessage.metadata.conversationMode).toBe('agent');
  });

  it('stores a desktop CLI turn in a topic bound to Go, and refuses any other agent', async () => {
    resolveMode.mockImplementation(
      async (_id: string, _mode: string, validate?: (metadata: object) => void) => {
        validate?.({ harness: 'go-v1' });
        return 'agent';
      },
    );
    const chatConfig = { newTopicHarness: 'go-v1' };
    agentPolicy.mockResolvedValue({ chatConfig, model: 'gpt-4o' });
    await expect(
      caller().sendMessageInServer({ ...input(), agentId: 'agent-1' }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(savePair).not.toHaveBeenCalled();

    agentPolicy.mockResolvedValue({
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
      chatConfig,
    });
    await caller().sendMessageInServer({ ...input(), agentId: 'agent-1' });
    expect(savePair).toHaveBeenCalledTimes(1);
  });

  it('stores a question to an agent that is mentioned directly in a topic bound to Go', async () => {
    resolveMode.mockImplementation(
      async (_id: string, _mode: string, validate?: (metadata: object) => void) => {
        validate?.({ harness: 'go-v1' });
        return 'agent';
      },
    );
    agentPolicy.mockResolvedValue({ model: 'gpt-4o' });
    const mention = {
      ...input(),
      agentId: 'agent-1',
      newAssistantMessage: { agentId: 'agent-2', model: 'gpt-4o', provider: 'openai' },
    };
    await caller().sendMessageInServer(mention);
    expect(savePair).toHaveBeenCalledTimes(1);

    // A member of a group answers in the conversation itself.
    await expect(
      caller().sendMessageInServer({ ...mention, groupId: 'group-1' }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(savePair).toHaveBeenCalledTimes(1);
  });
});
