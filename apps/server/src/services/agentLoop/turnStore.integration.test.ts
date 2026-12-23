import './runtime.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { LOADING_FLAT } from '@lobechat/const';
import type { LoopViewSnapshot } from '@lobechat/types';
import { eq } from 'drizzle-orm';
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
  RecoveryDeltaSchema,
  StreamModelRequestSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { finalizeAttempt } from './attempts';
import { parkedContext, recentAttempts } from './contextAttempts';
import { bindRuntime, connection, records } from './execution';
import { modelRequests, registerRequest } from './execution/modelRequests';
import { releaseWait, waitRecord } from './execution/waits';
import { submitCommand } from './inbox';
import { drainOutbox } from './outbox';
import { parkedView, readParkedView } from './parkedView';
import { type LoopState, loopState, sha256 } from './state';
import { archiveRoot } from './traceDestination';
import { withLockedTurn, writeState } from './transaction';
import { runtimeFixture, testClaim } from './turnFixture';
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
  epoch: 1n,
  claimId: 'one',
  generation: 1n,
  turnId: 'turn',
  workerId: 'worker',
});
const dispatch = create(StreamModelRequestSchema, {
  attemptId: 'attempt-one',
  epoch: 1n,
  messages: [
    { id: 'q', role: 'user', content: 'question' },
    { id: 'a', role: 'assistant', content: 'answer' },
    { id: 'prompt', role: 'user', content: 'more' },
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
  vi.clearAllMocks();
  bindRuntime(db, deployment);
  testClaim('turn', 1n, 'one', 'worker');
  await db.insert(users).values({ id: 'user' });
  await db.insert(agents).values({ id: 'agent', userId: 'user' });
  await db.insert(topics).values({
    agentId: 'agent',
    id: 'topic',
    metadata: {
      harness: 'go-v1',
      runningOperation: { assistantMessageId: 'reply-turn', engine: 'go-v1', operationId: 'turn' },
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
    { ...base, id: 'reply-turn', role: 'assistant', parentId: 'prompt', content: LOADING_FLAT },
  ]);
  await db.insert(agentOperations).values({
    ...base,
    appContext: { sourceMessageId: 'prompt' },
    id: 'turn',
    model: 'model',
    provider: 'provider',
    status: 'running',
    metadata: {
      loop: {
        assistantMessageId: 'reply-turn',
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
  await db.delete(agentOperations).where(eq(agentOperations.id, 'turn'));
  await db.delete(users).where(eq(users.id, 'user'));
});

const current = async () => (await records(db, 'turn', 1n).get<LoopState>('head', 'state'))?.data;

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
  it('keeps the original generation and applies a stop only after its cursor has been consumed', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    await expect(stop('other')).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect((await stop()).result.acceptedSeq).toBe(2);
    expect((await stop()).result.duplicate).toBe(true);
    await expect(store.commit(commit())).rejects.toMatchObject({ code: Code.Aborted });
    const terminal = { ...commit(), seenSeq: 2n };
    const receipt = await store.commit(terminal);
    expect(await store.commit(terminal)).toEqual(receipt);
    expect(await operation()).toMatchObject({ status: 'interrupted', totalTokens: 3, llmCalls: 1 });
    const [reply] = await db.select().from(messages).where(eq(messages.id, 'reply-turn'));
    expect(reply).toMatchObject({ content: 'final', metadata: { interruptedMidStream: true } });
    expect(releaseAgentRunSlot).toHaveBeenCalledTimes(1);
  });
  it('recovers a lost stop acknowledgement from the scheduler before any new dispatch', async () => {
    await store.acquire(acquire);
    const client = connection(db).dispatch;
    const append = client.append.bind(client);
    const lost = vi.spyOn(client, 'append').mockImplementationOnce(async (input) => {
      await append(input);
      throw new Error('lost reply');
    });
    try {
      await expect(stop()).rejects.toThrow('lost reply');
      await expect(store.dispatch(dispatch)).rejects.toThrow();
      expect((await stop()).result).toMatchObject({ duplicate: true, acceptedSeq: 2 });
      expect(runtimeFixture.commands.get('turn')?.size).toBe(1);
      await store.commit({ ...commit(true), seenSeq: 2n });
      expect((await operation()).status).toBe('interrupted');
    } finally {
      lost.mockRestore();
    }
  });
  it('fences a confirmed stop before any provider dispatch', async () => {
    await store.acquire(acquire);
    await stop();
    await expect(store.dispatch(dispatch)).rejects.toThrow();
    await store.commit({ ...commit(true), seenSeq: 2n });
    await store.settle('turn');
    expect(await operation()).toMatchObject({ status: 'interrupted', llmCalls: 0, stepCount: 0 });
    const [reply] = await db.select().from(messages).where(eq(messages.id, 'reply-turn'));
    expect(reply).toMatchObject({
      content: LOADING_FLAT,
      metadata: { interruptedMidStream: true },
    });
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

  it('commits without diagnostic payloads or a host-owned trace seal', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    const ack = await store.commit(commit());
    expect(JSON.parse(ack.summaryJson)).toMatchObject({ operationId: 'turn', totalTokens: 3 });
    const row = await operation();
    expect(row.metadata?.loop).not.toHaveProperty('traceSeq');
    expect(row.metadata).not.toHaveProperty('loopTrace');
    expect(row.traceS3Key).toBeNull();
    expect(runtimeFixture.attachSignals).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'stores only a tenant-bound first snapshot during terminal commit (bound=%s)',
    async (bound) => {
      await store.acquire(acquire);
      await store.dispatch(dispatch);
      const prefix = archiveRoot(JSON.stringify([null, 'user']), 'turn');
      await withLockedTurn(db, deployment, 'turn', (turn) =>
        writeState(turn, {
          ...turn.state,
          tracePolicy: 'full',
          traceRef: bound ? prefix : 'foreign/',
        }),
      );
      await store.commit(commit());
      expect((await operation()).traceS3Key).toBe(bound ? prefix + 'snapshot.json.zst' : null);
    },
  );
  it('persists exactly one answer, usage and receipt, even after a lost Commit response', async () => {
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    // A continuation reuses the stopped row. The final merge must clear the old flag.
    await db
      .update(messages)
      .set({ metadata: { interruptedMidStream: true } })
      .where(eq(messages.id, 'reply-turn'));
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
    const [reply] = await db.select().from(messages).where(eq(messages.id, 'reply-turn'));
    expect(reply).toMatchObject({
      content: 'final',
      metadata: { interruptedMidStream: false },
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

  describe('when PostgreSQL rolls a transaction back', () => {
    /** The connection is lost before COMMIT, after everything else succeeded. */
    const loseNextCommit = () => {
      const original = db.transaction.bind(db);
      return vi.spyOn(db, 'transaction').mockImplementationOnce(((
        work: Parameters<typeof original>[0],
      ) =>
        original(async (tx) => {
          await work(tx);
          throw new Error('connection lost');
        })) as typeof db.transaction);
    };

    it('saves the answer when the commit is repeated', async () => {
      await store.acquire(acquire);
      await store.dispatch(dispatch);
      const before = await current();
      loseNextCommit();
      await expect(store.commit(commit())).rejects.toThrow('connection lost');
      const [lost] = await db.select().from(messages).where(eq(messages.id, 'reply-turn'));
      expect(lost.content).toBe(LOADING_FLAT);
      await store.commit(commit());
      const [reply] = await db.select().from(messages).where(eq(messages.id, 'reply-turn'));
      expect(reply).toMatchObject({ content: 'final', reasoning: { content: 'reason' } });
      expect(before?.completedIteration).toBeUndefined();
      expect(loopState(await operation(), 'loop-test')).toMatchObject({ phase: 'committed' });
    });

    it('takes back every record the transaction wrote', async () => {
      await store.acquire(acquire);
      const store1 = records(db, 'turn', 1n);
      await store1.write('context', 'kept', 'old');
      const removed = await store1.write('context', 'removed', 'old');
      const before = await store.read('turn');
      const write = async (fail: boolean) =>
        withLockedTurn(db, deployment, 'turn', async (turn) => {
          await writeState(turn, { ...turn.state, tailMessageId: 'first' });
          await writeState(turn, { ...turn.state, tailMessageId: 'second' });
          const inner = records(turn.db, 'turn');
          await inner.replace('context', 'kept', 'new');
          await inner.write('context', 'added', 'new');
          await inner.remove(
            'context',
            'removed',
            (await inner.get('context', 'removed'))!.version,
          );
          if (fail) throw new Error('failed later');
        });
      await expect(write(true)).rejects.toThrow('failed later');
      // Nobody may act on it before the next owner of the lock removes it.
      expect((await store.read('turn')).state.tailMessageId).toBe(before.state.tailMessageId);
      await withLockedTurn(db, deployment, 'turn', async (turn) => {
        expect(turn.state).toEqual(before.state);
      });
      expect((await store1.get('context', 'kept'))?.data).toBe('old');
      expect(await store1.get('context', 'added')).toBeUndefined();
      const restored = await store1.get('context', 'removed');
      expect(restored?.data).toBe('old');
      expect(restored!.version).toBeGreaterThan(removed);

      await write(false);
      expect((await store.read('turn')).state.tailMessageId).toBe('second');
      await withLockedTurn(db, deployment, 'turn', async (turn) => {
        expect(turn.state.tailMessageId).toBe('second');
      });
      expect((await store1.get('context', 'kept'))?.data).toBe('new');
      expect(await store1.get('context', 'removed')).toBeUndefined();
    });
  });

  it.each([true, false])(
    'accepts the owner interruption after journaled dispatch (sent = %s)',
    async (sent) => {
      await store.acquire(acquire);
      if (sent) await store.dispatch(dispatch);
      await store.commit(commit(true));
      expect(await current()).toMatchObject({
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
        expect(source.status).toBe('done');
        expect(await current()).toMatchObject({ pending: true, phase: 'committed' });
      });
      await store.commit(commit());
      expect(await current()).toMatchObject({ pending: false });
    },
  );
  it('acknowledges a confirmed Commit and recovers its failed settlement from the queue', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.acquire(acquire);
    await store.dispatch(dispatch);
    vi.mocked(settleAgentRunFee).mockRejectedValueOnce(new Error('temporary failure'));
    expect(await store.commit(commit())).toMatchObject({ committedRevision: 2n });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(await current()).toMatchObject({
      pending: true,
      phase: 'committed',
    });
    // Redis claims have an independent clock and survive an API retry.
    await drainOutbox(db, deployment);
    expect(await current()).toMatchObject({ pending: false });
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
        messageId: 'reply-turn',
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

  async function insert(withoutView: boolean) {
    const state = loopState(await operation(), 'loop-test')!;
    await withLockedTurn(db, deployment, 'turn', (turn) =>
      waitRecord(turn.db, {
        deadline: new Date(Date.now() + 60_000),
        deploymentId: state.deploymentId,
        digest: 'park',
        epoch: state.epoch,
        parkId: 'park',
        parkedView: withoutView ? null : parkedView(delta),
        seenSeq: state.acceptedSeq,
        turnId: 'turn',
        waitFor: ['pending'],
      }),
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
    await withLockedTurn(db, deployment, 'turn', (turn) => releaseWait(turn.db, 'turn'));
    await expect(read('owner')).rejects.toMatchObject({ code: Code.Aborted });
    await expect(read('workspace')).rejects.toMatchObject({ code: Code.Aborted });
  });

  it('rejects a missing projection for both audiences without reading a private checkpoint', async () => {
    await insert(true);
    for (const scope of ['owner', 'workspace'])
      await expect(read(scope)).rejects.toMatchObject({ code: Code.Aborted });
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
    await withLockedTurn(db, deployment, 'turn', async (turn) => {
      for (const item of [
        row(1),
        row(2),
        { ...row(3), iterationNo: 2 },
        { ...row(4), iterationNo: 2 },
      ])
        await registerRequest(turn, item);
    });
    const req = (n: number) =>
      create(StreamModelRequestSchema, {
        ...dispatch,
        attemptId: 'try-' + n,
        requestKey: 'request-' + n,
        iterationNo: n <= 2 ? 1 : 2,
      });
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
  it('records what a request cost after its worker lost the turn', async () => {
    await withLockedTurn(db, deployment, 'turn', (turn) => registerRequest(turn, row(1)));
    const head = runtimeFixture.heads.get('turn')!;
    head.leaseUntilMs = BigInt(Date.now() - 1);
    const recorded = finalizeAttempt(
      db,
      create(StreamModelRequestSchema, {
        turnId: 'turn',
        attemptId: 'try-1',
        requestKey: 'request-1',
        epoch: head.epoch,
      }),
      'completed',
      create(TokenUsageSchema, { totalTokens: 73n }),
    );
    setTimeout(() => testClaim('turn', head.generation, 'next', 'next', head.epoch + 1n), 800);
    await recorded;
    expect((await modelRequests(db, 'turn', ['try-1']))[0].usage).toMatchObject({
      totalTokens: 73,
    });
  });
  it('numbers attempts before clipping the window and preserves genuine zeros', async () => {
    await withLockedTurn(db, deployment, 'turn', async (turn) => {
      for (let n = 1; n <= 12; n++)
        await registerRequest(turn, {
          ...row(n),
          usage: { totalInputTokens: 0 },
          status: 'failed',
          disposition: 'not_sent',
        });
    });
    const { attempts, moreAttempts } = await read();
    expect(moreAttempts).toBe(true);
    expect(attempts).toHaveLength(8);
    expect(attempts[0]).toMatchObject({ attemptNo: 5, input: 0, status: 'not_sent' });
    expect(attempts.at(-1)).toMatchObject({ attemptNo: 12 });
  });
});
