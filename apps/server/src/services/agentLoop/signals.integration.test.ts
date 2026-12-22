import './runtime.testHelper';

import { randomBytes, randomUUID } from 'node:crypto';

import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, agentShares, topics, users } from '@/database/schemas';
import {
  emitAgentSignalSourceEvent,
  enqueueAgentSignalSourceEvent,
} from '@/server/services/agentSignal';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { shouldUseAgentS3Tracing } from '../agentRuntime/snapshotStore';
import { createRunFacts } from '../aiAgent/runFacts';
import { records } from './execution';
import { drainOutbox } from './outbox';
import { drainSignals } from './signals';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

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
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: async () => workerProfile(acquireRequest('probe').capabilities),
}));
vi.mock('./delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deliver: vi.fn(),
}));
vi.mock('../agentRuntime/snapshotStore', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  shouldUseAgentS3Tracing: vi.fn(),
}));
vi.mock('@/server/modules/S3', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  FileS3: class {},
}));
vi.mock('@/server/services/agentSignal', () => ({
  emitAgentSignalSourceEvent: vi.fn(),
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
const publishTerminalSignals = runtimeFixture.attachSignals;
const eventsAt = (i: number) =>
  JSON.parse(Buffer.from(publishTerminalSignals.mock.calls[i][0].resultJson!).toString());

const db = await getTestDB();
const id = randomUUID().slice(0, 10);
const userId = 'signal-user-' + id;
const agentId = 'signal-agent-' + id;
const topicId = 'tpc_signal_' + id;
const deployment = {
  LOOP_DEPLOYMENT_ID: 'signal-' + id,
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://127.0.0.1:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://127.0.0.1:10002',
};
const getRunFacts = vi.fn(() => createRunFacts({ db, userId }));
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_in_' + id,
  'msg_out_' + id,
  {},
  getRunFacts,
);
const fixture = createTurnFixture({
  db,
  deployment,
  userId,
  store: new TurnStore(db, deployment),
  send,
});
const drain = () => drainOutbox(db, deployment);
const queue = () => [...runtimeFixture.scheduled.values()].filter((job) => job.queue === 'signal');
const readJobs = () =>
  Promise.all(
    queue().map(async (job) => {
      const record = await records(db, job.turnId, 1n).get<{ kind: string }>('signal', job.id);
      return { ...job, handoff: record?.data };
    }),
  );
const expire = () => {
  for (const job of queue()) job.dueAtMs = 1n;
};
const optOut = () =>
  db
    .update(users)
    .set({ preference: { lab: { enableSelfLearning: false } } })
    .where(eq(users.id, userId));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('KEY_VAULTS_SECRET', randomBytes(32).toString('base64'));
  vi.mocked(shouldUseAgentS3Tracing).mockReturnValue(true);
  vi.mocked(emitAgentSignalSourceEvent).mockImplementation(
    async (input) =>
      ({
        deduped: false,
        orchestration: { actions: [], emittedSignals: [], results: [] },
        source: {
          ...input,
          chain: { chainId: 'chain:' + input.sourceId, rootSourceId: input.sourceId },
          scopeKey: 'topic:' + topicId,
          timestamp: 567,
        },
      }) as never,
  );
  await db.insert(users).values({ id: userId, preference: { lab: { enableSelfLearning: true } } });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function runAfterCommit() {
  for (const [work] of vi.mocked(afterUnscoped).mock.calls) await work();
}

describe('Go admission signals', () => {
  it.each([RequestTrigger.Chat, RequestTrigger.Cli])(
    'enqueues a committed %s user message exactly once across a retry',
    async (trigger) => {
      const options = { interactiveStart: trigger === RequestTrigger.Chat, trigger };
      const accepted = await send(options);
      expect(await send(options)).toEqual(accepted);
      expect(enqueueAgentSignalSourceEvent).not.toHaveBeenCalled();
      await runAfterCommit();
      expect(enqueueAgentSignalSourceEvent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          payload: expect.objectContaining({ topicId, trigger }),
          sourceId: 'msg_in_' + id,
          sourceType: 'agent.user.message',
        }),
        { agentId, userId, workspaceId: undefined },
        expect.objectContaining({ knownAgent: expect.objectContaining({ id: agentId }) }),
      );
    },
  );
});

