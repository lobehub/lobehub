import './runtime.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { count, eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

import { getTestDatabaseUrl, getTestDB } from '@/database/core/getTestDB';
import * as schema from '@/database/schemas';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  RunRecordSchema,
  StreamModelRequestSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { finalizeAttempt } from './attempts';
import { startTurn } from './delivery';
import { clearDeliveries } from './delivery.testHelper';
import { modelRequests } from './execution/modelRequests';
import { saveProgress } from './progress';
import { empty, probe } from './sqlProbe.testHelper';
import { sha256 } from './state';
import { actionPhases, runBrowserAction } from './turnCost.testHelper';
import {
  acquireRequest,
  createAdmissionFixture,
  installBrowserTool,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';
import { profileWorkspace } from './workspaceCost.testHelper';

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
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: ['profile-agent'],
  LOOP_ENABLED_USERS: ['profile-user'],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};

async function record(
  { db, measure, samples, timings, plans }: Awaited<ReturnType<typeof probe>>,
  steps: number,
  bytes: number,
  repetition: number,
  workload: 'plain' | 'tool' | 'approval',
) {
  const { agents, users, agentOperations, messages } = schema;
  const userId = 'profile-user',
    agentId = 'profile-agent';
  const store = new TurnStore(db, deployment);
  const actions = actionPhases();
  const phases = {
    ...(workload === 'plain' ? {} : actions),
    admit: empty(),
    progress: empty(),
    start: empty(),
    acquire: empty(),
    dispatch: empty(),
    finalize: empty(),
    commit: empty(),
  };
  const send = createAdmissionFixture(
    db,
    deployment,
    userId,
    agentId,
    'tpc_profile',
    'msg_profile_user',
    'msg_profile_assistant',
    { systemRole: 'x'.repeat(bytes) },
  );
  await db.insert(users).values({ id: userId });
  try {
    await db
      .insert(agents)
      .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
    const before = await samples();
    const tags = { steps, bytes, workload, repetition };
    await plans?.enabled(true);
    const { operationId: turnId, generation } = await measure(phases.admit, () =>
      send({ maxSteps: Math.max(500, steps) }),
    );
    await measure(phases.start, () => startTurn(db, deployment, turnId));
    const tool = workload !== 'plain',
      approval = workload === 'approval';
    // Test-only policy injection is not an invocation or a business write.
    if (tool) await installBrowserTool(db, deployment, turnId, approval);
    const acquired = await measure(phases.acquire, () =>
      store.acquire(acquireRequest(turnId, BigInt(generation ?? 1))),
    );
    const { plan, provider, model, epoch, historyRev } = acquired;
    if (!plan) throw new Error('missing turn plan');
    const result = create(ModelResultSchema, { finishReason: 'stop', causeId: plan.causeId });
    const usage = create(TokenUsageSchema, { inputTokens: 2n, outputTokens: 3n, totalTokens: 5n });
    const stepMs: number[] = [];
    const stepBytes: number[] = [];
    const transferred = () => Object.values(phases).reduce((n, p) => n + p.sent + p.received, 0);
    let seenSeq = 1n;
    for (let iterationNo = 1; iterationNo <= steps; iterationNo++) {
      if (iterationNo === 1) plans?.report({ ...tags, iterationNo: 'start' }, phases);
      const capture = !!plans && [1, 20, 200, 500, steps - 1, steps].includes(iterationNo);
      if (plans) await plans.enabled(capture);
      const beforeStep = transferred();
      const start = performance.now();
      const attemptId = 'attempt-' + iterationNo;
      const input = create(StreamModelRequestSchema, {
        turnId,
        epoch,
        plan,
        provider,
        model,
        attemptId,
        messages: acquired.messages,
        iterationNo,
        planDigest: 'digest-' + iterationNo,
        requestKey: 'key-' + iterationNo,
      });
      await measure(phases.dispatch, () => store.dispatch(input));
      await measure(phases.finalize, () => finalizeAttempt(db, input, 'completed', usage));
      result.attemptId = attemptId;
      result.outputText = 'answer-' + iterationNo;
      const calls = tool && iterationNo < steps;
      const call = { id: 'call-' + iterationNo, name: 'read', argumentsJson: '{}' };
      const run = create(RunRecordSchema, {
        iterationNo,
        attemptId,
        requestKey: input.requestKey,
        provider,
        model,
        inputs:
          tool && iterationNo > 1
            ? [
                {
                  role: 'tool',
                  toolCallId: 'call-' + (iterationNo - 1),
                  content: 'read',
                  id: 'tool-' + (iterationNo - 1),
                },
              ]
            : [],
        response: {
          id: 'reply-' + iterationNo,
          role: 'assistant',
          content: result.outputText,
          toolCalls: calls ? [call] : [],
        },
      });
      // Match worker.seal. Every earlier response already has a progress
      // acknowledgement, so only the last record is needed at commit.
      result.runs = [run];
      if (calls)
        seenSeq = await runBrowserAction({
          db,
          measure,
          deployment,
          userId,
          turnId,
          epoch,
          historyRev,
          versions: plan.versions,
          call,
          iterationNo,
          run,
          approval,
          lastApplied: seenSeq,
          phases: actions,
        });
      else if (iterationNo < steps)
        await measure(phases.progress, () =>
          saveProgress(
            db,
            deployment,
            create(SaveProgressRequestSchema, { turnId, epoch, historyRev, run }),
          ),
        );
      stepMs.push(performance.now() - start);
      stepBytes.push(transferred() - beforeStep);
      if (capture) plans?.report({ ...tags, iterationNo }, phases);
    }
    const commit = create(CommitRequestSchema, {
      turnId,
      epoch,
      historyRev,
      seenSeq,
      commitId: 'commit',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    });
    await measure(phases.commit, () => store.commit(commit));
    if (plans) {
      plans.report({ ...tags, iterationNo: 'end' }, phases);
      await plans.enabled(false);
    }
    const after = await samples();
    const [saved] = await db
      .select({ n: count() })
      .from(messages)
      .where(eq(messages.userId, userId));
    const attempts = await modelRequests(db, turnId);
    const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
    expect([saved.n, attempts.length, op.status]).toEqual([
      tool ? steps * 2 : steps + 1,
      steps,
      'done',
    ]);
    expect(op).toMatchObject({
      totalTokens: steps * 5,
      totalInputTokens: steps * 2,
      totalOutputTokens: steps * 3,
      llmCalls: steps,
      stepCount: steps + (tool ? steps - 1 : 0),
      toolCalls: tool ? steps - 1 : 0,
    });
    expect(phases.admit.writesByTable).toEqual({ topics: 1, messages: 2, agent_operations: 1 });
    // Reserving a later request also inserts the empty answer it will fill.
    expect(phases.dispatch.writes).toBe(steps - 1);
    expect(phases.finalize.writes).toBe(0);
    const writes = Object.values(phases).reduce((n, phase) => n + phase.writes, 0);
    const cost = { plain: 4, tool: 9, approval: 16 }[workload];
    expect(writes).toBe(8 + cost * (steps - 1));
    expect(actions.inbox.sql).toBe(0);
    // Admission reads the history once and stores it for every later step.
    expect(phases.admit.spine).toBe(1);
    expect(phases.acquire.spine).toBe(0);
    expect(phases.dispatch.spine + phases.finalize.spine + phases.commit.spine).toBe(0);
    expect(phases.dispatch.received).toBeGreaterThan(0);
    // A follow-up in the same topic costs no more than the send that opened it.
    const next = empty();
    await measure(next, () =>
      send({
        appContext: { topicId: 'tpc_profile' },
        clientIds: {
          assistantMessageId: 'msg_profile_assistant_2',
          topicId: 'tpc_profile',
          userMessageId: 'msg_profile_user_2',
        },
        commandId: 'command-2',
        prompt: 'more',
      }),
    );
    expect(next.writesByTable).toEqual(phases.admit.writesByTable);
    console.info(
      plans ? 'INSTRUMENTED_TURN' : 'TURN_PROFILE',
      JSON.stringify({
        steps,
        workload,
        bytes,
        repetition,
        planBytes: toBinary(PlanSchema, plan).length,
        phases,
        elapsedMs: Object.fromEntries(
          Object.entries(phases).map(([name, b]) => [name, timings(b)]),
        ),
        stepMs: timings(stepMs),
        stepBytes: timings(stepBytes),
        commitBytes: toBinary(CommitRequestSchema, commit).byteLength,
        walSync: Number(after.walSync) - Number(before.walSync),
        walSyncMs:
          after.walSyncMs === null ? null : Number(after.walSyncMs) - Number(before.walSyncMs),
        otherClients: [Number(before.others), Number(after.others)],
        walBytes: Number(BigInt(after.wal) - BigInt(before.wal)),
        indexBytes: Number(after.indexBytes) - Number(before.indexBytes),
        ginBytes: Number(after.ginBytes) - Number(before.ginBytes),
        lockWaiters: [Number(before.waiters), Number(after.waiters)],
      }),
    );
  } finally {
    const turns = await db
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId));
    await clearDeliveries(db, userId);
    for (const { id } of turns) {
      runtimeFixture.commands.delete(id);
      runtimeFixture.heads.delete(id);
      runtimeFixture.values.delete(id);
    }
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  }
}

