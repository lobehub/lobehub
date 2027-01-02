import type { LobeChatDatabase } from '@lobechat/database';
import { describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { FileService } from '@/server/services/file';

import { AiChatService } from '.';

vi.mock('@/database/models/message');
vi.mock('@/database/models/topic');
vi.mock('@/server/services/file');

describe('AiChatService', () => {
  it('getMessagesAndTopics should fetch messages and topics concurrently', async () => {
    const serverDB = {} as unknown as LobeChatDatabase;

    const mockQueryMessages = vi.fn().mockResolvedValue([{ id: 'm1' }]);
    const mockQueryTopics = vi.fn().mockResolvedValue({ items: [{ id: 't1' }], total: 1 });

    vi.mocked(MessageModel).mockImplementation(function () {
      return { query: mockQueryMessages } as any;
    });
    vi.mocked(TopicModel).mockImplementation(function () {
      return { query: mockQueryTopics } as any;
    });
    vi.mocked(FileService).mockImplementation(function () {
      return { getFullFileUrl: vi.fn().mockResolvedValue('url') } as any;
    });

    const service = new AiChatService(serverDB, 'u1');

    const res = await service.getMessagesAndTopics({
      agentId: 'agent-1',
      groupId: 'group-1',
      includeTopic: true,
      sessionId: 's1',
      topicPageSize: 20,
    });

    expect(mockQueryMessages).toHaveBeenCalledWith(
      { agentId: 'agent-1', groupId: 'group-1', includeTopic: true, sessionId: 's1' },
      expect.objectContaining({ postProcessUrl: expect.any(Function) }),
    );
    expect(mockQueryTopics).toHaveBeenCalledWith({
      agentId: 'agent-1',
      groupId: 'group-1',
      pageSize: 20,
    });
    expect(res.messages).toEqual([{ id: 'm1' }]);
    expect(res.topics).toEqual({ items: [{ id: 't1' }], total: 1 });
  });

  it('getMessagesAndTopics should forward topicFilter to topicModel.query', async () => {
    const serverDB = {} as unknown as LobeChatDatabase;

    const mockQueryMessages = vi.fn().mockResolvedValue([]);
    const mockQueryTopics = vi.fn().mockResolvedValue({ items: [], total: 0 });

    vi.mocked(MessageModel).mockImplementation(function () {
      return { query: mockQueryMessages } as any;
    });
    vi.mocked(TopicModel).mockImplementation(function () {
      return { query: mockQueryTopics } as any;
    });
    vi.mocked(FileService).mockImplementation(function () {
      return { getFullFileUrl: vi.fn().mockResolvedValue('url') } as any;
    });

    const service = new AiChatService(serverDB, 'u1');

    await service.getMessagesAndTopics({
      agentId: 'agent-1',
      includeTopic: true,
      topicFilter: {
        excludeStatuses: ['completed'],
        excludeTriggers: ['cron', 'eval'],
      },
      topicPageSize: 20,
    });

    expect(mockQueryTopics).toHaveBeenCalledWith({
      agentId: 'agent-1',
      excludeStatuses: ['completed'],
      excludeTriggers: ['cron', 'eval'],
      groupId: undefined,
      pageSize: 20,
    });
    // topicFilter must not leak into messageModel.query
    expect(mockQueryMessages).toHaveBeenCalledWith(
      expect.not.objectContaining({ topicFilter: expect.anything() }),
      expect.objectContaining({ postProcessUrl: expect.any(Function) }),
    );
    expect(mockQueryMessages).toHaveBeenCalledWith(
      expect.not.objectContaining({ topicPageSize: 20 }),
      expect.objectContaining({ postProcessUrl: expect.any(Function) }),
    );
  });

  it('getMessagesAndTopics should not query topics when includeTopic is false', async () => {
    const serverDB = {} as unknown as LobeChatDatabase;

    const mockQueryMessages = vi.fn().mockResolvedValue([]);
    vi.mocked(MessageModel).mockImplementation(function () {
      return { query: mockQueryMessages } as any;
    });
    vi.mocked(TopicModel).mockImplementation(function () {
      return { query: vi.fn() } as any;
    });
    vi.mocked(FileService).mockImplementation(function () {
      return { getFullFileUrl: vi.fn().mockResolvedValue('url') } as any;
    });

    const service = new AiChatService(serverDB, 'u1');

    const res = await service.getMessagesAndTopics({ includeTopic: false, topicId: 't1' });

    expect(mockQueryMessages).toHaveBeenCalled();
    expect(res.topics).toBeUndefined();
  });

  it('getMessagesAndTopics returns the work types the client asked for', async () => {
    const mockQueryMessages = vi.fn().mockResolvedValue([]);
    vi.mocked(MessageModel).mockImplementation(function () {
      return { query: mockQueryMessages } as any;
    });
    vi.mocked(TopicModel).mockImplementation(function () {
      return { query: vi.fn() } as any;
    });
    vi.mocked(FileService).mockImplementation(function () {
      return {} as any;
    });

    const service = new AiChatService({} as LobeChatDatabase, 'u1', undefined, {
      workTypeOptIn: { includeArtboardWorks: true },
    });
    await service.getMessagesAndTopics({ topicId: 't1' });

    expect(mockQueryMessages).toHaveBeenCalledWith(
      { includeArtboardWorks: true, topicId: 't1' },
      expect.anything(),
    );
  });
});
