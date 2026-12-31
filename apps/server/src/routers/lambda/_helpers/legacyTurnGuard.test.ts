// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentRuntimeRollout,
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, threads, topics, users } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { useCounted } from '@/server/utils/agentRuntimeHostObservation.testHelper';

import {
  assertLegacyMessageTargets,
  assertLegacyNewTopic,
  assertLegacyTopic,
  beginLegacyRound,
  legacyRunsAgent,
} from './legacyTurnGuard';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: vi.fn(() => ({ 'existing-topics': 0, 'new-topics': 0 })),
  isAgentRuntimeOpenForNewTopics: vi.fn(),
  isAgentRuntimeSwitchUnreadable: vi.fn(),
}));

const db = await getTestDB();
const userId = 'legacy-guard-user';
const agentId = 'legacy-guard-agent';
const topicId = 'legacy-guard-topic';
const ctx = { db, userId };
const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
const branch = { activeTurnId: null, generation: 1, historyRev: 2, id: 'b', tailMessageId: null };
const alwaysNew = {
  allTopicsHarnessChange: { at: '2026-12-29T00:00:00.000Z', to: 'go-v1' as const },
  harnessForAllTopics: true,
  newTopicHarness: 'go-v1' as const,
};

const seed = async (metadata: object, agent: Partial<typeof agents.$inferInsert> = {}) => {
  await db.insert(agents).values({ id: agentId, model: 'gpt-5', userId, ...agent });
  await db.insert(topics).values({ agentId, id: topicId, metadata, userId } as never);
};
const metadataOf = async () =>
  (await db.select().from(topics).where(eq(topics.id, topicId)))[0].metadata as any;
const say = (content = 'before') =>
  db.insert(messages).values({ agentId, content, role: 'user', topicId, userId });
const pending = { agentId, topicId, userMessageId: 'm' };
const begin = (options: Partial<Parameters<typeof beginLegacyRound>[2]> = {}) =>
  beginLegacyRound(ctx, topicId, { agentId, fallback: 'agent', pending, ...options });
/** How a client begins that knows the hand-over to the gateway. */
const beginOrHandOver = (options: Parameters<typeof begin>[0] = {}) =>
  begin({ clientCapabilities: ['go-v1'], ...options });
const write = (target: { agentId?: string; role?: string; threadId?: string } = {}) =>
  assertLegacyMessageTargets(ctx, [{ topicId, ...target }]);

const switchedTo = (to: 'go-v1' | 'legacy') => ({
  at: '2026-12-29T00:00:00.000Z',
  by: userId,
  source: 'user',
  to,
});
const holdBranch = async (status = 'waiting_for_human') => {
  await db
    .insert(agentOperations)
    .values({ agentId, appContext: {}, id: turnId, status, topicId, userId } as never);
};
const refused = { cause: undefined, code: 'PRECONDITION_FAILED' };
const refusedApi = { cause: { data: { code: 'GoEngineRefused' } }, code: 'PRECONDITION_FAILED' };
const handedOver = {
  cause: {
    data: { ...pending, code: 'GATEWAY_REQUIRED', engine: 'go-v1', writeAccepted: false },
  },
  code: 'PRECONDITION_FAILED',
};