describe('Go completion signals', () => {
  it('separates a committed policy from its retryable archive delivery', async () => {
    const { acquired, turnId, dispatch, commit } = await fixture();
    expect(acquired.plan?.features).toContain('agent_signal.v1');
    await dispatch();
    expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    expect(await readJobs()).toHaveLength(1);
    vi.mocked(publishTerminalSignals).mockRejectedValueOnce(new Error('S3 unavailable'));
    await drain();
    const [op] = await db
      .select({ completedAt: agentOperations.completedAt })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledWith(
      {
        timestamp: op.completedAt!.getTime(),
        sourceType: 'agent.execution.completed',
        sourceId: turnId + ':complete:done',
        payload: expect.objectContaining({
          agentId,
          assistantMessageId: 'msg_out_' + id,
          anchorMessageId: 'msg_out_' + id,
          operationId: turnId,
          reason: 'done',
          topicId,
          steps: 1,
        }),
      },
      expect.objectContaining({ agentId, userId, db }),
      expect.anything(),
    );
    const [pending] = await readJobs();
    expect(pending.dueAtMs).toBeGreaterThan(0n);
    expect(pending.handoff).toMatchObject({ kind: 'signal' });
    expect(JSON.stringify(pending.handoff)).not.toContain('agent.execution.completed');
    expire();
    await drain();
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledTimes(1);
    expect(publishTerminalSignals).toHaveBeenCalledTimes(2);
    const [first, second] = vi.mocked(publishTerminalSignals).mock.calls;
    expect(first[0]).toEqual(second[0]);
    expect(second[0]).toMatchObject({ operationId: turnId, epoch: 1n });
    expect(eventsAt(1)).toMatchObject([
      { type: 'agent_signal.source', data: { sourceType: 'agent.execution.completed' } },
    ]);
    expect(await readJobs()).toHaveLength(0);
  });
  it('serializes duplicate consumers and records the committed failure without provider details', async () => {
    const { dispatch, commit, turnId } = await fixture();
    await dispatch();
    await commit(1n, 1n, undefined, { traceSeq: 1n, errorMessage: 'private provider response' });
    const run = () => drainSignals(db, deployment);
    await Promise.all([run(), run()]);
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledTimes(1);
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'agent.execution.failed',
        sourceId: turnId + ':complete:error',
        payload: expect.objectContaining({
          errorMessage: 'Agent execution failed',
          reason: 'error',
        }),
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(JSON.stringify(eventsAt(0))).not.toContain('private provider response');
  });
  it('erases a deferred signal when the topic is revoked before upload retry', async () => {
    const { dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    vi.mocked(publishTerminalSignals).mockRejectedValueOnce(new Error('S3 unavailable'));
    await drain();
    expect((await readJobs())[0].handoff?.kind).toBe('signal');
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expire();
    await drain();
    expect(await readJobs()).toHaveLength(0);
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledTimes(1);
    expect(publishTerminalSignals).toHaveBeenCalledTimes(1);
  });
  it('discards the sealed result if the source was revoked during policy execution', async () => {
    const { dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    const [job] = queue();
    const emit = vi.mocked(emitAgentSignalSourceEvent);
    const original = emit.getMockImplementation()!;
    emit.mockImplementationOnce(async (input, context, options) => {
      const result = await original(input, context, options);
      await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
      return result;
    });
    await drainSignals(db, deployment);
    expect(queue()).toHaveLength(0);
    expect((await records(db, job.turnId, 1n).get('signal', job.id))?.data).toEqual({
      kind: 'delivered',
    });
    expect(publishTerminalSignals).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledTimes(1);
  });
  it('does not run the policy twice when a lease expires during the first dispatch', async () => {
    const { dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    const emit = vi.mocked(emitAgentSignalSourceEvent);
    const original = emit.getMockImplementation()!;
    emit.mockImplementationOnce(async (input, context, options) => {
      expire();
      await drainSignals(db, deployment);
      return original(input, context, options);
    });
    await drainSignals(db, deployment);
    // A stale claimant cannot erase the replacement's lease. The next
    // pass consumes the delivered marker without repeating either effect.
    expire();
    await drainSignals(db, deployment);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(publishTerminalSignals).toHaveBeenCalledTimes(1);
    expect(eventsAt(0)[0].type).toBe('agent_signal.source');
    expect(await readJobs()).toHaveLength(0);
  });
  it('reports an uncertain dispatch after process loss without repeating the policy', async () => {
    const { dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n, 1n, undefined, { traceSeq: 1n });
    const [job] = queue();
    await records(db, job.turnId, 1n).write('signal', job.id, {
      kind: 'signal-started',
      timestamp: 100,
      until: 1,
    });
    expire();
    await drainSignals(db, deployment);
    expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
    expect(eventsAt(0)).toEqual([{ type: 'loop.signal.unknown', timestamp: 100, data: {} }]);
    expect(await readJobs()).toHaveLength(0);
  });
  it('does not enable learning for a visitor to an opted-in owner', async () => {
    const visitorUserId = 'visitor-' + id;
    await db.insert(users).values({ id: visitorUserId });
    try {
      const [share] = await db
        .insert(agentShares)
        .values({ agentId, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const { acquired, dispatch, commit } = await fixture(false, {
        interactiveStart: false,
        trigger: RequestTrigger.AgentShare,
        shareGate: { ...share, agentId, visitorUserId, canUseDevice: false, shareConfig: {} },
      });
      await runAfterCommit();
      expect(enqueueAgentSignalSourceEvent).not.toHaveBeenCalled();
      expect(acquired.plan?.features).not.toContain('agent_signal.v1');
      await dispatch();
      await commit(1n);
      await drain();
      expect(await readJobs()).toHaveLength(0);
      expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
    } finally {
      await db.delete(users).where(eq(users.id, visitorUserId));
    }
  });
  it.each(['disabled', 'suppressed', 'unreadable'] as const)(
    'skips %s turns entirely',
    async (mode) => {
      if (mode === 'disabled') await optOut();
      if (mode === 'unreadable')
        getRunFacts.mockReturnValueOnce({
          ...createRunFacts({ db, userId }),
          withDatabase: undefined,
          userPreference: vi.fn().mockRejectedValue(new Error('Preference unavailable')),
        });
      const { acquired, dispatch, commit } = await fixture(
        false,
        mode === 'suppressed' ? { appContext: { suppressSignal: true } } : undefined,
      );
      expect(acquired.plan?.features).not.toContain('agent_signal.v1');
      await dispatch();
      await commit(1n);
      expect(await readJobs()).toHaveLength(0);
      await drain();
      expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
      expect(publishTerminalSignals).not.toHaveBeenCalled();
    },
  );
  it.each(['opt-out', 'remove topic'])(
    'rechecks before delayed completion after %s',
    async (mode) => {
      const { dispatch, commit } = await fixture();
      await dispatch();
      await commit(1n);
      if (mode === 'opt-out') await optOut();
      else await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
      await drain();
      expect(emitAgentSignalSourceEvent).not.toHaveBeenCalled();
      expect(publishTerminalSignals).not.toHaveBeenCalled();
      expect(await readJobs()).toHaveLength(0);
    },
  );
  it('delivers the business event even with diagnostic recording off', async () => {
    vi.mocked(shouldUseAgentS3Tracing).mockReturnValue(false);
    const { acquired, dispatch, commit } = await fixture();
    expect(acquired.plan?.features).not.toContain('agent_signal.v1');
    await dispatch();
    await commit(1n);
    await drain();
    expect(emitAgentSignalSourceEvent).toHaveBeenCalledTimes(1);
    expect(publishTerminalSignals).not.toHaveBeenCalled();
  });
});
