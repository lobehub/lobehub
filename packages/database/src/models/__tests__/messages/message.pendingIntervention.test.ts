// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, threads, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'pending-intervention-user';
const otherUserId = 'pending-intervention-other';
const model = new MessageModel(serverDB, userId);

const seedAssistant = async (id: string, at: string, threadId?: string, tools = true) =>
  serverDB.insert(messages).values({
    content: '',
    threadId,
    tools: tools ? [{ apiName: 'Bash', id: `tc-${id}`, identifier: 'claude-code' }] : null,
    createdAt: new Date(at),
    id,
    role: 'assistant',
    topicId: 'pi-topic',
    userId,
  });

const seed = async (
  id: string,
  intervention: Record<string, unknown> | null,
  ownerId = userId,
  parentId?: string,
) => {
  await serverDB.insert(messages).values({
    content: '',
    createdAt: new Date('2026-10-01T00:00:00Z'),
    id,
    parentId,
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

  it('ignores an approval left pending by an earlier turn once a newer assistant turn exists', async () => {
    await seedAssistant('pi-a-old', '2026-10-01T00:00:00Z');
    await seedAssistant('pi-a-new', '2026-10-01T01:00:00Z');
    await seed('pi-stale', { status: 'pending' }, userId, 'pi-a-old');
    await seed('pi-current', { status: 'pending' }, userId, 'pi-a-new');

    const rows = await model.listPendingInterventionsByTopicIds(['pi-topic']);

    expect(rows.map((row) => row.messageId)).toEqual(['pi-current']);
  });

  it('keeps a parked approval when only a text-only assistant message follows it', async () => {
    await seedAssistant('pi-a-tools', '2026-10-01T00:00:00Z');
    await seedAssistant('pi-a-text', '2026-10-01T03:00:00Z', undefined, false);
    await seed('pi-parked-text', { status: 'pending' }, userId, 'pi-a-tools');

    const rows = await model.listPendingInterventionsByTopicIds(['pi-topic']);

    expect(rows.map((row) => row.messageId)).toEqual(['pi-parked-text']);
  });

  it('keeps a parked approval when only another isolation thread has a newer assistant turn', async () => {
    await serverDB.insert(threads).values([
      { id: 'pi-th-a', topicId: 'pi-topic', type: 'isolation', userId },
      { id: 'pi-th-b', topicId: 'pi-topic', type: 'isolation', userId },
    ]);
    await seedAssistant('pi-a-th-a', '2026-10-01T00:00:00Z', 'pi-th-a');
    await seedAssistant('pi-a-th-b', '2026-10-01T02:00:00Z', 'pi-th-b');
    await seed('pi-parked', { status: 'pending' }, userId, 'pi-a-th-a');

    const rows = await model.listPendingInterventionsByTopicIds(['pi-topic']);

    expect(rows.map((row) => row.messageId)).toEqual(['pi-parked']);
  });

  it('does not leak another user’s rows and tolerates an empty list', async () => {
    await seed('pi-foreign', { status: 'pending' }, otherUserId);

    expect(await model.listPendingInterventionsByTopicIds(['pi-topic'])).toEqual([]);
    expect(await model.listPendingInterventionsByTopicIds([])).toEqual([]);
  });
});
