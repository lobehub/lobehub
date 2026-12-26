// @vitest-environment node
import type { CreateMessageParams } from '@lobechat/types';
import { ThreadType } from '@lobechat/types';
import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import { AgentModel } from '@/database/models/agent';
import { MessageModel } from '@/database/models/message';
import { ThreadModel } from '@/database/models/thread';
import { TopicRepository } from '@/database/repositories/topic';
import { AiChatService } from '@/server/services/aiChat';

import { aiChatRouter } from '../aiChat';

const newChatInput = () => ({
  conversationMode: 'agent' as const,
  agentId: 'agent-1',
  newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
  newTopic: { title: 'New Topic' },
  newUserMessage: { content: 'hi' },
  sessionId: 's1',
});

const flushAsyncTasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

vi.mock('@/server/routers/lambda/_helpers/resolveContext', () => ({
  resolveContext: vi.fn(async (input) => ({
    ...input,
    agentId: input.agentId ?? null,
    sessionId: input.sessionId ?? null,
  })),
}));
vi.mock('@/database/models/agent');
vi.mock('@/database/models/message');
vi.mock('@/database/models/thread');
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    resolveConversationMode = async (_id: string, fallback: string) => fallback;
  },
}));
vi.mock('@/database/repositories/topic');
vi.mock('@/server/services/aiChat');
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

