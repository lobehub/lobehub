import type { ChatTopicMetadata } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, agents, threads, topics, users } from '../../schemas';
import { TopicModel } from '../topic';

const db = await getTestDB();
const userId = 'leave-go-user';
const agentId = 'leave-go-agent';
const topicId = 'leave-go-topic';
const turnId = 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef';
const model = new TopicModel(db, userId);

const branch = (activeTurnId: string | null) => ({
  activeTurnId,
  generation: 3,
  historyRev: 7,
  id: 'branch',
  tailMessageId: 'tail',
});
const seed = async (
  status: 'done' | 'running' | 'waiting_for_human',
  holds: 'thread' | 'topic',
) => {
  const metadata = (surface: 'thread' | 'topic') => ({
    turnBranch: branch(surface === holds ? turnId : null),
  });
  await db.insert(topics).values({
    agentId,
    id: topicId,
    metadata: { harness: 'go-v1', workingDirectory: '/repo', ...metadata('topic') } as object,
    userId,
  });
  await db.insert(threads).values({
    id: 'leave-go-thread',
    metadata: { kept: 1, ...metadata('thread') } as object,
    topicId,
    type: 'standalone',
    userId,
  });
  await db.insert(agentOperations).values({ agentId, id: turnId, status, topicId, userId });
};
const read = async () => {
  const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
  const [thread] = await db.select().from(threads).where(eq(threads.topicId, topicId));
  const of = (metadata: unknown) => metadata as ChatTopicMetadata & { turnBranch?: object };
  return { thread: of(thread.metadata), topic: of(topic.metadata) };
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});
afterEach(async () => {
  await db.delete(agentOperations);
  await db.delete(users);
});

describe('a round of the previous engine in a topic of the Go engine', () => {
  it('forgets the branches of the topic and its threads, and keeps the rest', async () => {
    await seed('done', 'topic');
    await model.leaveGo(topicId, { harness: 'legacy' });
    expect(await read()).toEqual({
      thread: { kept: 1 },
      topic: { harness: 'legacy', workingDirectory: '/repo' },
    });
  });

  it('keeps the engine that was chosen when the round is only kept off it', async () => {
    await seed('done', 'topic');
    await model.leaveGo(topicId);
    expect((await read()).topic).toEqual({ harness: 'go-v1', workingDirectory: '/repo' });
  });

  it.each(['topic', 'thread'] as const)(
    'leaves the branch of a %s to the turn that holds it',
    async (holder) => {
      await seed('waiting_for_human', holder);
      await model.leaveGo(topicId);
      const left = await read();
      expect(left[holder].turnBranch).toEqual(branch(turnId));
      expect(left[holder === 'topic' ? 'thread' : 'topic'].turnBranch).toBeUndefined();
    },
  );

  it('does nothing in a topic of another user', async () => {
    await seed('done', 'topic');
    await new TopicModel(db, 'someone').leaveGo(topicId, { harness: 'legacy' });
    expect((await read()).topic.harness).toBe('go-v1');
  });

  it('forgets the branch when the run claims the topic, but not for one in a thread', async () => {
    await seed('done', 'topic');
    const running = { assistantMessageId: 'answer', operationId: 'op_1_next' };
    await model.updateMetadata(topicId, { runningOperation: { ...running, threadId: 'other' } });
    expect((await read()).topic.turnBranch).toBeDefined();
    await model.updateMetadata(topicId, { runningOperation: running });
    expect((await read()).topic.turnBranch).toBeUndefined();
  });
});
