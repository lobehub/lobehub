// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'tool-companion-user';
const otherUserId = 'tool-companion-other';
const messageModel = new MessageModel(serverDB, userId);

/** Kimi numbers calls per response, so every step of every conversation calls `<tool>:0`. */
const REUSED_ID = 'search:0';

/** An assistant turn and the result of its one tool call. */
const turn = async (
  name: string,
  { owner = userId, topicId }: { owner?: string; topicId?: string } = {},
) => {
  await serverDB.insert(messages).values([
    { id: `${name}-ask`, role: 'assistant', tools: [{ id: REUSED_ID }], topicId, userId: owner },
    { id: `${name}-result`, parentId: `${name}-ask`, role: 'tool', topicId, userId: owner },
  ]);
  await serverDB
    .insert(messagePlugins)
    .values({ id: `${name}-result`, toolCallId: REUSED_ID, userId: owner });
};

const liveIds = async () => {
  const rows = await serverDB
    .select({ id: messages.id, isDeleted: messages.isDeleted })
    .from(messages)
    .where(inArray(messages.userId, [userId, otherUserId]));
  return rows
    .filter((row) => !row.isDeleted)
    .map((row) => row.id)
    .sort();
};

const clear = () => serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));

beforeEach(async () => {
  await clear();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(topics).values([
    { id: 'tc-topic-a', userId },
    { id: 'tc-topic-b', userId },
  ]);
});

afterEach(async () => {
  await clear();
});

describe.each([
  ['deleteMessage', (ids: string[]) => messageModel.deleteMessage(ids[0])],
  [
    'softDeleteMessages',
    (ids: string[]) => messageModel.softDeleteMessages(ids, { deletedAt: new Date() }),
  ],
])('%s with a tool call id that repeats', (_, remove) => {
  it('leaves the results of other conversations and turns alone', async () => {
    await turn('a1', { topicId: 'tc-topic-a' });
    await turn('a2', { topicId: 'tc-topic-a' });
    await turn('b', { topicId: 'tc-topic-b' });
    await turn('loose');
    await turn('theirs', { owner: otherUserId });

    await remove(['a1-ask']);

    expect(await liveIds()).toEqual([
      'a2-ask',
      'a2-result',
      'b-ask',
      'b-result',
      'loose-ask',
      'loose-result',
      'theirs-ask',
      'theirs-result',
    ]);
  });

  it("takes no other turn's result when its own never arrived", async () => {
    await turn('a1', { topicId: 'tc-topic-a' });
    await serverDB.insert(messages).values({
      id: 'a2-ask',
      role: 'assistant',
      tools: [{ id: REUSED_ID }],
      topicId: 'tc-topic-a',
      userId,
    });

    await remove(['a2-ask']);

    expect(await liveIds()).toEqual(['a1-ask', 'a1-result']);
  });

  it('leaves other conversations alone when the message has no topic', async () => {
    await turn('loose');
    await turn('loose2');
    await turn('b', { topicId: 'tc-topic-b' });

    await remove(['loose-ask']);

    expect(await liveIds()).toEqual(['b-ask', 'b-result', 'loose2-ask', 'loose2-result']);
  });
});

it('files each result under its own turn when one batch trashes several', async () => {
  await turn('a1', { topicId: 'tc-topic-a' });
  await turn('a2', { topicId: 'tc-topic-a' });

  const removed = await messageModel.softDeleteMessages(['a1-ask', 'a2-ask'], {
    deletedAt: new Date(),
  });

  expect(
    Object.fromEntries(
      removed.filter((row) => row.isCompanion).map((row) => [row.id, row.ownerId]),
    ),
  ).toEqual({ 'a1-result': 'a1-ask', 'a2-result': 'a2-ask' });
});