// The normal test suite never runs a load matrix. Run on a disposable local
// PostgreSQL test database, not a shared database or the app connection.
it.skipIf(process.env.LOOP_TURN_PROFILE !== '1' || process.env.TEST_SERVER_DB !== '1')(
  'measures the SQL and wire cost of completed turns',
  async () => {
    const url = await getTestDatabaseUrl();
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
      throw new Error('Use local PostgreSQL');
    await getTestDB();
    const fixture = await probe(url);
    try {
      const repeats = Number(process.env.LOOP_PROFILE_REPEATS ?? 1);
      if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > 10)
        throw new Error('Expected 1 through 10 repetitions');
      const workload = process.env.LOOP_PROFILE_WORKLOAD ?? 'plain';
      if (workload !== 'plain' && workload !== 'tool' && workload !== 'approval')
        throw new Error('Unknown workload');
      const sizes = [1, 2, 3, 20, 50, 200, 300, 400, 500, 816].filter(
        (n) =>
          n >= Number(process.env.LOOP_PROFILE_MIN ?? 1) &&
          n <= Number(process.env.LOOP_PROFILE_MAX ?? 816),
      );
      if (!sizes.length) throw new Error('Empty matrix');
      for (let repetition = 1; repetition <= repeats; repetition++)
        for (const steps of sizes)
          for (const bytes of repetition % 2 ? [4096, 131072] : [131072, 4096])
            await record(fixture, steps, bytes, repetition, workload);
    } finally {
      await fixture.close();
    }
  },
  1200000,
);

it.runIf(!!process.env.LOOP_WORKSPACE_PROFILE_URL)(
  'profiles concurrent workspace admissions on a local fixture',
  async () => {
    await profileWorkspace(process.env.LOOP_WORKSPACE_PROFILE_URL!, deployment);
  },
  180_000,
);
