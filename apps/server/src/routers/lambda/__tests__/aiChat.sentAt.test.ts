import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { TopicRepository } from '@/database/repositories/topic';
import { AiChatService } from '@/server/services/aiChat';

import { aiChatRouter } from '../aiChat';

const { mockGetUserSettings } = vi.hoisted(() => ({
  mockGetUserSettings: vi.fn(),
}));

vi.mock('@/server/routers/lambda/_helpers/resolveContext', () => ({
  resolveContext: vi.fn(async (input) => ({
    ...input,
    agentId: input.agentId ?? null,
    sessionId: input.sessionId ?? null,
  })),
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    getAgentToolPolicy = vi.fn();
    touchUpdatedAt = vi.fn(async () => undefined);
  },
}));
vi.mock('@/database/models/message');
vi.mock('@/database/models/thread');
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    resolveConversationMode = async (_id: string, fallback: string) => fallback;
  },
}));
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn().mockImplementation(function () {
    return { getUserSettings: mockGetUserSettings };
  }),
}));
vi.mock('@/database/repositories/topic');
vi.mock('@/server/services/aiChat');
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
});

/**
 * The client runtime sends through `sendMessageInServer`, so its user rows are
 * stamped there with the server's clock, like a gateway send.
 */
describe('aiChatRouter.sendMessageInServer send time', () => {
  const send = async (metadata?: Record<string, unknown>) => {
    const create = vi
      .fn()
      .mockResolvedValueOnce({ id: 'm-user' })
      .mockResolvedValueOnce({ id: 'm-assistant' });
    vi.mocked(MessageModel).mockImplementation(function () {
      return {
        createUserAndAssistantMessages: vi.fn(async ({ assistantMessage, userMessage }) => ({
          assistantMessage: await create(assistantMessage),
          userMessage: await create(userMessage),
        })),
      } as any;
    });
    vi.mocked(TopicRepository).mockImplementation(function () {
      return { create: vi.fn().mockResolvedValue({ id: 't1' }) } as any;
    });
    vi.mocked(AiChatService).mockImplementation(function () {
      return { getMessagesAndTopics: vi.fn().mockResolvedValue({ messages: [] }) } as any;
    });

    await aiChatRouter.createCaller({ userId: 'u1' } as any).sendMessageInServer({
      agentId: 'agent-1',
      conversationMode: 'agent',
      newAssistantMessage: { model: 'gpt-4o', provider: 'openai' },
      newTopic: { title: 'New Topic' },
      newUserMessage: { content: 'hi', metadata },
      sessionId: 's1',
    } as any);

    return create.mock.calls.find(([row]) => row.role === 'user')?.[0].metadata;
  };

  it("stamps the user message with the server send time in the sender's timezone", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T15:52:07Z'));
    mockGetUserSettings.mockResolvedValue({ general: { timezone: 'Asia/Shanghai' } });

    // A client copy is dropped; only the server's clock is stamped.
    const metadata = await send({
      sentAt: { time: '2000-01-01T00:00:00+00:00', timezone: 'UTC' },
    });

    expect(metadata.sentAt).toEqual({
      time: '2026-12-11T23:52:07+08:00',
      timezone: 'Asia/Shanghai',
    });
  });

  it('stamps UTC when the timezone cannot be read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T15:52:07Z'));
    mockGetUserSettings.mockRejectedValue(new Error('db down'));

    const metadata = await send();

    expect(metadata.sentAt).toEqual({ time: '2026-12-11T15:52:07+00:00', timezone: 'UTC' });
  });
});