describe('aiChatRouter', () => {
  const mockCtx = { userId: 'u1' };
  const mockMessageModel = (
    mockCreateMessage: Mock<(params: CreateMessageParams) => Promise<{ id: string }>>,
    // spine head returned by the server-authoritative parentId resolution;
    // undefined keeps the client-provided parentId unchanged
    latestSpineMessageId?: string,
    resolvedHeadDescendsFromClient = true,
  ) => {
    const mockCreateUserAndAssistantMessages = vi.fn(
      async (
        {
          assistantMessage,
          userMessage,
        }: {
          assistantMessage: CreateMessageParams;
          userMessage: CreateMessageParams;
        },
        _options?: unknown,
      ) => {
        const userMessageItem = await mockCreateMessage(userMessage);
        const assistantMessageItem = await mockCreateMessage({
          ...assistantMessage,
          parentId: userMessageItem.id,
        });

        return { assistantMessage: assistantMessageItem, userMessage: userMessageItem };
      },
    );

    vi.mocked(MessageModel).mockImplementation(function () {
      return {
        create: mockCreateMessage,
        createUserAndAssistantMessages: mockCreateUserAndAssistantMessages,
        // server-authoritative parentId resolution for existing-topic appends
        getLatestSpineMessageId: vi.fn().mockResolvedValue(latestSpineMessageId),
        isMessageDescendantOf: vi.fn().mockResolvedValue(resolvedHeadDescendsFromClient),
      } as any;
    });

    return mockCreateUserAndAssistantMessages;
  };
  it('should create topic optionally, create user/assistant messages, and return payload', async () => {
    const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({
      messages: [{ id: 'm-user' }, { id: 'm-assistant' }],
      topics: { items: [{}], total: 1 },
    });

    vi.mocked(TopicRepository).mockImplementation(function () {
      return { create: mockCreateTopic } as any;
    });
    const mockCreateUserAndAssistantMessages = mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });
    const caller = aiChatRouter.createCaller(mockCtx as any);
    const input = {
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newTopic: { title: 'T', topicMessageIds: ['a', 'b'] },
      newUserMessage: { content: 'hi', files: ['f1'] },
      sessionId: 's1',
      topicPageSize: 20,
    } as any;
    const res = await caller.sendMessageInServer(input);

    expect(mockCreateTopic).toHaveBeenCalledWith(
      {
        creationContext: 'admitted-turn',
        messages: ['a', 'b'],
        sessionId: 's1',
        title: 'T',
      },
      undefined,
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        files: ['f1'],
        role: 'user',
        sessionId: 's1',
        topicId: 't1',
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        content: expect.any(String),
        model: 'gpt-4o',
        role: 'assistant',
        sessionId: 's1',
        topicId: 't1',
      }),
    );
    expect(mockCreateUserAndAssistantMessages).toHaveBeenCalledTimes(1);
    expect(mockCreateUserAndAssistantMessages).toHaveBeenCalledWith(
      expect.any(Object),
      expect.not.objectContaining({ touchTopicUpdatedAt: expect.anything() }),
    );

    expect(mockGet).toHaveBeenCalledWith(
      expect.objectContaining({
        includeTopic: true,
        sessionId: 's1',
        topicId: 't1',
        topicPageSize: 20,
      }),
    );
    expect(res.assistantMessageId).toBe('m-assistant');
    expect(res.userMessageId).toBe('m-user');
    expect(res.isCreateNewTopic).toBe(true);
    expect(res.topicId).toBe('t1');
    expect(res.messages?.length).toBe(2);
    expect(res.topics?.items.length).toBe(1);
    expect(res.topics?.total).toBe(1);
  });
  it('should forward client-minted ids to the topic and message models', async () => {
    const mockCreateTopic = vi.fn().mockResolvedValue({ id: 'tpc_clientMinted1' });
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'msg_clientUser01' })
      .mockResolvedValueOnce({ id: 'msg_clientAsst01' });
    const mockGet = vi.fn().mockResolvedValue({
      messages: [],
      topics: { items: [{}], total: 1 },
    });

    vi.mocked(TopicRepository).mockImplementation(function () {
      return { create: mockCreateTopic } as any;
    });
    const mockCreateUserAndAssistantMessages = mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });
    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { id: 'msg_clientAsst01', provider: 'openai' },
      newTopic: { id: 'tpc_clientMinted1', title: 'T' },
      newUserMessage: { content: 'hi', id: 'msg_clientUser01' },
      sessionId: 's1',
    } as any);

    // The ids the client already rendered under must reach the database
    // unchanged — that is what makes the optimistic rows final.
    expect(mockCreateTopic).toHaveBeenCalledWith(expect.any(Object), 'tpc_clientMinted1');
    expect(mockCreateUserAndAssistantMessages).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        ids: { assistantMessageId: 'msg_clientAsst01', userMessageId: 'msg_clientUser01' },
      }),
    );
  });
  it('should reject a malformed client-minted id before it reaches the database', async () => {
    const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
    const mockCreateMessage = vi.fn().mockResolvedValue({ id: 'm-user' });

    vi.mocked(TopicRepository).mockImplementation(function () {
      return { create: mockCreateTopic } as any;
    });
    mockMessageModel(mockCreateMessage);

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await expect(
      caller.sendMessageInServer({
        conversationMode: 'agent',
        newAssistantMessage: { provider: 'openai' },
        // Right shape, wrong namespace — a client must not be able to name a
        // row in another table's id space.
        newUserMessage: { content: 'hi', id: 'tpc_aBc123XyZ890' },
        sessionId: 's1',
      } as any),
    ).rejects.toThrow();

    expect(mockCreateMessage).not.toHaveBeenCalled();
  });

  it('should reuse existing topic when topicId provided', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    const mockCreateUserAndAssistantMessages = mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    const res = await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi' },
      sessionId: 's1',
      topicId: 't-exist',
    } as any);

    expect(mockCreateMessage).toHaveBeenCalled();
    expect(mockCreateUserAndAssistantMessages).toHaveBeenCalledWith(
      expect.any(Object),
      expect.not.objectContaining({ touchTopicUpdatedAt: expect.anything() }),
    );
    expect(mockGet).toHaveBeenCalledWith(
      expect.objectContaining({
        includeTopic: false,
        sessionId: 's1',
        topicId: 't-exist',
      }),
    );
    expect(res.isCreateNewTopic).toBe(false);
    expect(res.topicId).toBe('t-exist');
  });

  it('should override the client parentId with the server-resolved spine head for an existing-topic append', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    // server spine head differs from the (stale) client parentId
    mockMessageModel(mockCreateMessage, 'server-head');
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi', parentId: 'stale-client-parent' },
      sessionId: 's1',
      topicId: 't1',
    } as any);

    // the user message parents off the server spine head, not the stale client value
    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        parentId: 'server-head',
        role: 'user',
      }),
    );
  });

  it('should keep the client branch when the newest spine row belongs to a callback sibling', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    mockMessageModel(mockCreateMessage, 'callback-branch-head', false);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi', parentId: 'active-main-head' },
      sessionId: 's1',
      topicId: 't1',
    } as any);

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        parentId: 'active-main-head',
        role: 'user',
      }),
    );
  });

  it('should keep the client parentId for a new thread (no server override)', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    // spine head would resolve, but newThread must anchor on its branch point
    mockMessageModel(mockCreateMessage, 'server-head');
    vi.mocked(ThreadModel).mockImplementation(function () {
      return { create: vi.fn().mockResolvedValue({ id: 'thread-new' }) } as any;
    });
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newThread: { sourceMessageId: 'branch-point', type: ThreadType.Continuation },
      newUserMessage: { content: 'hi', parentId: 'branch-point' },
      sessionId: 's1',
      topicId: 't1',
    } as any);

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        parentId: 'branch-point',
        role: 'user',
      }),
    );
  });

  it('should pass threadId to both user and assistant messages when provided', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi' },
      sessionId: 's1',
      threadId: 'thread-123',
      topicId: 't1',
    } as any);

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        role: 'user',
        sessionId: 's1',
        threadId: 'thread-123',
        topicId: 't1',
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        role: 'assistant',
        sessionId: 's1',
        threadId: 'thread-123',
        topicId: 't1',
      }),
    );
  });

  it('should persist preload messages before user message and chain parent ids', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-preload-assistant' })
      .mockResolvedValueOnce({ id: 'm-preload-tool' })
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi', parentId: 'm-parent' },
      preloadMessages: [
        {
          content: '',
          role: 'assistant',
          tools: [
            {
              apiName: 'runSkill',
              arguments: '{"name":"Grep"}',
              id: 'tool-call-1',
              identifier: 'builtin-skills',
              type: 'builtin',
            },
          ],
        },
        {
          content: 'Use grep to search the codebase.',
          plugin: {
            apiName: 'runSkill',
            arguments: '{"name":"Grep"}',
            identifier: 'builtin-skills',
            type: 'builtin',
          },
          role: 'tool',
          tool_call_id: 'tool-call-1',
        },
      ],
      sessionId: 's1',
      threadId: 'thread-123',
      topicId: 't1',
    } as any);

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: '',
        parentId: 'm-parent',
        role: 'assistant',
        sessionId: 's1',
        threadId: 'thread-123',
        topicId: 't1',
        tools: [
          expect.objectContaining({
            apiName: 'runSkill',
            id: 'tool-call-1',
          }),
        ],
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        content: 'Use grep to search the codebase.',
        parentId: 'm-preload-assistant',
        plugin: expect.objectContaining({
          apiName: 'runSkill',
          identifier: 'builtin-skills',
        }),
        role: 'tool',
        sessionId: 's1',
        threadId: 'thread-123',
        tool_call_id: 'tool-call-1',
        topicId: 't1',
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        content: 'hi',
        parentId: 'm-preload-tool',
        role: 'user',
        sessionId: 's1',
        threadId: 'thread-123',
        topicId: 't1',
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        role: 'assistant',
        sessionId: 's1',
        threadId: 'thread-123',
        topicId: 't1',
      }),
    );
  });

  it('should create thread and use its id for messages when newThread is provided', async () => {
    const mockCreateThread = vi.fn().mockResolvedValue({ id: 'thread-new' });
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    vi.mocked(ThreadModel).mockImplementation(function () {
      return { create: mockCreateThread } as any;
    });
    mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    const res = await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newThread: {
        sourceMessageId: 'source-msg-123',
        title: 'Thread Title',
        type: ThreadType.Standalone,
      },
      newUserMessage: { content: 'hi' },
      sessionId: 's1',
      topicId: 't1',
    } as any);

    // Verify thread was created with correct params
    expect(mockCreateThread).toHaveBeenCalledWith({
      parentThreadId: undefined,
      sourceMessageId: 'source-msg-123',
      title: 'Thread Title',
      topicId: 't1',
      type: ThreadType.Standalone,
    });

    // Verify messages use the newly created threadId
    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        role: 'user',
        sessionId: 's1',
        threadId: 'thread-new',
        topicId: 't1',
      }),
    );

    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        role: 'assistant',
        sessionId: 's1',
        threadId: 'thread-new',
        topicId: 't1',
      }),
    );

    // Verify response includes createdThreadId
    expect(res.createdThreadId).toBe('thread-new');
  });

  it('should create both topic and thread in same request', async () => {
    const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't-new' });
    const mockCreateThread = vi.fn().mockResolvedValue({ id: 'thread-new' });
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{ id: 't-new' }] });

    vi.mocked(TopicRepository).mockImplementation(function () {
      return { create: mockCreateTopic } as any;
    });
    vi.mocked(ThreadModel).mockImplementation(function () {
      return { create: mockCreateThread } as any;
    });
    mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    const res = await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newThread: {
        sourceMessageId: 'source-msg-123',
        type: ThreadType.Continuation,
      },
      newTopic: { title: 'New Topic' },
      newUserMessage: { content: 'hi' },
      sessionId: 's1',
    } as any);

    // Topic created first
    expect(mockCreateTopic).toHaveBeenCalledWith(
      {
        creationContext: 'admitted-turn',
        messages: undefined,
        sessionId: 's1',
        title: 'New Topic',
      },
      undefined,
    );

    // Thread created with newly created topicId
    expect(mockCreateThread).toHaveBeenCalledWith({
      parentThreadId: undefined,
      sourceMessageId: 'source-msg-123',
      title: undefined,
      topicId: 't-new',
      type: ThreadType.Continuation,
    });

    // Messages use both new topicId and threadId
    expect(mockCreateMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        content: 'hi',
        role: 'user',
        sessionId: 's1',
        threadId: 'thread-new',
        topicId: 't-new',
      }),
    );

    expect(res.isCreateNewTopic).toBe(true);
    expect(res.topicId).toBe('t-new');
    expect(res.createdThreadId).toBe('thread-new');
  });

  it('should not set createdThreadId when newThread is not provided', async () => {
    const mockCreateMessage = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

    mockMessageModel(mockCreateMessage);
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: mockGet } as any;
    });

    const caller = aiChatRouter.createCaller(mockCtx as any);

    const res = await caller.sendMessageInServer({
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newUserMessage: { content: 'hi' },
      sessionId: 's1',
      topicId: 't1',
    } as any);

    expect(res.createdThreadId).toBeUndefined();
  });

  describe('groupId support', () => {
    it('should pass groupId to topic creation when both newTopic and groupId exist', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        groupId: 'group-123',
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newTopic: { title: 'New Topic' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
      } as any);

      // Verify groupId is passed to topic creation
      expect(mockCreateTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: 'group-123',
          sessionId: 's1',
          title: 'New Topic',
        }),
        undefined,
      );
    });

    it('should set groupId to null when newTopic exists but groupId is not provided', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        // no groupId provided
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newTopic: { title: 'New Topic' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
      } as any);

      // Verify groupId is undefined (which will be treated as null in the database)
      expect(mockCreateTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: undefined,
          sessionId: 's1',
          title: 'New Topic',
        }),
        undefined,
      );
    });

    it('should pass groupId to both user and assistant message creation', async () => {
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        agentId: 'supervisor-agent',
        groupId: 'group-123',
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newUserMessage: { content: 'Analyze weather data' },
        sessionId: 's1',
        topicId: 't1',
      } as any);

      // Verify groupId is passed to user message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          agentId: 'supervisor-agent',
          content: 'Analyze weather data',
          groupId: 'group-123',
          role: 'user',
          sessionId: 's1',
          topicId: 't1',
        }),
      );

      // Verify groupId is passed to assistant message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          agentId: 'supervisor-agent',
          groupId: 'group-123',
          role: 'assistant',
          sessionId: 's1',
          topicId: 't1',
        }),
      );
    });

    it('should pass groupId to getMessagesAndTopics for querying', async () => {
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        agentId: 'supervisor-agent',
        groupId: 'group-123',
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
        topicId: 't1',
      } as any);

      // Verify groupId is passed to getMessagesAndTopics
      expect(mockGet).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'supervisor-agent',
          groupId: 'group-123',
          sessionId: 's1',
          topicId: 't1',
        }),
      );
    });

    it('should not set groupId when not provided (normal single-agent chat)', async () => {
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        agentId: 'agent-1',
        // no groupId - normal single-agent chat
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
        topicId: 't1',
      } as any);

      // Verify groupId is undefined in user message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          agentId: 'agent-1',
          groupId: undefined,
          role: 'user',
        }),
      );

      // Verify groupId is undefined in assistant message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          agentId: 'agent-1',
          groupId: undefined,
          role: 'assistant',
        }),
      );

      // Verify groupId is undefined in getMessagesAndTopics
      expect(mockGet).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'agent-1',
          groupId: undefined,
        }),
      );
    });
  });

  describe('agentId support', () => {
    it('should pass agentId to messages when provided', async () => {
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });

      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        agentId: 'agent-1',
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
        topicId: 't1',
      } as any);

      // Verify agentId is passed to user message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          agentId: 'agent-1',
          content: 'hi',
          role: 'user',
          sessionId: 's1',
          topicId: 't1',
        }),
      );

      // Verify agentId is passed to assistant message
      expect(mockCreateMessage).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          agentId: 'agent-1',
          role: 'assistant',
          sessionId: 's1',
          topicId: 't1',
        }),
      );

      // Verify agentId is passed to getMessagesAndTopics
      expect(mockGet).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'agent-1',
          sessionId: 's1',
          topicId: 't1',
        }),
      );
    });

    it('should pass agentId to topic creation when provided', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });
      const mockTouchUpdatedAt = vi.fn().mockResolvedValue(undefined);

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });
      vi.mocked(AgentModel).mockImplementation(function () {
        return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer(newChatInput() as any);

      // Verify agentId is passed to topic creation
      expect(mockCreateTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'agent-1',
          sessionId: 's1',
          title: 'New Topic',
        }),
        undefined,
      );
    });

    it('should touch agent updatedAt when creating new topic with agentId', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });
      const mockTouchUpdatedAt = vi.fn().mockResolvedValue(undefined);

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });
      vi.mocked(AgentModel).mockImplementation(function () {
        return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer(newChatInput() as any);

      // Verify touchUpdatedAt was called with the agentId
      expect(mockTouchUpdatedAt).toHaveBeenCalledWith('agent-1');
    });

    it('should keep the message response when agent updatedAt touch fails', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(function () {
        return undefined;
      });
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({
        messages: [{ id: 'm-user' }, { id: 'm-assistant' }],
        topics: undefined,
      });
      const touchError = new Error('touch failed');
      const mockTouchUpdatedAt = vi.fn().mockRejectedValue(touchError);

      try {
        vi.mocked(TopicRepository).mockImplementation(function () {
          return { create: mockCreateTopic } as any;
        });
        mockMessageModel(mockCreateMessage);
        vi.mocked(AiChatService).mockImplementation(function () {
          return { getMessagesAndTopics: mockGet } as any;
        });
        vi.mocked(AgentModel).mockImplementation(function () {
          return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
        });

        const caller = aiChatRouter.createCaller(mockCtx as any);

        const res = await caller.sendMessageInServer(newChatInput() as any);

        expect(res.userMessageId).toBe('m-user');
        expect(res.assistantMessageId).toBe('m-assistant');
        expect(mockTouchUpdatedAt).toHaveBeenCalledWith('agent-1');
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          '[aiChat] Failed to touch agent updatedAt:',
          touchError,
        );
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('should create messages while agent updatedAt touch is still pending', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });
      let resolveTouchUpdatedAt: () => void = () => {};
      const touchUpdatedAtPromise = new Promise<void>((resolve) => {
        resolveTouchUpdatedAt = resolve;
      });
      const mockTouchUpdatedAt = vi.fn(function () {
        return touchUpdatedAtPromise;
      });

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      const mockCreateUserAndAssistantMessages = mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });
      vi.mocked(AgentModel).mockImplementation(function () {
        return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      const request = caller.sendMessageInServer(newChatInput() as any);

      await flushAsyncTasks();

      try {
        expect(mockTouchUpdatedAt).toHaveBeenCalledWith('agent-1');
        expect(mockCreateUserAndAssistantMessages).toHaveBeenCalledTimes(1);
      } finally {
        resolveTouchUpdatedAt();
      }

      await request;
    });

    it('should not touch agent updatedAt when creating topic without agentId', async () => {
      const mockCreateTopic = vi.fn().mockResolvedValue({ id: 't1' });
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: [{}] });
      const mockTouchUpdatedAt = vi.fn().mockResolvedValue(undefined);

      vi.mocked(TopicRepository).mockImplementation(function () {
        return { create: mockCreateTopic } as any;
      });
      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });
      vi.mocked(AgentModel).mockImplementation(function () {
        return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        // no agentId provided
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newTopic: { title: 'New Topic' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
      } as any);

      // Verify touchUpdatedAt was NOT called
      expect(mockTouchUpdatedAt).not.toHaveBeenCalled();
    });

    it('should not touch agent updatedAt when using existing topic', async () => {
      const mockCreateMessage = vi
        .fn()
        .mockResolvedValueOnce({ id: 'm-user' })
        .mockResolvedValueOnce({ id: 'm-assistant' });
      const mockGet = vi.fn().mockResolvedValue({ messages: [], topics: undefined });
      const mockTouchUpdatedAt = vi.fn().mockResolvedValue(undefined);

      mockMessageModel(mockCreateMessage);
      vi.mocked(AiChatService).mockImplementation(function () {
        return { getMessagesAndTopics: mockGet } as any;
      });
      vi.mocked(AgentModel).mockImplementation(function () {
        return { getAgentToolPolicy: vi.fn(), touchUpdatedAt: mockTouchUpdatedAt } as any;
      });

      const caller = aiChatRouter.createCaller(mockCtx as any);

      await caller.sendMessageInServer({
        conversationMode: 'agent',
        agentId: 'agent-1',
        newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
        newUserMessage: { content: 'hi' },
        sessionId: 's1',
        topicId: 't-exist', // existing topic, no newTopic
      } as any);

      // Verify touchUpdatedAt was NOT called since no new topic was created
      expect(mockTouchUpdatedAt).not.toHaveBeenCalled();
    });
  });
});
