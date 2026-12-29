// @vitest-environment node
/** What the previous engine may do with the topics of a Go engine this server has no longer. */
import type { ChatTopicMetadata } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { TopicRepository } from '../../repositories/topic';
import { agentOperations, agents, messages, topics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { lacksGo, registerGoEngine, servesGo } from '../../utils/agentEngine';
import { TopicModel } from '../topic';
import { ABANDONED_OPERATION_TTL_MS } from '../topic/runningOperation';

const userId = 'lost_go_user';
const agentId = 'lost_go_agent';
const topicId = 'lost_go_topic';
const turnId = 'op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef';
const db: LobeChatDatabase = await getTestDB();
const model = new TopicModel(db, userId);

const branch = {
  activeTurnId: turnId,
  generation: 1,
  historyRev: 3,
  id: 'branch',
  tailMessageId: null,
};
const running = {
  assistantMessageId: 'lost_go_answer',
  engine: 'go-v1' as const,
  operationId: turnId,
};
const bound = {
  harness: 'go-v1',
  turnBranch: branch,
  runningOperation: running,
} as unknown as ChatTopicMetadata;

const stored = async (id = topicId) =>
  (await db.select().from(topics).where(eq(topics.id, id)))[0]?.metadata as
    (ChatTopicMetadata & { turnBranch?: unknown }) | undefined;
const add = async (metadata: ChatTopicMetadata = bound, status = 'running', age = 0) => {
  await db.insert(topics).values({ agentId, id: topicId, metadata, title: 'Lost', userId });
  await db.insert(agentOperations).values({
    agentId,
    createdAt: new Date(Date.now() - age),
    id: turnId,
    metadata: { turn: { epoch: 1 } },
    status: status as 'running',
    topicId,
    userId,
  });
};

beforeEach(async () => {
  registerGoEngine(() => false);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ chatConfig: { newTopicHarness: 'go-v1' }, id: agentId, model: 'm', userId });
});
afterAll(async () => {
  registerGoEngine();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a server without the Go engine it was made for', () => {
  it('is another case than a process that nobody told', () => {
    expect([servesGo(), lacksGo()]).toEqual([false, true]);
    registerGoEngine(() => true);
    expect([servesGo(), lacksGo()]).toEqual([true, false]);
    registerGoEngine();
    expect([servesGo(), lacksGo()]).toEqual([false, false]);
  });

  it('binds no new topic, whatever the agent and the client ask for', async () => {
    const plain = await model.create({ agentId, title: 'New' });
    const asked = await model.create({ agentId, metadata: { harness: 'go-v1' }, title: 'New' });
    expect((await stored(plain.id))?.harness).toBeUndefined();
    expect((await stored(asked.id))?.harness).toBeUndefined();
  });

  it('keeps the choice of a user for the time the engine is there', async () => {
    const { id } = await model.create({ agentId, title: 'Old' });
    await model.switchHarness(id, 'go-v1', { at: '2026-12-29', by: userId, source: 'user' });
    expect((await stored(id))?.harnessUpgrade?.to).toBe('go-v1');
  });

  it('lets a run of the previous engine take the topic, which stays switched', async () => {
    await add();
    const next = { assistantMessageId: 'next_answer', operationId: 'op_1_next' };
    await model.updateMetadata(topicId, { runningOperation: next });
    const metadata = await stored();
    expect(metadata).toMatchObject({ harness: 'go-v1', runningOperation: next });
    // The Go engine reads the history again once it is back.
    expect(metadata).not.toHaveProperty('turnBranch');
  });

  it.each([
    ['is there', () => true],
    ['is not known', undefined],
  ])('keeps the topic for its turn while the engine %s', async (_, engine) => {
    registerGoEngine(engine);
    await add();
    await model.updateMetadata(topicId, {
      runningOperation: { assistantMessageId: 'next_answer', operationId: 'op_1_next' },
    });
    expect(await stored()).toMatchObject(bound);
  });

  it('changes other fields without losing the turn', async () => {
    await add();
    await model.updateMetadata(topicId, { model: 'other' } as never);
    expect(await stored()).toMatchObject(bound);
  });

  it('marks the topic as running for a run of the previous engine', async () => {
    await add({ harness: 'go-v1' } as ChatTopicMetadata, 'done');
    await model.update(topicId, { status: 'running' });
    const [{ status }] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(status).toBe('running');
  });

  it.each([
    ['running', 0, true],
    ['running', ABANDONED_OPERATION_TTL_MS + 1000, false],
    ['waiting_for_human', ABANDONED_OPERATION_TTL_MS + 1000, true],
    ['done', 0, false],
  ])('counts a turn that is %s for %d ms as alive: %s', async (status, age, isAlive) => {
    await add(bound, status, age);
    expect(await model.isRunningOperationAlive(db, running)).toBe(isAlive);
    // With the engine only the end of a turn frees its topic.
    registerGoEngine(() => true);
    expect(await model.isRunningOperationAlive(db, running)).toBe(status !== 'done');
  });

  it('copies a topic as one of the previous engine', async () => {
    await add();
    await db
      .insert(messages)
      .values({ agentId, content: 'Hi', id: 'lost_go_question', role: 'user', topicId, userId });
    const { topic } = await new TopicRepository(db, userId).duplicate(topicId);
    const metadata = await stored(topic.id);
    expect(metadata).not.toHaveProperty('harness');
    expect(metadata).not.toHaveProperty('turnBranch');
    expect(metadata?.runningOperation).toBeFalsy();
    expect(await stored()).toMatchObject(bound);
  });

  describe('a first turn that waits for its worktree', () => {
    const run = {
      claim: { expiresAt: '2030-01-01T00:00:00.000Z', id: 'claim' },
      createdAt: '2026-01-01T00:00:00.000Z',
      kind: 'worktree_start' as const,
      operationId: turnId,
      runAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      userMessageId: 'lost_go_question',
    };
    const operationIds = async () =>
      (await db.select().from(agentOperations).where(eq(agentOperations.userId, userId))).map(
        ({ id }) => id,
      );

    it('gets an operation of the previous engine and keeps its claim', async () => {
      await add({ harness: 'go-v1', scheduledRun: run } as ChatTopicMetadata, 'idle');
      expect(await model.renameWorktreeStart(topicId, turnId, 'op_worktree_x')).toBe(true);
      expect((await stored())?.scheduledRun).toEqual({ ...run, operationId: 'op_worktree_x' });
      expect(await operationIds()).toEqual(['op_worktree_x']);
      // A repeated job finds nothing left to do.
      expect(await model.renameWorktreeStart(topicId, turnId, 'op_worktree_x')).toBe(false);
    });

    it('is left alone once somebody started it', async () => {
      await add({ harness: 'go-v1', scheduledRun: run } as ChatTopicMetadata, 'running');
      expect(await model.renameWorktreeStart(topicId, turnId, 'op_worktree_x')).toBe(false);
      expect((await stored())?.scheduledRun).toEqual(run);
      expect(await operationIds()).toEqual([turnId]);
    });
  });
});
