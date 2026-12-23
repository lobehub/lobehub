import './runtime.testHelper';

import { create, fromBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { ThreadStatus } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, threads, topics, users } from '@/database/schemas';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  ReceiptSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { AiAgentService } from '../aiAgent';
import { claim, expireAction, register } from './actions';
import { lockAction } from './actionState';
import { childInvocation } from './childPolicy';
import { cancelChildren, cancelNamedChild, deliverChild, launchChild } from './childRuns';
import { childStartPrefix } from './delivery';
import { clearDeliveries, deliveries } from './delivery.testHelper';
import { readTool } from './execution/toolRequests';
import { submitCommand } from './inbox';
import { reconcileStarts } from './outboxClaims';
import { storePlan } from './plan';
import { sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { scopedRun } from './toolSessions/connector';
import { readPlan, readTurn, withLockedTurn } from './transaction';
import {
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
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'child.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-child-user',
  agentId = 'agt_loop_child',
  topicId = 'tpc_loop_child';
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
  'msg_parent_user',
  'msg_parent_assistant',
);
const fixture = createTurnFixture({ db, userId, deployment, store, send });
const actionId = 'child-action',
  dispatchId = 'child-dispatch',
  target = 'lobe-agent';

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function dispatchChild(runInBackground = false, delegate?: string, timeout?: number) {
  const root = await fixture();
  const { turnId } = root;
  await root.dispatch();
  const versions = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const plan = await readPlan(turn);
    plan.tools.push(
      create(ToolDefinitionSchema, {
        name: 'child',
        namespace: delegate ? 'lobe-agent-management' : target,
        apiName: delegate ? 'callAgent' : 'callSubAgent',
        executor: 'child',
        version: 1n,
        target,
        waitInTurn: true,
        timeoutMs: 60000n,
        schemaJson: '{"type":"object"}',
      }),
    );
    await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    return plan.versions;
  });
  const argumentsJson = JSON.stringify({
    instruction: 'child task',
    ...(delegate ? { agentId: delegate } : { inheritMessages: true }),
    runInBackground,
    timeout,
  });
  const call = { id: 'source-call', name: 'child', argumentsJson };
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  await withLockedTurn(db, deployment, turnId, (turn) =>
    register(
      turn,
      create(RegisterRequestSchema, {
        turnId,
        epoch: 1n,
        versions,
        registrationId: 'reg-child',
        proposals: [
          {
            actionId,
            originTurn: turnId,
            ownerTurn: turnId,
            target,
            iterationNo: 1,
            deadlineMs: BigInt(Date.now() + 120000),
            definitionVersion: 1n,
            dispatchId,
            argsDigest,
            call,
          },
        ],
      }),
    ),
  );
  const grant = await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'claim-child',
        actionId,
        version: 1n,
        executor: 'child',
        target,
        argsDigest,
      }),
    ),
  );
  const request = create(InvokeToolRequestSchema, {
    epoch: 1n,
    actionId,
    dispatchId,
    turnId,
    target,
    call,
    definitionVersion: 1n,
    grant: grant.grant,
  });
  const invoke = async () => {
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
      frames.push(frame);
    return frames;
  };
  const frames = await invoke();
  expect(frames).toMatchObject([
    { seq: 1n, accepted: true },
    { seq: 2n, complete: true },
  ]);
  expect(frames[1].receipt).toBeUndefined();
  await expect(invoke()).rejects.toMatchObject({ code: Code.AlreadyExists });
  expect(
    deliveries(turnId).filter((item) => item.eventId === childStartPrefix + actionId),
  ).toHaveLength(1);
  const source = { kind: 'child' as const, sourceId: actionId, parentTurn: turnId, dispatchId };
  const admit = async () => {
    const start = delegate
      ? createAdmissionFixture(
          db,
          deployment,
          userId,
          delegate,
          topicId,
          'child-user',
          'child-assistant',
        )
      : send;
    let params: Parameters<typeof send>[0];
    const exec: Parameters<typeof launchChild>[4] = async (scope, input) => {
      expect(scope.userId).toBe(userId);
      params = { ...input, clientIds: undefined, commandId: undefined, interactiveStart: false };
      return start(params);
    };
    await launchChild(db, deployment, turnId, childStartPrefix + actionId, exec);
    expect(params).toBeDefined();
    const retry = vi.fn(exec);
    await launchChild(db, deployment, turnId, childStartPrefix + actionId, retry);
    expect(retry).not.toHaveBeenCalled();
    return { start, params };
  };
  const run = async () => {
    const { start, params } = await admit();
    return createTurnFixture({ db, deployment, userId, store, send: start })(false, params);
  };
  return { source, turnId, admit, run, root };
}

