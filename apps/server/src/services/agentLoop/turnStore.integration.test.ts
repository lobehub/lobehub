import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  AcquireRequestSchema,
  CommitRequestSchema,
  ModelResultSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { claimBatch, drainOutbox } from './outbox';
import { loopState, sha256 } from './state';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({ releaseAgentRunSlot: vi.fn() }));
vi.mock('@/business/server/agent-run/runFee', () => ({ settleAgentRunFee: vi.fn() }));

const db = await getTestDB();
const deployment: LoopDeployment = {
  LOOP_DEPLOYMENT_ID: 'loop-test',
  LOOP_ENABLED_AGENTS: ['agent'],
  LOOP_ENABLED_USERS: ['user'],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const operation = async () =>
  (await db.select().from(agentOperations).where(eq(agentOperations.id, 'turn')))[0];
const acquire = create(AcquireRequestSchema, {
  claimId: 'one',
  generation: 1n,
  turnId: 'turn',
  workerId: 'worker',
});
const dispatch = create(StreamModelRequestSchema, {
  attemptId: 'attempt-one',
  epoch: 1n,
  messages: [
    { role: 'user', content: 'question' },
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'more' },
  ],
  model: 'model',
  provider: 'provider',
  systemRole: 'role',
  turnId: 'turn',
});
function commit(interrupted = false) {
  const result = create(
    ModelResultSchema,
    interrupted
      ? {
          attemptId: 'attempt-one',
          errorMessage: 'Provider result unavailable after worker restart',
          finishReason: 'interrupted',
        }
      : {
          attemptId: 'attempt-one',
          finishReason: 'stop',
          outputText: 'final',
          reasoning: 'reason',
          usage: {
            inputTokens: 0n,
            outputTokens: 3n,
            totalTokens: 3n,
            usageJson: '{"cost":0.001,"secret":"redacted"}',
          },
        },
  );
  return create(CommitRequestSchema, {
    commitId: 'commit',
    delta: { case: 'result', value: result },
    digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
    epoch: 1n,
    historyRev: 1n,
    seenSeq: 1n,
    turnId: 'turn',
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  await db.insert(users).values({ id: 'user' });
  await db.insert(agents).values({ id: 'agent', userId: 'user' });
  await db.insert(topics).values({
    agentId: 'agent',
    id: 'topic',
    metadata: {
      harness: 'go-v1',
      runningOperation: { assistantMessageId: 'reply', engine: 'go-v1', operationId: 'turn' },
    },
    status: 'running',
    userId: 'user',
  });
  const base = { agentId: 'agent', topicId: 'topic', userId: 'user' };
  await db.insert(messages).values([
    { ...base, id: 'q', role: 'user', content: 'question' },
    { ...base, id: 'a', role: 'assistant', parentId: 'q', content: 'answer' },
    { ...base, id: 'sibling', role: 'assistant', parentId: 'q', content: 'different branch' },
    { ...base, id: 'prompt', role: 'user', parentId: 'a', content: 'more' },
    { ...base, id: 'reply', role: 'assistant', parentId: 'prompt', content: '...' },
  ]);
  await db.insert(agentOperations).values({
    ...base,
    appContext: { sourceMessageId: 'prompt' },
    id: 'turn',
    model: 'model',
    provider: 'provider',
    status: 'idle',
    metadata: {
      loop: {
        assistantMessageId: 'reply',
        commandDigest: 'command',
        deploymentId: 'loop-test',
        pending: true,
        phase: 'queued',
        systemRole: 'role',
      },
    },
  });
});

const retryIds = Array.from({ length: 32 }, (_, i) => 'stale-' + i);
afterEach(async () => {
  await db.delete(agentOperations).where(inArray(agentOperations.id, ['turn', ...retryIds]));
  await db.delete(users).where(eq(users.id, 'user'));
});

describe('durable single-model turn', () => {
  it.each([0, 1, 2])(
    'retains the current prompt in addition to %i prior messages',
    async (historyCount) => {
      const { metadata } = await operation();
      const state = loopState({ metadata }, 'loop-test')!;
      await db
        .update(agentOperations)
        .set({ metadata: { ...metadata, loop: { ...state, historyCount } } })
        .where(eq(agentOperations.id, 'turn'));
      const result = await store.acquire(acquire);
      expect(result.messages.map((m) => m.content)).toEqual(
        ['question', 'answer', 'more'].slice(-1 - historyCount),
      );
    },
  );

  it.each([false, true])(
    'settles an authorized pre-dispatch stop once (claimed = %s)',
    async (claimed) => {
      if (claimed) await store.acquire(acquire);
      await expect(store.stop('turn', 'foreign')).rejects.toMatchObject({
        code: Code.FailedPrecondition,
      });
      await expect(store.stop('turn', 'user', 'wrong')).rejects.toMatchObject({
        code: Code.FailedPrecondition,
      });
      expect(await store.stop('turn', 'user', 'topic')).toBeUndefined();
      await store.stop('turn', 'user');
      if (claimed) await store.commit(commit(true));
      expect((await store.acquire(acquire)).settled).toBe(true);
      await expect(store.dispatch(dispatch)).rejects.toMatchObject({ code: Code.AlreadyExists });
      expect(await operation()).toMatchObject({ status: 'interrupted', llmCalls: 0, stepCount: 0 });
      expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
      expect(settleAgentRunFee).toHaveBeenCalledTimes(1);
    },
  );
  it('retains provider usage even if a completion races a durable stop', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    expect(await store.stop('turn', 'user')).toBe('one');
    expect(await store.stop('turn', 'user')).toBe('one');
    expect(loopState(await operation(), 'loop-test')).toMatchObject({
      stopRequested: true,
      pending: true,
    });
    await store.commit(commit());
    await store.commit(commit());
    expect(await operation()).toMatchObject({ status: 'interrupted', llmCalls: 1, totalTokens: 3 });
    expect(loopState(await operation(), 'loop-test')).toMatchObject({
      finishReason: 'stopped',
      pending: false,
    });
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
  });
  it('advances beyond 32 unclaimable rows and never extends their expiry age', async () => {
    const now = Date.now();
    const old = new Date(now - 125000);
    const { metadata } = await operation();
    await db.insert(agentOperations).values(
      retryIds.map((id) => ({
        id,
        metadata,
        userId: 'user',
        status: 'idle' as const,
        updatedAt: old,
      })),
    );
    await db
      .update(agentOperations)
      .set({ updatedAt: new Date(now - 60000) })
      .where(eq(agentOperations.id, 'turn'));
    const first = await claimBatch(db, deployment, now);
    expect(first).toHaveLength(32);
    expect(first.every((item) => item.id.startsWith('stale-'))).toBe(true);
    const second = await claimBatch(db, deployment, now + 16000);
    expect(second[0].id).toBe('turn');
    expect(second[1].updatedAt.getTime()).toBe(old.getTime());
    expect((await claimBatch(db, deployment, now + 16000)).map((r) => r.id)).toHaveLength(1);
  });

  it('fences ownership, the selected branch, and duplicate dispatch before any provider call', async () => {
    const other = new TurnStore(db, { ...deployment, LOOP_DEPLOYMENT_ID: 'other' });
    await expect(other.acquire(acquire)).rejects.toMatchObject({ code: Code.NotFound });
    await expect(store.acquire({ ...acquire, generation: 2n })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    const first = await store.acquire(acquire);
    expect(first.messages).toEqual(dispatch.messages);
    expect(await store.acquire(acquire)).toEqual(first);
    await expect(store.acquire({ ...acquire, workerId: 'another' })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    await expect(store.dispatch({ ...dispatch, systemRole: 'tampered' })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    await expect(store.commit(commit())).rejects.toMatchObject({ code: Code.FailedPrecondition });
    const outcomes = await Promise.allSettled([store.dispatch(dispatch), store.dispatch(dispatch)]);
    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes).toContainEqual(
      expect.objectContaining({ reason: expect.objectContaining({ code: Code.AlreadyExists }) }),
    );
  });

  it('persists exactly one answer, usage and receipt, even after a lost Commit response', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    await expect(store.commit({ ...commit(), digest: new Uint8Array(32) })).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
    await expect(store.commit({ ...commit(), epoch: 2n })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    const receipt = await store.commit(commit());
    expect(await store.commit(commit())).toEqual(receipt);
    await expect(store.commit(commit(true))).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    expect((await store.acquire(acquire)).settled).toBe(true);
    const row = await operation();
    expect(row).toMatchObject({
      status: 'done',
      totalCost: 0.001,
      totalInputTokens: 0,
      totalOutputTokens: 3,
      totalTokens: 3,
    });
    expect(row.usage).not.toHaveProperty('secret');
    expect(loopState(row, 'loop-test')).toMatchObject({ pending: false, phase: 'committed' });
    const [reply] = await db.select().from(messages).where(eq(messages.id, 'reply'));
    expect(reply).toMatchObject({
      content: 'final',
      reasoning: { content: 'reason' },
      usage: { totalTokens: 3 },
    });
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'topic'));
    expect(topic.metadata).toMatchObject({
      harness: 'go-v1',
      lastSettledOperationId: 'turn',
      runningOperation: null,
    });
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(settleAgentRunFee).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'accepts the owner interruption after journaled dispatch (sent = %s)',
    async (sent) => {
      await store.acquire(acquire);
      if (sent) await store.dispatch(dispatch);
      await store.commit(commit(true));
      expect(loopState(await operation(), 'loop-test')).toMatchObject({
        needsReconciliation: sent,
        phase: 'committed',
      });
      await expect(store.dispatch(dispatch)).rejects.toMatchObject({ code: Code.AlreadyExists });
    },
  );

  it('recovers failed settlement without touching the provider or losing the answer', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    vi.mocked(settleAgentRunFee).mockRejectedValueOnce(new Error('temporary failure'));
    await expect(store.commit(commit())).rejects.toThrow('temporary failure');
    expect(loopState(await operation(), 'loop-test')).toMatchObject({
      pending: true,
      phase: 'committed',
    });
    await db
      .update(agentOperations)
      .set({ updatedAt: new Date(Date.now() - 60_000) })
      .where(eq(agentOperations.id, 'turn'));
    await drainOutbox(db, deployment);
    expect(loopState(await operation(), 'loop-test')).toMatchObject({ pending: false });
    expect(settleAgentRunFee).toHaveBeenCalledTimes(2);
  });
});
