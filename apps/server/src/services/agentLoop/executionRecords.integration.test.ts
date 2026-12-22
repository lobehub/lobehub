import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { TokenUsageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { finalizeAttempt } from './attempts';
import { records } from './execution';
import { confirmGrants } from './execution/authorization';
import { acknowledgeBatch, readDelegated } from './execution/delegate';
import { completeRequest, modelRequests } from './execution/modelRequests';
import { readWait, releaseWait, waitDigest, waitRecord } from './execution/waits';
import { hostTurnId } from './identity';
import { appendCommand } from './inbox';
import { readCommands, withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, testClaim, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const agentId = 'loop-records-agent';
const userId = 'loop-records-user';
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
const topicId = 'tpc_loop_records';
const userMessageId = 'msg_loop_records_user';
const reply = 'msg_loop_records_reply';
const send = createAdmissionFixture(db, deployment, userId, agentId, topicId, userMessageId, reply);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('turn inputs and grants', () => {
  it('reserves the original command once within scope and pages only its ordered events', async () => {
    expect(hostTurnId({ userId }, 'command')).not.toEqual(
      hostTurnId({ userId: 'another' }, 'command'),
    );
    await expect(send({ commandId: 'x'.repeat(513) })).rejects.toThrow();
    const { turnId } = await fixture();
    expect((await send()).operationId).toBe(turnId);
    await expect(send({ prompt: 'reused with different content' })).rejects.toThrow();
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const follow = (seq: number, digest = 'd' + seq) =>
        appendCommand(
          turn,
          create(CommandSchema, { actorId: userId, commandId: 'follow-' + seq, kind: 'followUps' }),
          digest,
        );
      for (let i = 2; i <= 66; i++) await follow(i);
      expect((await follow(2)).result).toMatchObject({ duplicate: true, acceptedSeq: 2, turnId });
      await expect(follow(2, 'changed')).rejects.toThrow();
      const window = await readCommands(turn, 1n);
      expect(window.map((command) => command.seq)).toEqual(
        Array.from({ length: 65 }, (_, i) => BigInt(i + 2)),
      );
      expect(await readCommands(turn, 65n)).toEqual(window.slice(-1));
      expect(await readCommands(turn, 66n)).toEqual([]);
      await expect(readCommands(turn, BigInt(Number.MAX_SAFE_INTEGER) + 1n)).rejects.toThrow();
    });
    expect(await records(db, 'other').list('command')).toEqual([]);
    expect(
      await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.userId, userId)),
    ).toEqual([{ id: turnId }]);
  });
  it('binds a grant to an existing operation and rejects conflicting revisions', async () => {
    const { turnId } = await fixture();
    const value = {
      anchor: 1,
      revision: 'r1',
      policyVersion: 'p1',
      changes: [{ source: 'tool', op: 'add', key: 'skill', version: 'v1' } as const],
    };
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      await expect(confirmGrants(turn.db, 'missing', value)).rejects.toThrow('outside turn scope');
      await confirmGrants(turn.db, turnId, value);
      await confirmGrants(turn.db, turnId, value);
      await expect(confirmGrants(turn.db, turnId, { ...value, changes: [] })).rejects.toThrow(
        'revision conflict',
      );
    });
    expect((await records(db, turnId).list('grant')).map((v) => v.data)).toContainEqual(value);
  });
  it('reconciles overlapping device batches by event identity within the original turn', async () => {
    const { turnId } = await fixture();
    const events = [1, 2, 3].map((sourceSeq) => ({
      sourceSeq,
      eventKey: 'e' + sourceSeq,
      digest: 'd' + sourceSeq,
    }));
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      await acknowledgeBatch(turn.db, turn.row, events.slice(0, 2));
      expect(await readDelegated(turn.db, turnId, events.slice(1))).toEqual([
        { seq: 2, key: 'e2', digest: 'd2' },
      ]);
      await acknowledgeBatch(turn.db, turn.row, events.slice(1));
      await expect(
        acknowledgeBatch(turn.db, turn.row, [{ ...events[1], digest: 'foreign' }]),
      ).rejects.toThrow('identity conflict');
    });
    expect(await readDelegated(db, turnId, events)).toHaveLength(3);
    expect(await readDelegated(db, 'other', events)).toEqual([]);
  });
});
const done = {
  status: 'completed' as const,
  disposition: 'sent' as const,
  usage: { totalInputTokens: 7, totalOutputTokens: 4, totalTokens: 11, cost: 0.5 },
  upstreamId: 'request-p',
};
describe('one model request per provider attempt', () => {
  it('counts only the first receipt per immutable attempt', async () => {
    const { turnId, request } = await fixture();
    await store.dispatch(request);
    const evidence = records(db, turnId);
    expect((await evidence.get('attempt', request.requestKey))?.data).toBe(request.attemptId);
    expect(await records(db, 'another').get('attempt', request.requestKey)).toBeUndefined();
    await expect(store.dispatch({ ...request, attemptId: 'second' })).rejects.toThrow();
    await expect(store.dispatch({ ...request, requestKey: 'second' })).rejects.toThrow();
    await completeRequest(db, { ...request, epoch: 2n }, done);
    await completeRequest(db, { ...request, requestKey: 'foreign' }, done);
    expect((await modelRequests(db, turnId))[0].status).toEqual('dispatched');
    await Promise.all([completeRequest(db, request, done), completeRequest(db, request, done)]);
    expect((await evidence.get('context', 'usage'))?.data).toEqual({
      calls: 1,
      input: 7,
      output: 4,
      tokens: 11,
      cost: 0.5,
    });
    expect(await modelRequests(db, turnId)).toMatchObject([done]);
    const second = { ...request, attemptId: 'second', requestKey: 'request-2', iterationNo: 2 };
    await store.dispatch(second);
    await completeRequest(db, second, done);
    expect((await evidence.get<{ calls: number }>('context', 'usage'))?.data.calls).toBe(2);
  });
  it('retains a delayed receipt without granting its old epoch permission to move the head', async () => {
    const { request, turnId } = await fixture();
    await store.dispatch(request);
    const original = await records(db, turnId).get('head', 'state');
    testClaim(turnId, 2n);
    expect(await completeRequest(db, request, done)).toBe(true);
    expect(await modelRequests(db, turnId)).toMatchObject([done]);
    expect(await records(db, turnId).get('head', 'state')).toEqual(original);
    await expect(
      records(db, turnId, 1n).write('head', 'state', {}, original!.version),
    ).rejects.toThrow('STALE_EPOCH');
    const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
    expect(op.totalTokens ?? 0).toBe(0);
  });
  it('keeps the wait boundary through a wake and discards its payload after finalization', async () => {
    const { turnId } = await fixture();
    const wait = {
      turnId,
      deploymentId: deployment.LOOP_DEPLOYMENT_ID,
      epoch: 1,
      seenSeq: 1,
      deadline: new Date(),
      parkId: 'park1',
      digest: 'digest',
      waitFor: ['answer'],
      parkedView: { attemptId: 'first', text: 'answer', publicSeq: 3, viewSeq: 2 },
    };
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const inner = turn.db;
      await waitRecord(inner, wait);
      await releaseWait(inner, turnId);
      expect(await readWait(inner, turnId)).toMatchObject({
        active: false,
        parkedView: wait.parkedView,
      });
      await releaseWait(inner, turnId, true);
      expect(await readWait(inner, turnId)).toBeUndefined();
      expect(await waitDigest(inner, turnId, wait.parkId)).toBe(wait.digest);
      expect(await records(inner, turnId).get('wait', 'last')).toBeUndefined();
    });
  });
  it('reconciles later usage for the adopted attempt and every completed parent exactly once', async () => {
    const { turnId, request, dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n);
    const read = async (id: string) =>
      (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0];
    const committed = await read(turnId);
    expect(committed.totalTokens).toBe(5);
    const ancestor = {
      userId,
      topicId,
      usage: committed.usage,
      cost: committed.cost,
      metadata: committed.metadata,
      status: 'done' as const,
      completedAt: new Date(),
    };
    await db.insert(agentOperations).values({ ...ancestor, id: 'grandparent' });
    await db
      .insert(agentOperations)
      .values({ ...ancestor, id: 'parent', parentOperationId: 'grandparent' });
    await db
      .update(agentOperations)
      .set({ parentOperationId: 'parent' })
      .where(eq(agentOperations.id, turnId));
    const adjust = (
      evidenceVersion: bigint,
      inputTokens: bigint,
      requestKey = request.requestKey,
    ) =>
      finalizeAttempt(
        db,
        { ...request, requestKey },
        'completed',
        create(TokenUsageSchema, {
          inputTokens,
          outputTokens: 4n,
          totalTokens: inputTokens + 4n,
          evidenceVersion,
          usageJson: JSON.stringify({ cost: 0.5 }),
        }),
      );
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('lost SQL connection'));
    await expect(adjust(2n, 7n)).rejects.toThrow('lost SQL connection');
    expect((await read(turnId)).totalTokens).toBe(5);
    // A conflicting duplicate cannot replace the accepted evidence, but it
    // can complete the interrupted business write from that evidence.
    await adjust(2n, 99n);
    await adjust(1n, 44n);
    await adjust(2n, 99n);
    await adjust(3n, 99n, 'foreign');
    await adjust(3n, 99n, '');
    expect(await read(turnId)).toMatchObject({
      llmCalls: 1,
      totalTokens: 11,
      totalInputTokens: 7,
      totalOutputTokens: 4,
    });
    expect(Number((await read(turnId)).totalCost)).toBeCloseTo(0.5);
    expect((await read('parent')).totalTokens).toBe(16);
    expect((await read('grandparent')).totalTokens).toBe(21);
    const [answer] = await db.select().from(messages).where(eq(messages.id, reply));
    expect(answer.usage).toMatchObject({
      totalTokens: 11,
      totalInputTokens: 7,
      totalOutputTokens: 4,
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.usage).toMatchObject({ llm: { tokens: { total: 11 } } });
  });
});
