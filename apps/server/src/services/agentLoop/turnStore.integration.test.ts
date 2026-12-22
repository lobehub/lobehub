import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import type { LoopViewSnapshot } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { requestTask } from '@/database/models/agentTurn/modelRequests';
import { releaseWait, waitRecord } from '@/database/models/agentTurn/waits';
import {
  agentLoopOutbox,
  agentOperations,
  agents,
  asyncTasks,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { RecoverySchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  AcquireRequestSchema,
  CommitRequestSchema,
  ModelResultSchema,
  RecoveryDeltaSchema,
  StreamModelRequestSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { finalizeAttempt } from './attempts';
import { parkedContext, recentAttempts } from './contextAttempts';
import { submitCommand } from './inbox';
import { drainOutbox } from './outbox';
import { parkedView, readParkedView } from './parkedView';
import { encode, loopState, sha256 } from './state';
import { withLockedTurn } from './transaction';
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
function commit(interrupted = false, seal?: { traceSealStatus: string; traceSeq: bigint }) {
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
  if (seal) Object.assign(result, seal);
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

afterEach(async () => {
  await db.delete(agentLoopOutbox).where(eq(agentLoopOutbox.turnId, 'turn'));
  await db.delete(agentOperations).where(eq(agentOperations.id, 'turn'));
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
  const stop = (actor = 'user') =>
    withLockedTurn(db, deployment, 'turn', (turn) =>
      submitCommand(turn, { kind: 'stop', commandId: 'stop:turn' }, actor),
    );
  it('keeps a live pre-upgrade attempt on its original generation and cursor', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    // Only a first-generation worker has an implicit epoch/revision.
    const oldState = { ...loopState(await operation(), 'loop-test') };
    delete oldState.epoch;
    delete oldState.historyRev;
    await db
      .update(agentOperations)
      .set({ metadata: { loop: oldState } })
      .where(eq(agentOperations.id, 'turn'));
    await expect(stop('other')).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await stop()).toMatchObject({ eventId: 'turn:stop:one', result: { acceptedSeq: 1 } });
    expect((await stop()).result.duplicate).toBe(true);
    expect(await store.commit(commit())).toMatchObject({
      finalEventId: 'turn:2',
      committedRevision: 2n,
    });
    await store.commit(commit());
    expect(await operation()).toMatchObject({ status: 'interrupted', totalTokens: 3, llmCalls: 1 });
    const [event] = await db
      .select({ ackAt: agentLoopOutbox.ackAt })
      .from(agentLoopOutbox)
      .where(eq(agentLoopOutbox.eventId, 'turn:stop:one'));
    expect(event.ackAt).not.toBeNull();
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])('fences an old stop before dispatch, claimed=%s', async (claimed) => {
    if (claimed) await store.acquire(acquire);
    await stop();
    if (claimed) await store.commit(commit(true));
    await store.settle('turn');
    expect(await operation()).toMatchObject({ status: 'interrupted', llmCalls: 0, stepCount: 0 });
    expect((await store.acquire(acquire)).settled).toBe(true);
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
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

  it.each([
    ['full', 'done', 2, 1, 'done'],
    ['full', 'error', 2, 1, undefined],
    ['full', 'arbitrary', 2, 1, undefined],
    ['full', '', 2, 1, undefined],
    ['full', 'done', 1, 2, undefined],
    ['full', 'done', 0, 0, undefined],
    ['off', 'done', 2, 1, undefined],
  ] as const)(
    'binds only a valid seal to Commit (%s, %s, %i after %i)',
    async (tracePolicy, traceSealStatus, end, prior, expected) => {
      const { metadata } = await operation();
      const state = loopState({ metadata }, 'loop-test')!;
      await db
        .update(agentOperations)
        .set({
          metadata: { loop: { ...state, tracePolicy, traceSeq: prior } },
        })
        .where(eq(agentOperations.id, 'turn'));
      await store.acquire(acquire);
      await store.dispatch(dispatch);
      const req = commit(false, { traceSealStatus, traceSeq: BigInt(end) });
      const receipt = await store.commit(req);
      expect(await store.commit(req)).toEqual(receipt);
      const row = await operation();
      expect(row.status).toBe('done');
      expect(loopState(row, 'loop-test')?.traceSealStatus).toBe(expected);
      await expect(
        store.commit(commit(false, { traceSealStatus: 'invalid', traceSeq: BigInt(end) })),
      ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    },
  );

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

  it.skipIf(process.env.TEST_SERVER_DB !== '1')(
    'settles against a frozen receipt without holding the operation across databases',
    async () => {
      await store.acquire(acquire);
      await store.dispatch(dispatch);
      vi.mocked(settleAgentRunFee).mockImplementationOnce(async () => {
        // A quota transaction can already own the Cloud hold and must be able
        // to lock this operation to decide whether a stop still applies.
        const [source] = await db
          .select()
          .from(agentOperations)
          .where(eq(agentOperations.id, 'turn'))
          .for('update', { noWait: true });
        expect(loopState(source, 'loop-test')).toMatchObject({ pending: true, phase: 'committed' });
      });
      await store.commit(commit());
      expect(loopState(await operation(), 'loop-test')).toMatchObject({ pending: false });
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
    // The outbox defaults and retry leases use the database clock. Simulate
    // a recovering host behind that clock, without moving the actual leases.
    // PGlite uses the same JS Date as the caller, so exercising this skew
    // requires the server-backed database with its own independent clock.
    if (process.env.TEST_SERVER_DB === '1') {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() - 60_000);
    }
    try {
      await drainOutbox(db, deployment);
    } finally {
      if (vi.isFakeTimers()) vi.useRealTimers();
    }
    expect(loopState(await operation(), 'loop-test')).toMatchObject({ pending: false });
    expect(settleAgentRunFee).toHaveBeenCalledTimes(2);
  });
});

describe('parked view recovery', () => {
  const delta = create(RecoveryDeltaSchema, {
    contextJson: JSON.stringify({
      attemptId: 'last',
      disposition: 'sent',
      model: 'model',
      provider: 'provider',
      input: 10,
      window: 50,
      reserved: 10,
      remaining: 30,
      estimated: false,
      sections: [],
      secret: 'not public',
    }),
    viewSeq: 9n,
    publicViewSeq: 2n,
    runs: [
      { attemptId: 'first', response: { content: 'previous' } },
      { attemptId: 'last', response: { content: 'private draft' } },
    ],
  });
  const read = (scope: string) =>
    withLockedTurn(db, deployment, 'turn', async (turn) => {
      const base: LoopViewSnapshot = {
        epoch: turn.state.epoch,
        generation: turn.state.generation,
        historyRev: turn.state.historyRev,
        messageId: 'reply',
        operationId: 'turn',
        pendingActions: [],
        scope,
        status: 'parked',
        text: '',
        turnId: 'turn',
        viewSeq: 0,
      };
      return readParkedView(turn, base);
    });

  async function insert(legacy: boolean) {
    const state = loopState(await operation(), 'loop-test')!;
    const checkpoint = toBinary(
      RecoveryDeltaSchema,
      create(RecoveryDeltaSchema, {
        ...delta,
        historyRev: BigInt(state.historyRev),
      }),
    );
    await db.insert(asyncTasks).values(
      waitRecord(
        { userId: 'user' },
        {
          deadline: new Date(Date.now() + 60_000),
          deploymentId: state.deploymentId,
          digest: 'park',
          epoch: state.epoch,
          parkId: 'park',
          parkedView: legacy ? null : parkedView(delta),
          recovery: legacy
            ? encode(
                RecoverySchema,
                create(RecoverySchema, {
                  checkpoint,
                  digest: Buffer.from(sha256(checkpoint), 'hex'),
                }),
              )
            : 'intentionally not a recovery record',
          seenSeq: state.acceptedSeq,
          turnId: 'turn',
          waitFor: ['pending'],
        },
      ),
    );
  }

  it('uses only the stored projection and isolates the public cursor', async () => {
    await insert(false);
    await expect(read('owner')).resolves.toMatchObject({
      attemptId: 'last',
      text: 'private draft',
      viewSeq: 10,
    });
    const summary = await withLockedTurn(db, deployment, 'turn', parkedContext);
    expect(summary).toMatchObject({ attemptId: 'last', input: 10 });
    expect(summary).not.toHaveProperty('secret');
    const publicView = await read('workspace');
    expect(publicView).toMatchObject({ text: '', viewSeq: 3 });
    expect(publicView).not.toHaveProperty('attemptId');
    expect(publicView).not.toHaveProperty('context');
    await releaseWait(db, 'turn');
    await expect(read('owner')).rejects.toMatchObject({ code: Code.Aborted });
    await expect(read('workspace')).rejects.toMatchObject({ code: Code.Aborted });
  });

  it('decodes a pre-projection wait only for its owner', async () => {
    await insert(true);
    await expect(read('workspace')).resolves.toMatchObject({ text: '', viewSeq: 0 });
    await expect(read('owner')).resolves.toMatchObject({
      attemptId: 'last',
      text: 'private draft',
      viewSeq: 10,
    });
  });

  it.each(['viewSeq', 'publicViewSeq'])('rejects an unsafe %s for the final frame', (key) => {
    expect(() => parkedView({ ...delta, [key]: BigInt(Number.MAX_SAFE_INTEGER) })).toThrow(
      'Invalid turn request',
    );
  });
});

describe('context attempt history', () => {
  const read = () => withLockedTurn(db, deployment, 'turn', recentAttempts);
  const row = (n: number) => ({
    turnId: 'turn',
    attemptId: 'try-' + n,
    requestKey: 'request-' + n,
    digest: 'private digest',
    epoch: 1,
    iterationNo: 1,
    model: 'model',
    provider: 'provider',
    createdAt: new Date(10_000 + n),
    status: 'dispatched' as const,
  });
  it('keeps a refusal, partial response, missing output and a later reservation separate', async () => {
    await db
      .insert(asyncTasks)
      .values(
        [row(1), row(2), { ...row(3), iterationNo: 2 }, { ...row(4), iterationNo: 2 }].map(
          (value) => requestTask({ userId: 'user' }, value),
        ),
      );
    const req = (n: number) =>
      create(StreamModelRequestSchema, { ...dispatch, attemptId: 'try-' + n });
    await finalizeAttempt(db, req(1), 'failed', undefined, undefined, undefined, 'rejected');
    await finalizeAttempt(
      db,
      req(2),
      'completed',
      create(TokenUsageSchema, {
        inputTokens: 900n,
        cacheRead: 501n,
        totalTokens: 1000n,
        outputTokens: 100n,
      }),
      'private upstream',
      { providerSentAtMs: 1234 },
      'sent',
    );
    await finalizeAttempt(
      db,
      req(3),
      'unknown',
      create(TokenUsageSchema, {
        totalTokens: 73n,
      }),
      undefined,
      undefined,
      'unknown',
    );
    const { attempts, moreAttempts } = await read();
    expect(moreAttempts).toBe(false);
    expect(attempts).toMatchObject([
      { iterationNo: 1, attemptNo: 1, status: 'rejected' },
      {
        iterationNo: 1,
        attemptNo: 2,
        status: 'completed',
        input: 900,
        cached: 501,
        output: 100,
        total: 1000,
        sentAtMs: 1234,
      },
      { iterationNo: 2, attemptNo: 1, status: 'unknown', total: 73 },
      { iterationNo: 2, attemptNo: 2, status: 'reserved' },
    ]);
    expect(attempts[2].input).toBeUndefined();
    expect(attempts[2].output).toBeUndefined();
    expect(JSON.stringify(attempts)).not.toMatch(/private|request-/);
  });
  it('numbers attempts before clipping the window and preserves genuine zeros', async () => {
    await db.insert(asyncTasks).values(
      Array.from({ length: 12 }, (_, n) =>
        requestTask(
          { userId: 'user' },
          {
            ...row(n + 1),
            usage: { totalInputTokens: 0 },
            status: 'failed' as const,
            disposition: 'not_sent' as const,
          },
        ),
      ),
    );
    const { attempts, moreAttempts } = await read();
    expect(moreAttempts).toBe(true);
    expect(attempts).toHaveLength(8);
    expect(attempts[0]).toMatchObject({ attemptNo: 5, input: 0, status: 'not_sent' });
    expect(attempts.at(-1)).toMatchObject({ attemptNo: 12 });
  });
});