describe('child operation admission and delivery', () => {
  it('executes on a different agent while preserving the initiating budget for model and tool calls', async () => {
    const delegate = 'agt_delegated';
    await db.insert(agents).values({ id: delegate, userId });
    const { run } = await dispatchChild(false, delegate);
    const child = await run();
    const reopened = await readTurn(db, deployment, child.turnId);
    expect(reopened.row.agentId).toBe(delegate);
    expect(reopened.state.billingAgentId).toBe(agentId);
    expect(scopedRun(reopened)).toMatchObject({ agentId: delegate, billingAgentId: agentId });
    const owner = await new TurnStore(db, deployment).dispatch(child.request);
    expect(owner).toMatchObject({ agentId: delegate, billingAgentId: agentId });
  });

  it('binds an isolated branch to the original owner and never charges a second root hold', async () => {
    const { turnId, run } = await dispatchChild();
    const child = await run();
    expect(child.acquired.plan?.budget).toMatchObject({
      depth: 1,
      parentTurn: turnId,
      maxRuns: 100,
    });
    const childHistory = child.acquired.messages.filter((message) => message.id.startsWith('msg_'));
    expect(childHistory).toMatchObject([
      { role: 'user', content: expect.stringMatching(/^child task\n/) },
    ]);
    expect(childHistory[0].content).not.toContain('user input');
    expect(
      child.acquired.plan?.materials.find((item) => item.id === 'parent-context')?.text,
    ).toContain('user input');
    const [op] = await db
      .select({ parent: agentOperations.parentOperationId, threadId: agentOperations.threadId })
      .from(agentOperations)
      .where(eq(agentOperations.id, child.turnId));
    expect(op).toMatchObject({ parent: turnId, threadId: expect.any(String) });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    expect(acquireAgentRunSlot).toHaveBeenCalledTimes(1);
    await child.dispatch();
    await child.commit(1n);
    await deliverChild(db, deployment, child.turnId);
    await deliverChild(db, deployment, child.turnId);
    const [topic] = await db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(eq(topics.id, topicId));
    expect(topic.metadata?.runningOperation?.operationId).toBe(turnId);
    const [thread] = await db
      .select({ status: threads.status })
      .from(threads)
      .where(eq(threads.id, op.threadId!));
    expect(thread.status).toBe(ThreadStatus.Completed);
    expect((await readTurn(db, deployment, turnId)).state.acceptedSeq).toBe(2);
    expect(await readTool(db, turnId, actionId)).toMatchObject({
      actionId,
      receipt: expect.any(String),
      acceptedSeq: 2,
    });
    expect(await lockAction(await readTurn(db, deployment, turnId), actionId)).toMatchObject({
      status: 'completed',
      waitInTurn: true,
    });
  });
  // Only a server runs two transactions at the same time.
  it.skipIf(process.env.TEST_SERVER_DB !== '1')(
    'does not hold the parent while its admission waits for the topic',
    async () => {
      const { admit, turnId } = await dispatchChild();
      let admission: ReturnType<typeof admit> | undefined;
      await db.transaction(async (tx) => {
        // Every write of the parent takes the topic first, then the operation.
        await tx.select().from(topics).where(eq(topics.id, topicId)).for('no key update');
        admission = admit();
        admission.catch(() => {});
        await vi.waitFor(
          async () => {
            const { rows } = await db.execute(
              sql`select pid from pg_locks where not granted and pid<>pg_backend_pid()`,
            );
            expect(rows.length).toBeGreaterThan(0);
          },
          { interval: 10, timeout: 3000 },
        );
        await tx
          .select({ id: agentOperations.id })
          .from(agentOperations)
          .where(eq(agentOperations.id, turnId))
          .for('update', { noWait: true });
      });
      await admission;
    },
  );

  it('tries again when the database could not admit the child', async () => {
    const { source, turnId } = await dispatchChild();
    const failure = Object.assign(new Error('Failed query'), {
      cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }),
    });
    const exec = vi.fn().mockRejectedValue(failure);
    await expect(
      launchChild(db, deployment, turnId, childStartPrefix + source.sourceId, exec),
    ).rejects.toBe(failure);
    expect((await readTool(db, turnId, source.sourceId))?.status).toBe('claimed');
  });

  it('detaches a background child once and forwards cancellation down the same tenant chain', async () => {
    const { turnId, run } = await dispatchChild(true);
    const child = await run();
    const parent = await readTurn(db, deployment, turnId);
    expect(parent.state.acceptedSeq).toBe(2);
    expect(await lockAction(parent, actionId)).toMatchObject({
      status: 'claimed',
      waitInTurn: false,
    });
    await expect(cancelNamedChild(db, deployment, parent, 'invalid-child')).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await withLockedTurn(db, deployment, turnId, (turn) =>
      submitCommand(turn, { kind: 'stop', commandId: 'stop-parent' }, userId),
    );
    await cancelChildren(db, deployment, turnId);
    await cancelChildren(db, deployment, turnId);
    expect((await readTurn(db, deployment, child.turnId)).state).toMatchObject({
      stopRequested: true,
      acceptedSeq: 2,
    });
  });
  it.each(['waiting_for_human', 'waiting_for_client', 'waiting_for_async_tool'] as const)(
    'stops a child that is parked in %s when its parent is cancelled',
    async (status) => {
      const { turnId, run } = await dispatchChild(true);
      const child = await run();
      await db.update(agentOperations).set({ status }).where(eq(agentOperations.id, child.turnId));
      await cancelChildren(db, deployment, turnId);
      expect((await readTurn(db, deployment, child.turnId)).state.stopRequested).toBe(true);
    },
  );
  it('reports the words of a child answer that also holds pictures', async () => {
    const { turnId, run } = await dispatchChild();
    const child = await run();
    await child.dispatch();
    await child.commit(1n);
    const { state } = await readTurn(db, deployment, child.turnId);
    await db
      .update(messages)
      .set({
        content: JSON.stringify([
          { text: 'a chart: ', type: 'text' },
          { image: '/f/file_1', type: 'image' },
          { text: 'rising', type: 'text' },
        ]),
        metadata: { isMultimodal: true },
      })
      .where(eq(messages.id, state.tailMessageId!));
    await deliverChild(db, deployment, child.turnId);
    const tool = await readTool(db, turnId, actionId);
    const receipt = Buffer.from(tool!.receipt!, 'base64').toString();
    expect(receipt).toContain('a chart: rising');
    expect(receipt).not.toContain('file_1');
  });

  const reported = async (turnId: string) => {
    const tool = await readTool(db, turnId, actionId);
    return JSON.parse(fromBinary(ReceiptSchema, Buffer.from(tool!.receipt!, 'base64')).resultJson)
      .content as string;
  };

  it('keeps the parent call open until a child at its time limit has answered', async () => {
    const { turnId, source, run } = await dispatchChild(false, undefined, 7_200_000);
    const { deadlineMs } = await childInvocation(db, deployment, source);
    const call = await readTool(db, turnId, actionId);
    expect(call!.expiresAt!.getTime() - deadlineMs).toBe(180_000);
    expect(deadlineMs).toBeGreaterThan(Date.now() + 7_100_000);
    const child = await run();
    await child.dispatch();
    await child.commit(1n);
    await db
      .update(messages)
      .set({ createdAt: new Date(deadlineMs + 1000) })
      .where(sql`${messages.metadata}->>'operationId'=${child.turnId}`);
    await deliverChild(db, deployment, child.turnId);
    expect(await reported(turnId)).toMatch(
      /\n\nNote: the sub-agent stopped at its time limit \(120 minutes\) before finishing, so the answer above may be incomplete\.$/,
    );
  });

  it('tells the parent that a child stopped at its step limit', async () => {
    const { turnId, run } = await dispatchChild();
    const child = await run();
    await child.dispatch();
    await child.commit(1n);
    await db
      .update(agentOperations)
      .set({ maxSteps: 1 })
      .where(eq(agentOperations.id, child.turnId));
    const { state } = await readTurn(db, deployment, child.turnId);
    await db
      .update(messages)
      .set({ metadata: { loopLink: { iterationNo: 2 } } as object })
      .where(eq(messages.id, state.tailMessageId!));
    await deliverChild(db, deployment, child.turnId);
    expect(await reported(turnId)).toContain('stopped at its step limit (1 steps) before');
  });

  it.each([0, -1])('counts the timeout %i as omitted', async (timeout) => {
    const { turnId, admit } = await dispatchChild(false, undefined, timeout);
    const { params } = await admit();
    expect(params!.timeLimitMs).toBeGreaterThan(29 * 60_000);
    expect((await readTool(db, turnId, actionId))?.status).toBe('claimed');
  });

  it('tells the model which timeout a child accepts', async () => {
    const { turnId } = await dispatchChild(false, undefined, 5000);
    const exec = vi.fn();
    await launchChild(db, deployment, turnId, childStartPrefix + actionId, exec);
    expect(exec).not.toHaveBeenCalled();
    expect(await reported(turnId)).toContain('must be at least 60000 (1 minute)');
  });

  it('reports the last words of a child that had to be stopped', async () => {
    const { turnId, run } = await dispatchChild();
    const child = await run();
    await child.dispatch();
    await db
      .update(messages)
      .set({ content: 'half of the work is done' })
      .where(sql`${messages.metadata}->>'operationId'=${child.turnId}`);
    const call = await readTool(db, turnId, actionId);
    const late = call!.expiresAt!.getTime() + 1;
    runtimeFixture.heads.get(turnId)!.leaseUntilMs = BigInt(late + 60_000);
    vi.useFakeTimers({ now: late, toFake: ['Date'] });
    try {
      await withLockedTurn(db, deployment, turnId, (turn) => expireAction(turn, [actionId]));
    } finally {
      vi.useRealTimers();
    }
    const { blockedContent, status } = (await readTool(db, turnId, actionId))!;
    expect(status).toBe('unknown');
    expect(blockedContent).toBe(
      'Sub-agent timed out after 30 minutes and was stopped before it finished. Anything it already did is kept in its thread.\n\nIts last reply before the timeout:\n\nhalf of the work is done',
    );
  });

  it('starts a child and returns its answer without waiting for the next poll', async () => {
    const deferred: (() => unknown)[] = [];
    vi.mocked(afterUnscoped).mockImplementation((work) => void deferred.push(work));
    const exec = vi.spyOn(AiAgentService.prototype, 'execAgent').mockImplementation(
      (params) =>
        send({
          ...(params as Parameters<typeof send>[0]),
          clientIds: undefined,
          commandId: undefined,
          interactiveStart: false,
        }) as never,
    );
    const flush = () => Promise.allSettled(deferred.splice(0).map(async (work) => work()));
    try {
      const { turnId } = await dispatchChild();
      await flush();
      const [row] = await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.parentOperationId, turnId));
      expect(row).toBeDefined();
      expect(deliveries(turnId).map((item) => item.kind)).not.toContain('child-start');
      const child = await createTurnFixture({
        db,
        deployment,
        send: async () => ({ generation: 1, operationId: row.id }) as never,
        store,
        userId,
      })();
      await child.dispatch();
      deferred.length = 0;
      await child.commit(1n);
      // The worker still has to record that it received the confirmation.
      const returned = flush();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect((await readTool(db, turnId, actionId))!.receipt).toBeFalsy();
      runtimeFixture.heads.get(child.turnId)!.phase = 'notifying';
      await returned;
      expect((await readTool(db, turnId, actionId))!.receipt).toBeTruthy();
      expect(deliveries(child.turnId).map((item) => item.kind)).not.toContain('child-complete');
      expect(exec).toHaveBeenCalledTimes(1);
    } finally {
      vi.mocked(afterUnscoped).mockReset();
      exec.mockRestore();
    }
  });

  it('closes a child that the worker never started and reports it to the parent', async () => {
    const { turnId, admit } = await dispatchChild();
    // Admitted in PostgreSQL, but the first Start never reached the worker.
    await admit();
    await cancelChildren(db, deployment, turnId);
    const [child] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.parentOperationId, turnId));
    expect(child.status).toBe('interrupted');
    const [thread] = await db.select().from(threads).where(eq(threads.id, child.threadId!));
    expect(thread.status).toBe(ThreadStatus.Cancel);
    expect(deliveries(child.id).map((item) => item.kind)).toContain('child-complete');
    await deliverChild(db, deployment, child.id);
    expect(await lockAction(await readTurn(db, deployment, turnId), actionId)).toMatchObject({
      status: 'cancelled',
    });
    await cancelChildren(db, deployment, turnId);
  });
  it('retries a cancellation the worker could not accept without holding back siblings', async () => {
    const { turnId, run } = await dispatchChild(true);
    const child = await run();
    const missing = 'op_go_' + 'c'.repeat(32);
    const [row] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, child.turnId));
    // Its execution namespace is gone, so only reconciliation may close it.
    await db.insert(agentOperations).values({ ...row, id: missing, createdAt: new Date(0) });
    await expect(cancelChildren(db, deployment, turnId)).rejects.toMatchObject({
      code: Code.Unavailable,
    });
    expect((await readTurn(db, deployment, child.turnId)).state.stopRequested).toBe(true);
  });
  it('reports a child whose execution was lost to its parent and its thread', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { turnId, run } = await dispatchChild();
    const child = await run();
    runtimeFixture.heads.delete(child.turnId);
    runtimeFixture.values.delete(child.turnId);
    await db
      .update(agentOperations)
      .set({ createdAt: new Date(0), updatedAt: new Date(1) })
      .where(eq(agentOperations.id, child.turnId));
    await reconcileStarts(db, deployment);
    const [op] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, child.turnId));
    expect(op.status).toBe('error');
    const [thread] = await db.select().from(threads).where(eq(threads.id, op.threadId!));
    expect(thread.status).toBe(ThreadStatus.Failed);
    expect(deliveries(child.turnId).map((item) => item.kind)).toContain('child-complete');
    await deliverChild(db, deployment, child.turnId);
    expect(await lockAction(await readTurn(db, deployment, turnId), actionId)).toMatchObject({
      status: 'failed',
    });
  });
  it('rejects a forged parent, mismatched dispatch and exhausted ancestry', async () => {
    await expect(send({ parentOperationId: 'op_go_forged' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(send({ appContext: { isSubAgent: true } })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(holdAgentRunFee).not.toHaveBeenCalled();
    const { turnId, source } = await dispatchChild();
    await expect(
      childInvocation(db, deployment, { ...source, dispatchId: 'bad' }),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const plan = await readPlan(turn);
      plan.budget!.depth = plan.budget!.maxDepth;
      await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    });
    await expect(childInvocation(db, deployment, source)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });
});
