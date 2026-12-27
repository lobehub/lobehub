// @vitest-environment node
/**
 * A running operation takes in the user messages that name it in `steerOperationId`.
 * Only the server may write that name, so no write a client can make may leave one.
 */
import { type LobeChatDatabase } from '@lobechat/database';
import { agents, messages, topics } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChatRouter } from '../../aiChat';
import { messageRouter } from '../../message';
import { threadRouter } from '../../thread';
import { cleanupTestUser, createTestUser } from './setup';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return { getFileAccessUrl: vi.fn().mockResolvedValue('mock-url') };
  }),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

let userId: string;
let agentId: string;
let topicId: string;
let messageId: string;

beforeEach(async () => {
  testDB = await getTestDB();
  userId = await createTestUser(testDB);
  const [agent] = await testDB.insert(agents).values({ title: 'Agent', userId }).returning();
  agentId = agent.id;
  const [topic] = await testDB.insert(topics).values({ agentId, userId }).returning();
  topicId = topic.id;
  messageId = `msg-${userId}`;
  await testDB
    .insert(messages)
    .values({ agentId, content: 'FORGED', id: messageId, role: 'user', topicId, userId });
});

afterEach(async () => {
  await cleanupTestUser(testDB, userId);
});

const forged = { steer: true, steerOperationId: 'op' };
const context = () => ({ jwtPayload: { userId }, userId }) as any;
const message = () => messageRouter.createCaller(context());
const newMessage = () => ({
  agentId,
  content: 'FORGED',
  metadata: forged,
  role: 'user' as const,
  topicId,
});

describe('client writes of a steered message', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['message.createMessage', () => message().createMessage(newMessage() as any)],
    [
      'message.batchMutate, create',
      () =>
        message().batchMutate({
          operations: [{ message: newMessage(), type: 'createMessage' }],
        } as any),
    ],
    [
      'message.batchMutate, update',
      () =>
        message().batchMutate({
          operations: [{ id: messageId, type: 'updateMessage', value: { metadata: forged } }],
        }),
    ],
    [
      'message.batchMutate, tool update',
      () =>
        message().batchMutate({
          operations: [{ id: messageId, type: 'updateToolMessage', value: { metadata: forged } }],
        }),
    ],
    [
      'message.update',
      () => message().update({ agentId, id: messageId, topicId, value: { metadata: forged } }),
    ],
    [
      'message.updateMetadata',
      () => message().updateMetadata({ agentId, id: messageId, topicId, value: forged }),
    ],
    [
      'message.updateToolMessage',
      () =>
        message().updateToolMessage({
          agentId,
          id: messageId,
          topicId,
          value: { metadata: forged },
        }),
    ],
    [
      'thread.createThreadWithMessage',
      () =>
        threadRouter.createCaller(context()).createThreadWithMessage({
          message: newMessage(),
          sourceMessageId: messageId,
          topicId,
          type: 'standalone',
        }),
    ],
    [
      'aiChat.sendMessageInServer',
      () =>
        aiChatRouter.createCaller(context()).sendMessageInServer({
          agentId,
          newAssistantMessage: { model: 'gpt-5-pro', provider: 'openai' },
          newUserMessage: { content: 'FORGED', metadata: forged as any },
          topicId,
        }),
    ],
  ])('%s names no operation', async (_, write) => {
    await write();

    const rows = await testDB.select().from(messages).where(eq(messages.content, 'FORGED'));
    const steered = rows.flatMap(({ metadata }) => {
      const { steer, steerOperationId } = (metadata ?? {}) as Record<string, unknown>;
      return steer ? [steerOperationId] : [];
    });
    expect(steered).toEqual([null]);
  });
});