const counted = useCounted();
useGoDeployment();
beforeEach(async () => {
  vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
  vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(false);
  await db.insert(users).values({ id: userId });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('a round the client runs itself', () => {
  it('runs in a topic of the Go engine, which keeps its engine for the next one', async () => {
    // Bound, and switched by somebody but not run there yet.
    for (const metadata of [
      { harness: 'go-v1', turnBranch: branch },
      { harness: 'go-v1' },
      { harnessUpgrade: switchedTo('go-v1') },
      { harness: 'legacy', harnessUpgrade: switchedTo('go-v1') },
    ]) {
      await seed(metadata);
      await say();
      for (let round = 0; round < 2; round++) await expect(begin()).resolves.toBe('agent');
      const { turnBranch: _dropped, ...chosen } = metadata as Record<string, unknown>;
      expect(await metadataOf()).toMatchObject(chosen);
      // The next round there reads the stored messages again, with those of this one.
      expect(await metadataOf()).not.toHaveProperty('turnBranch');
      expect(counted.fallbacks.splice(0)).toEqual(['client_run', 'client_run']);
      await db.delete(agents).where(eq(agents.id, agentId));
      await db.delete(topics).where(eq(topics.id, topicId));
    }
  });

  it('is handed over by a client that can, when the send can be named', async () => {
    await seed({ harness: 'go-v1', turnBranch: branch });
    await expect(beginOrHandOver()).rejects.toMatchObject(handedOver);
    expect(await metadataOf()).toHaveProperty('turnBranch');
    expect(counted.fallbacks).toEqual([]);
    for (const incomplete of [
      undefined,
      { agentId },
      { ...pending, userMessageId: undefined },
      { ...pending, topicId: '' },
    ])
      await expect(beginOrHandOver({ pending: incomplete })).resolves.toBe('agent');
  });

  it('takes a topic that was switched back, which then forgets the Go engine', async () => {
    const harnessUpgrade = {
      at: '2026-12-29T00:00:00.000Z',
      by: userId,
      source: 'user',
      to: 'legacy',
    };
    await seed({ harness: 'go-v1', harnessUpgrade, turnBranch: branch });
    await expect(begin()).resolves.toBe('agent');
    expect(await metadataOf()).toMatchObject({ harness: 'legacy', harnessUpgrade });
    expect(await metadataOf()).not.toHaveProperty('turnBranch');
  });

  it.each(['go-v1', 'legacy'] as const)(
    'waits for the turn that is not over, in a topic of %s',
    async (engine) => {
      const metadata = {
        harness: 'go-v1',
        harnessUpgrade: switchedTo(engine),
        turnBranch: { ...branch, activeTurnId: turnId },
      };
      await seed(metadata);
      await say();
      await holdBranch();
      // The server can stop that turn, so a send goes there from a client that knows how.
      for (const send of [begin(), beginOrHandOver()])
        await expect(send).rejects.toMatchObject(handedOver);
      await expect(begin({ pending: undefined })).rejects.toMatchObject(refused);
      for (const role of ['user', 'assistant', 'tool'])
        await expect(write({ role })).rejects.toMatchObject(refused);
      expect((await metadataOf()).turnBranch).toEqual(metadata.turnBranch);
      expect(counted.fallbacks).toEqual([]);
      const error = await write().catch((thrown) => thrown);
      expect(error.message).toContain('has not finished');
      expect(error.message).not.toMatch(/update the app|refresh/i);
      // A thread beside it is free.
      await expect(write({ threadId: 'thread' })).resolves.toBeUndefined();
    },
  );

  it('stops where it is once another window sends through the gateway', async () => {
    await seed({ harness: 'go-v1', turnBranch: branch });
    await say();
    await expect(begin()).resolves.toBe('agent');
    for (const role of ['assistant', 'tool'])
      await expect(write({ role })).resolves.toBeUndefined();

    const hold = (activeTurnId: string | null) =>
      db
        .update(topics)
        .set({
          metadata: { harness: 'go-v1', turnBranch: { ...branch, activeTurnId } } as never,
        })
        .where(eq(topics.id, topicId));
    await holdBranch('running');
    await hold(turnId);
    for (const role of ['assistant', 'tool'])
      await expect(write({ role })).rejects.toMatchObject(refused);

    // The result of its tool comes too late as well: the other round has gone on from there.
    await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, turnId));
    await hold(null);
    await expect(write({ role: 'tool' })).rejects.toMatchObject(refused);
    expect(await metadataOf()).toHaveProperty('turnBranch');
    // Something new begins a round again.
    await expect(write({ role: 'user' })).resolves.toBeUndefined();
    await expect(write({ role: 'tool' })).resolves.toBeUndefined();
  });

  it('takes every topic while the emergency switch is closed, and keeps what was chosen', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    await seed({ harness: 'go-v1', turnBranch: branch });
    await say();
    await expect(begin()).resolves.toBe('agent');
    expect(await metadataOf()).toMatchObject({ harness: 'go-v1' });
    expect(await metadataOf()).not.toHaveProperty('turnBranch');

    // The round goes on writing when the switch is opened meanwhile. The next one is for Go.
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
    await expect(write()).resolves.toBeUndefined();
    await expect(beginOrHandOver()).rejects.toMatchObject(handedOver);
  });

  it('moves with the agent only for a client that hands over', async () => {
    await seed({}, { chatConfig: alwaysNew });
    await expect(begin()).resolves.toBe('agent');
    await expect(beginOrHandOver()).rejects.toMatchObject(handedOver);
    await expect(assertLegacyTopic(db, topicId)).resolves.toBeUndefined();
    await db
      .update(topics)
      .set({ metadata: { harness: 'go-v1' } })
      .where(eq(topics.id, topicId));
    await expect(assertLegacyTopic(db, topicId)).rejects.toMatchObject(refusedApi);
  });

  it('is not one of the API, which refuses a topic that somebody switched', async () => {
    const metadata = { harness: 'legacy', harnessUpgrade: switchedTo('go-v1') };
    await seed(metadata);
    await expect(assertLegacyTopic(db, topicId)).rejects.toMatchObject(refusedApi);
    expect(await metadataOf()).toEqual(metadata);
  });

  it('leaves a topic as it is that only the agent moved', async () => {
    // Switched back before the agent chose the new engine for all of its topics.
    const harnessUpgrade = {
      at: '2026-12-28T00:00:00.000Z',
      by: userId,
      source: 'user',
      to: 'legacy',
    };
    await seed({ harness: 'legacy', harnessUpgrade }, { chatConfig: alwaysNew });
    await say();
    for (let round = 0; round < 2; round++) {
      await expect(assertLegacyTopic(db, topicId)).resolves.toBeUndefined();
      await expect(begin()).resolves.toBe('agent');
      expect(await metadataOf()).toMatchObject({ harness: 'legacy', harnessUpgrade });
    }
  });

  it('stays here in a topic of the rollout, which goes back to the Go engine afterwards', async () => {
    const harnessUpgrade = {
      at: '2026-12-29T00:00:00.000Z',
      by: 'new-topics',
      source: 'rollout',
      to: 'go-v1',
    };
    await seed({ harness: 'go-v1', harnessUpgrade, turnBranch: branch });
    await say();
    await expect(beginOrHandOver()).rejects.toMatchObject(handedOver);
    await expect(begin()).resolves.toBe('agent');
    expect(counted.fallbacks).toEqual(['client_run']);
    await expect(assertLegacyTopic(db, topicId)).resolves.toBeUndefined();
    await expect(write()).resolves.toBeUndefined();
    // Only the branch is gone, which the next round there begins again.
    expect(await metadataOf()).toMatchObject({ harness: 'go-v1', harnessUpgrade });
    expect(await metadataOf()).not.toHaveProperty('turnBranch');
  });

  it('brings no topic to the Go engine, whatever the share', async () => {
    vi.mocked(agentRuntimeRollout).mockReturnValue({ 'existing-topics': 100, 'new-topics': 100 });
    await seed({});
    await expect(beginOrHandOver()).resolves.toBe('agent');
    await expect(assertLegacyTopic(db, topicId)).resolves.toBeUndefined();
    expect(await metadataOf()).toEqual({});
    expect(counted.fallbacks).toEqual([]);
  });

  it('says to a caller of the API that the conversation cannot go on there, not to update an app', async () => {
    await seed({ harness: 'go-v1' });
    const error = await assertLegacyTopic(db, topicId).catch((thrown) => thrown);
    expect(error.message).toContain('This API cannot continue a conversation');
    expect(error.message).not.toMatch(/update the app|refresh/i);
  });

  it('is always one of an external agent, whose topic keeps its engine', async () => {
    await seed({ harness: 'go-v1', turnBranch: branch }, { model: 'codex' });
    await expect(begin()).resolves.toBe('agent');
    await expect(write()).resolves.toBeUndefined();
    expect(await metadataOf()).toMatchObject({ harness: 'go-v1', turnBranch: branch });
    expect(counted.fallbacks).toEqual([]);
  });
});

