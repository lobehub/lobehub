// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'pending-intervention-user';
const otherUserId = 'pending-intervention-other';
const model = new MessageModel(serverDB, userId);

const seed = async (id: string, intervention: Record<string, unknown> | null, ownerId = userId) => {
  await serverDB.insert(messages).values({
    content: '',
    createdAt: new Date('2026-10-01T00:00:00Z'),
    id,
    role: 'tool',
    topicId: 'pi-topic',
    userId: ownerId,
  });
  await serverDB.insert(messagePlugins).values({
    apiName: 'Bash',
    id,
    identifier: 'claude-code',
    intervention: intervention as any,
    toolCallId: `tc-${id}`,
    userId: ownerId,
  });
};

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(topics).values({ id: 'pi-topic', userId });
});

describe('MessageModel.listPendingInterventionsByTopicIds', () => {
  it('returns only tool calls whose intervention is pending', async () => {
    await seed('pi-pending', { status: 'pending' });
    await seed('pi-approved', { status: 'approved' });
    await seed('pi-none', null);

    const rows = await model.listPendingInterventionsByTopicIds(['pi-topic']);

    expect(rows).toEqual([
      expect.objectContaining({
        apiName: 'Bash',
        identifier: 'claude-code',
        messageId: 'pi-pending',
        topicId: 'pi-topic',
      }),
    ]);
  });

  it('does not leak another user’s rows and tolerates an empty list', async () => {
    await seed('pi-foreign', { status: 'pending' }, otherUserId);

    expect(await model.listPendingInterventionsByTopicIds(['pi-topic'])).toEqual([]);
    expect(await model.listPendingInterventionsByTopicIds([])).toEqual([]);
  });
});
