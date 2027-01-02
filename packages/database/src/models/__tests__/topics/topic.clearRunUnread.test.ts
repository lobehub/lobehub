// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'topic-clear-unread-user';
const topicId = 'topic-clear-unread-topic';
const operationIds = ['clear-unread-op-1', 'clear-unread-op-2'] as const;
const [first, second] = operationIds;

const topicModel = new TopicModel(serverDB, userId);

const read = async () => {
  const [row] = await serverDB.select().from(topics).where(eq(topics.id, topicId));
  return row;
};

const start = (operationId: string) =>
  topicModel.updateMetadata(
    topicId,
    { runningOperation: { assistantMessageId: `msg-${operationId}`, operationId } },
    { status: 'running' },
  );

const run = async (operationId: string) => {
  await start(operationId);
  await topicModel.settleRunningOperation(topicId, operationId, 'unread');
};

const clear = (operationId: string) => TopicModel.clearRunUnread(serverDB, operationId);

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(topics).values({ id: topicId, status: 'active', userId });
  await serverDB
    .insert(agentOperations)
    .values(operationIds.map((id) => ({ id, status: 'done' as const, topicId, userId })));
});

afterEach(async () => {
  await serverDB.delete(agentOperations).where(inArray(agentOperations.id, [...operationIds]));
  await serverDB.delete(users).where(eq(users.id, userId));
});

describe('TopicModel.clearRunUnread', () => {
  it('takes back the mark of a run that left nothing to read', async () => {
    await run(first);
    expect((await read()).status).toBe('unread');

    expect(await clear(first)).toBe(true);
    expect((await read()).status).toBe('active');
    // A repeated completion finds nothing left to do.
    expect(await clear(first)).toBe(false);
  });

  it('keeps an earlier answer the user has not read', async () => {
    await run(first);
    await run(second);

    expect(await clear(second)).toBe(false);
    expect((await read()).status).toBe('unread');
  });

  it('keeps it when a second run takes over from the live one', async () => {
    await run(first);
    await start('clear-unread-op-taken-over');
    await run(second);

    expect(await clear(second)).toBe(false);
    expect((await read()).status).toBe('unread');
  });

  it('keeps it for a run that starts without the running status', async () => {
    await run(first);
    await topicModel.updateMetadata(topicId, {
      runningOperation: { assistantMessageId: 'msg-2', operationId: second },
    });
    await topicModel.settleRunningOperation(topicId, second, 'unread');

    expect(await clear(second)).toBe(false);
    expect((await read()).status).toBe('unread');
  });

  it('forgets the earlier answer once the user has read it', async () => {
    await run(first);
    await run(second);
    await topicModel.markRead(topicId);
    await run(first);

    expect(await clear(first)).toBe(true);
    expect((await read()).status).toBe('active');
  });

  it('leaves a topic that a newer run has claimed or settled', async () => {
    await run(first);
    await start(second);
    expect(await clear(first)).toBe(false);
    expect((await read()).status).toBe('running');

    await topicModel.settleRunningOperation(topicId, second, 'unread');
    expect(await clear(first)).toBe(false);
    expect((await read()).status).toBe('unread');
  });

  it('does nothing for an operation it does not know', async () => {
    await run(first);

    expect(await clear('clear-unread-op-unknown')).toBe(false);
    expect((await read()).status).toBe('unread');
  });
});