describe('a message a client writes itself', () => {
  it('begins a round in a topic of the Go engine, counted once', async () => {
    // Created ahead of the message, as older clients do.
    await seed({ harness: 'go-v1' });
    await expect(write({ role: 'user' })).resolves.toBeUndefined();
    await say();
    await expect(write({ role: 'assistant' })).resolves.toBeUndefined();
    expect(await metadataOf()).toEqual({ harness: 'go-v1' });
    expect(counted.fallbacks).toEqual(['client_run']);

    // An answer written again, after a round of the Go engine.
    await db
      .update(topics)
      .set({ metadata: { harness: 'go-v1', turnBranch: branch } as never })
      .where(eq(topics.id, topicId));
    for (const role of ['assistant', 'tool', 'assistant'])
      await expect(write({ role })).resolves.toBeUndefined();
    expect(await metadataOf()).toEqual({ harness: 'go-v1' });
    expect(counted.fallbacks).toEqual(['client_run', 'client_run']);
  });

  it('is taken in a topic that left it, along with the branches of its threads', async () => {
    await seed({ harness: 'legacy' });
    await say();
    const id = 'legacy-guard-thread';
    await db.insert(threads).values({
      id,
      metadata: { turnBranch: branch },
      topicId,
      type: 'standalone',
      userId,
    } as never);
    await expect(write({ threadId: id })).resolves.toBeUndefined();
    const [left] = await db.select().from(threads).where(eq(threads.id, id));
    expect(left.metadata).not.toHaveProperty('turnBranch');
  });
});

