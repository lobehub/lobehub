import './runtime.testHelper';

import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { redisService } from '@/server/services/redis';

import { resolveAgentSender } from '../aiAgent/agentSenderResolver';
import { type QueuedFollowUp, startQueuedFollowUp } from '../aiAgent/steerQueue';
import { connection } from './execution';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

// The Redis client snapshots its config on import. Only use the disposable
// instance selected for this test, never a developer's configured database.
vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', `loop-accept-queue-${crypto.randomUUID()}`);
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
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
const userId = 'loop-accept-queue-owner',
  agentId = 'loop-accept-queue-agent';
const topicId = 'tpc_accept_queued',
  userMessageId = 'msg_accept_queued_user',
  assistantMessageId = 'msg_accept_queued_reply';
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

const queue = redisService.steerQueue;
const run = vi.fn(send);
const drain = (operationId: string) =>
  startQueuedFollowUp(
    {
      db,
      userId,
      aiAgentService: { execAgent: run, interruptTask: vi.fn(), isOperationInterrupted: vi.fn() },
    },
    { scope, operationId },
  );
const entry = (
  id: string,
  prompt: string,
  agentSender?: QueuedFollowUp['agentSender'],
): QueuedFollowUp => ({
  id,
  followUpMode: 'queue',
  createdAt: Date.now(),
  agentSender,
  userId,
  request: {
    agentId,
    prompt,
    appContext: { topicId: scope.topicId },
    clientIds: { userMessageId: 'msg_next_' + id, assistantMessageId: 'msg_response_' + id },
  },
});

describe.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
  'queued turns against an isolated Redis queue',
  () => {
    beforeEach(async () => {
      vi.clearAllMocks();
      await db.insert(users).values({ id: userId });
      await db
        .insert(agents)
        .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      for (const pending of await queue.list(scope)) await queue.remove(scope, pending.id);

      await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    });
    it('freezes a verified relay while it is live, without putting the source id in worker commands', async () => {
      const sourceAgentId = 'agt_from';
      const sourceTopicId = 'tpc_from';
      const sourceOperationId = 'op_live_sender';
      await db.insert(agents).values({ id: sourceAgentId, userId, title: 'Sender' });
      await db.insert(topics).values({ id: sourceTopicId, userId, agentId: sourceAgentId });
      await db.insert(agentOperations).values({
        id: sourceOperationId,
        userId,
        agentId: sourceAgentId,
        topicId: sourceTopicId,
        status: 'idle',
      });
      const { turnId, dispatch, commit, command } = await fixture(false, {
        trigger: RequestTrigger.Cli,
        sourceOperationId,
      });
      const [first] = await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, userMessageId));
      expect(first.metadata?.agentSender).toMatchObject({ agentId: sourceAgentId, hop: 1 });

      const sender = await resolveAgentSender(
        { db, userId },
        { destinationAgentId: agentId, sourceOperationId },
      );
      expect(sender).toEqual(first.metadata?.agentSender);
      const queued = entry('relay', 'new input', sender);
      await dispatch();
      await queue.append(scope, queued, turnId);
      await command(queued.id, 'followUp');
      await db
        .update(agentOperations)
        .set({ status: 'done' })
        .where(eq(agentOperations.id, sourceOperationId));
      await command(queued.id, 'followUp');
      const state = await connection(db).dispatch.inspect({ turnId, afterSeq: 1n, limit: 64 });
      expect(state.commands).toMatchObject([{ kind: 'followUps', seq: 2n }]);
      expect(
        JSON.stringify(state.commands, (_key, value) =>
          typeof value === 'bigint' ? String(value) : value,
        ),
      ).not.toContain(sourceOperationId);
      await commit(2n);
      expect(await drain(turnId)).toMatchObject({ operationId: expect.stringMatching(/^op_go_/) });
      const [next] = await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, 'msg_next_relay'));
      expect(next.metadata?.agentSender).toEqual(sender);
    });
    it('hands a queued burst to one durable successor at a time even after a lost ACK', async () => {
      const { turnId, dispatch, commit, command } = await fixture();
      await dispatch();
      for (let i = 0; i < 20; i++) {
        const id = 'burst-' + i;
        expect(await queue.append(scope, entry(id, id), turnId)).toBe(i + 1);
        await command(id, 'followUp');
      }
      await commit(21n);
      const settle = queue.settle.bind(queue);
      let failed = false;
      vi.spyOn(queue, 'settle').mockImplementation(async (scope, drainId, ids) => {
        if (!ids?.length && !failed) {
          failed = true;
          throw new Error('Lost ACK');
        }
        return settle(scope, drainId, ids);
      });
      const first = await drain(turnId);
      expect(first?.operationId).toMatch(/^op_go_/);
      expect(failed).toBe(true);
      await drain(turnId);
      expect(run).toHaveBeenCalledTimes(1);
      expect((await queue.list(scope)).map((item) => item.id)).toEqual(
        Array.from({ length: 19 }, (_, i) => 'burst-' + (i + 1)),
      );
      const rows = await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.topicId, topicId));
      expect(rows).toHaveLength(2);
    });
    it('deduplicates follow-ups and admits one independent successor after the seal', async () => {
      const { turnId, dispatch, command, commit } = await fixture();
      await dispatch();
      const follow = entry('next', 'next');
      expect(await queue.append(scope, follow, turnId)).toBe(1);
      await command('next', 'followUp');
      expect(await queue.append(scope, follow, turnId)).toBe(1);
      await command('next', 'followUp');
      await commit(2n);
      const result = await drain(turnId);
      const nextId = result!.operationId;
      expect(nextId).not.toEqual(turnId);
      await drain(turnId);
      expect(await queue.entryState(scope, 'next')).toBe('taken');
      expect(run).toHaveBeenCalledTimes(1);
      expect(holdAgentRunFee).toHaveBeenCalledTimes(2);
      expect(acquireAgentRunSlot).toHaveBeenLastCalledWith(
        expect.objectContaining({ enforce: false, userId }),
      );
      const next = await store.acquire(acquireRequest(nextId, 2n));
      expect(next.originActionId).toBeUndefined();
      expect(
        next.messages
          .filter((message) => message.id.startsWith('msg_'))
          .map((message) => message.content.split('\n')[0]),
      ).toEqual(['user input', 'answer', 'next']);
      const [reply] = await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, next.assistantMessageId));
      expect(reply.metadata).toMatchObject({ operationId: nextId });
    });
  },
);
