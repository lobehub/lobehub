// @vitest-environment node
import { MessageGroupType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { messageGroups, messages, topics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TopicDoctorRepo } from './index';

const userId = 'topic-doctor-test-user';
const topicId = 'topic-doctor-topic';
const otherTopicId = 'topic-doctor-other-topic';
const groupId = 'mg_topic_doctor_group';

let serverDB: LobeChatDatabase;
let repo: TopicDoctorRepo;

const at = (seconds: number) => new Date(Date.parse('2024-01-01T00:00:00Z') + seconds * 1000);

const parentOf = async (id: string) =>
  (await serverDB.select().from(messages).where(eq(messages.id, id)))[0];

/** Two summarized turns folded into a compression group, as `compressContext` leaves them. */
const seedCompressedHistory = async () => {
  await serverDB.insert(messages).values([
    { content: 'first question', createdAt: at(0), id: 'm1', role: 'user', topicId, userId },
    {
      content: 'first answer',
      createdAt: at(10),
      id: 'm2',
      parentId: 'm1',
      role: 'assistant',
      topicId,
      userId,
    },
  ]);
  await serverDB.insert(messageGroups).values({
    content: 'Summary of the first turn',
    createdAt: at(10),
    id: groupId,
    topicId,
    type: MessageGroupType.Compression,
    userId,
  });
  await serverDB
    .update(messages)
    .set({ messageGroupId: groupId })
    .where(eq(messages.topicId, topicId));
};

beforeEach(async () => {
  serverDB = await getTestDB();

  await serverDB.delete(messageGroups);
  await serverDB.delete(messages);
  await serverDB.delete(topics);
  await serverDB.delete(users);

  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values([
    { id: topicId, userId },
    { id: otherTopicId, userId },
  ]);

  repo = new TopicDoctorRepo(serverDB, userId);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('TopicDoctorRepo on a compressed topic', () => {
  it('reports nothing for a conversation that continues after compression', async () => {
    await seedCompressedHistory();
    await serverDB.insert(messages).values([
      {
        content: 'next question',
        createdAt: at(100),
        id: 'u3',
        parentId: 'm2',
        role: 'user',
        topicId,
        userId,
      },
      {
        content: 'next answer',
        createdAt: at(110),
        id: 'a3',
        parentId: 'u3',
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const diagnosis = await repo.diagnose({ topicId });
    expect(diagnosis.patch).toEqual([]);
    expect(diagnosis.issues).toEqual([]);

    await expect(repo.repair({ topicId })).resolves.toEqual({
      applied: 0,
      restoredMessageIds: [],
    });
  });

  it('reattaches a section stranded behind the group onto its last real member', async () => {
    await seedCompressedHistory();
    // Sent with an empty local list, so it landed with no parent: the only thing before it
    // in the query list is the synthetic group node.
    await serverDB.insert(messages).values([
      { content: 'stranded', createdAt: at(100), id: 'u3', role: 'user', topicId, userId },
      {
        content: 'stranded reply',
        createdAt: at(110),
        id: 'a3',
        parentId: 'u3',
        role: 'assistant',
        topicId,
        userId,
      },
    ]);

    const { patch } = await repo.diagnose({ topicId });
    expect(patch).toEqual([{ messageId: 'u3', parentId: 'm2', type: 'reparent' }]);

    const result = await repo.repair({ topicId });
    expect(result.applied).toBe(1);
    expect(result.restoredMessageIds).toEqual(expect.arrayContaining(['u3', 'a3']));

    const repaired = await parentOf('u3');
    expect(repaired.parentId).toBe('m2');
    expect((repaired.metadata as any).repairedFrom).toEqual({ parentId: null });

    // Nothing left to fix once the section hangs under the group again.
    expect((await repo.diagnose({ topicId })).patch).toEqual([]);
  });
});

describe('TopicDoctorRepo write guard', () => {
  const seedStrandedSection = async () => {
    await serverDB.insert(messages).values([
      { content: 'q', createdAt: at(0), id: 'u1', role: 'user', topicId, userId },
      {
        content: 'a',
        createdAt: at(10),
        id: 'a1',
        parentId: 'u1',
        role: 'assistant',
        topicId,
        userId,
      },
      { content: 'later q', createdAt: at(100), id: 'u2', role: 'user', topicId, userId },
    ]);
  };

  it('drops an op whose parent is not a message row instead of failing on the foreign key', async () => {
    await seedStrandedSection();
    await serverDB.insert(messageGroups).values({ id: groupId, topicId, userId });
    repo.diagnose = async () => ({
      hiddenCount: 0,
      issues: [],
      patch: [{ messageId: 'u2', parentId: groupId, type: 'reparent' }],
    });

    await expect(repo.repair({ topicId })).resolves.toEqual({
      applied: 0,
      restoredMessageIds: [],
    });
    expect((await parentOf('u2')).parentId).toBeNull();
  });

  it('never grafts a message onto another topic', async () => {
    await seedStrandedSection();
    await serverDB.insert(messages).values({
      content: 'elsewhere',
      createdAt: at(50),
      id: 'x1',
      role: 'user',
      topicId: otherTopicId,
      userId,
    });
    repo.diagnose = async () => ({
      hiddenCount: 0,
      issues: [],
      patch: [{ messageId: 'u2', parentId: 'x1', type: 'reparent' }],
    });

    expect((await repo.repair({ topicId })).applied).toBe(0);
    expect((await parentOf('u2')).parentId).toBeNull();
  });

  it('still applies the valid ops of a mixed patch', async () => {
    await seedStrandedSection();
    repo.diagnose = async () => ({
      hiddenCount: 0,
      issues: [],
      patch: [
        { messageId: 'u2', parentId: 'a1', type: 'reparent' },
        { messageId: 'a1', parentId: 'mg_missing', type: 'reparent' },
      ],
    });

    expect((await repo.repair({ topicId })).applied).toBe(1);
    expect((await parentOf('u2')).parentId).toBe('a1');
    expect((await parentOf('a1')).parentId).toBe('u1');
  });
});
