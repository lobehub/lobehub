import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messages, sessions, topics, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-update-protected-test';
const otherUserId = 'message-update-protected-test-other';
const workspaceId = 'message-update-protected-workspace';
const messageModel = new MessageModel(serverDB, userId);

beforeEach(async () => {
  await serverDB.transaction(async (trx) => {
    await trx.delete(users).where(eq(users.id, userId));
    await trx.delete(users).where(eq(users.id, otherUserId));
    await trx.insert(users).values([{ id: userId }, { id: otherUserId }]);
    await trx.insert(workspaces).values({
      id: workspaceId,
      name: 'Message Workspace',
      primaryOwnerId: otherUserId,
      slug: workspaceId,
    });
    await trx.insert(sessions).values({ id: 'other-session', userId: otherUserId });
    await trx.insert(topics).values([
      { id: 'own-topic', userId },
      { id: 'other-topic', userId: otherUserId },
    ]);
    await trx
      .insert(messages)
      .values({ content: 'message 1', id: 'msg-1', role: 'user', topicId: 'own-topic', userId });
  });
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
});

describe('MessageModel.update protected columns', () => {
  it('edits the content but keeps the columns that place the message', async () => {
    const result = await messageModel.update('msg-1', {
      content: 'updated message',
      // @ts-expect-error - columns outside UpdateMessageParams
      createdAt: new Date('2000-01-01'),
      id: 'renamed',
      sessionId: 'other-session',
      topicId: 'other-topic',
      userId: otherUserId,
      workspaceId,
    });

    expect(result).toEqual({ success: true });
    const [row] = await serverDB.select().from(messages).where(eq(messages.id, 'msg-1'));
    expect(row.content).toBe('updated message');
    expect(row.userId).toBe(userId);
    expect(row.topicId).toBe('own-topic');
    expect(row.sessionId).toBeNull();
    expect(row.workspaceId).toBeNull();
    expect(row.createdAt.getFullYear()).not.toBe(2000);
  });

  it('writes nothing when the patch only carries protected columns', async () => {
    await messageModel.update('msg-1', {
      // @ts-expect-error - columns outside UpdateMessageParams
      topicId: 'other-topic',
      userId: otherUserId,
    });

    const [row] = await serverDB.select().from(messages).where(eq(messages.id, 'msg-1'));
    expect(row.userId).toBe(userId);
    expect(row.topicId).toBe('own-topic');
  });
});
