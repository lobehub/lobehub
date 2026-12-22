import './runtime.testHelper';

import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { redisService } from '@/server/services/redis';

import { type QueuedFollowUp, startQueuedFollowUp } from '../aiAgent/steerQueue';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

// The Redis client snapshots its config on import. Only use the disposable
// instance selected for this test, never a developer's configured database.
vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', `loop-legacy-queue-${crypto.randomUUID()}`);
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-legacy-queue-owner',
  agentId = 'loop-legacy-queue-agent';
const topicId = 'tpc_loop_queued',
  userMessageId = 'msg_loop_queued_user',
  assistantMessageId = 'msg_loop_queued_reply';
const scope = { userId, topicId, threadId: null };
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  userMessageId,
  assistantMessageId,
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const queued = {
  queuedSuccessor: true,
  legacySteerDelivery: true as const,
  queuedEntryIds: ['queued-send'],
  interactiveStart: false,
  commandId: undefined,
  clientCapabilities: undefined,
  appContext: { topicId },
  clientIds: { userMessageId, assistantMessageId },
};
const bind = () =>
  db.insert(topics).values({ id: topicId, userId, agentId, metadata: { harness: 'go-v1' } });
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, systemRole: 'role', chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
it('admits the authorized old batch once on the upgraded topic without trusting a supplied command', async () => {
  await bind();
  await expect(send({ ...queued, queuedSuccessor: false })).rejects.toThrow();
  await expect(send({ ...queued, interactiveStart: true })).rejects.toThrow();
  const { turnId, dispatch, commit } = await fixture(false, queued);
  await expect(send({ ...queued, commandId: 'spoof' })).resolves.toMatchObject({
    operationId: turnId,
    engine: 'go-v1',
  });
  await expect(send({ ...queued, prompt: 'conflict' })).rejects.toThrow();
  await dispatch();
  await commit(1n);
  await commit(1n);
  const rows = await db
    .select({ role: messages.role, metadata: messages.metadata })
    .from(messages)
    .where(eq(messages.topicId, topicId));
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.role === 'user')?.metadata).toMatchObject({
    loopLink: { queuedEntryIds: ['queued-send'] },
  });
});
it('keeps non-superseding CLI delivery distinct from an internal Redis migration', async () => {
  await bind();
  const options = {
    trigger: RequestTrigger.Cli,
    queuedSuccessor: true,
    interactiveStart: false,
    appContext: { topicId },
    clientIds: { userMessageId, assistantMessageId },
  };
  await expect(
    send({ ...options, commandId: undefined, clientCapabilities: undefined }),
  ).rejects.toThrow();
  const { dispatch, commit } = await fixture(false, options);
  await dispatch();
  await commit(1n);
  const [message] = await db
    .select({ metadata: messages.metadata })
    .from(messages)
    .where(eq(messages.id, userMessageId));
  expect(message.metadata).not.toHaveProperty('loopLink.queuedEntryIds');
});
it.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
  'drains consecutive old Queue entries through the composer and persists a distinct Go turn for each',
  async () => {
    await bind();
    const queue = redisService.steerQueue;
    const run = vi.fn(send);
    const ctx = {
      userId,
      db,
      aiAgentService: { execAgent: run, interruptTask: vi.fn(), isOperationInterrupted: vi.fn() },
    };
    for (const [i, id] of ['a', 'b'].entries()) {
      const entry: QueuedFollowUp = {
        userId,
        createdAt: Date.now() + i,
        followUpMode: 'queue',
        id,
        request: {
          agentId,
          appContext: { topicId },
          prompt: id,
          clientIds: {
            userMessageId: 'msg_queued_' + id,
            assistantMessageId: 'msg_queued_reply_' + id,
          },
        },
      };
      await queue.append(scope, entry, 'op_legacy');
    }
    const first = await startQueuedFollowUp(ctx, { scope, operationId: 'op_legacy' });
    expect(first?.operationId).toMatch(/^op_go_/);
    expect((await queue.list(scope)).map((e) => e.id)).toEqual(['b']);
    const { dispatch, commit } = await fixture(false, run.mock.calls[0][0]);
    await dispatch();
    await commit(1n);
    await startQueuedFollowUp(ctx, { operationId: first!.operationId, scope });
    expect(await queue.list(scope)).toEqual([]);
    const rows = await db
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(eq(agentOperations.topicId, topicId));
    expect(rows).toHaveLength(2);
    expect(rows.every(({ id }) => id.startsWith('op_go_'))).toBe(true);
    const history = await db
      .select({ id: messages.id, parent: messages.parentId })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(history).toHaveLength(4);
    expect(history.find(({ id }) => id === 'msg_queued_b')?.parent).toBe('msg_queued_reply_a');
    expect(await queue.entryState(scope, 'a')).toBe('taken');
    expect(await queue.entryState(scope, 'b')).toBe('taken');
  },
);