describe('a new topic', () => {
  const ids = { topicId: 't', userMessageId: 'm' };
  const handOver = { cause: { data: { agentId: 'a', ...ids } }, code: 'PRECONDITION_FAILED' };

  it('is named before the first insert when the agent changed its default', async () => {
    const getAgentToolPolicy = vi
      .fn()
      .mockResolvedValue({ chatConfig: { newTopicHarness: 'go-v1' } });
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).rejects.toMatchObject(
      handOver,
    );
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a')).rejects.toMatchObject(refused);
    getAgentToolPolicy.mockResolvedValue({});
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
  });

  it('reads no agent where the Go engine is not deployed', async () => {
    vi.unstubAllEnvs();
    const getAgentToolPolicy = vi.fn();
    await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
    expect(getAgentToolPolicy).not.toHaveBeenCalled();
  });

  it('lets an external agent write, whatever its default says', async () => {
    const chatConfig = { newTopicHarness: 'go-v1' };
    for (const agent of [
      { agencyConfig: { heterogeneousProvider: { type: 'claude-code' } }, chatConfig },
      { chatConfig, model: 'codex' },
    ]) {
      const getAgentToolPolicy = vi.fn().mockResolvedValue(agent);
      await expect(assertLegacyNewTopic({ getAgentToolPolicy }, 'a', ids)).resolves.toBeUndefined();
      expect(await legacyRunsAgent({ getAgentToolPolicy }, 'a')).toBe(true);
    }
    const getAgentToolPolicy = vi.fn().mockResolvedValue({ chatConfig, model: 'gpt-5' });
    expect(await legacyRunsAgent({ getAgentToolPolicy }, 'a')).toBe(false);
    expect(await legacyRunsAgent({ getAgentToolPolicy })).toBe(false);
  });
});
