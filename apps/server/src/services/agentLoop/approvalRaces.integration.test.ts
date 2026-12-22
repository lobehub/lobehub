import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { commands } from '@/database/models/agentTurn/commands';
import {
  actionKey,
  changeTool,
  registeredTools,
  toolRequests,
  toolResults,
} from '@/database/models/agentTurn/toolRequests';
import {
  agentLoopOutbox,
  agentOperations,
  agents,
  asyncTasks,
  messagePlugins,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { claim, decide, expireAction, makeReceipt, record, register } from './actions';
import { lockAction } from './actionState';
import { clearDeliveries } from './delivery.testHelper';
import { submitCommand } from './inbox';
import { drainOutbox } from './outbox';
import { storePlan } from './plan';
import { sha256 } from './state';
import { readCommands, readPlan, withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';
import { snapshot } from './views';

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
      'context.v1',
      'switch.v1',
      'trace.v1',
    ]),
  ),
}));
// Drop every delivery, including the wake that would normally reach a running
// worker. Only persisted commands, outbox leases and a new worker may recover it.
vi.mock('./delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deliver: vi.fn(),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-approval-race-user';
const agentId = 'loop-approval-race-agent';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'approval-races',
  LOOP_ENABLED_USERS: [userId],
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://127.0.0.1:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://127.0.0.1:10002',
};
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_loop_approval',
  'msg_race_user',
  'msg_race_asst',
);
const store = new TurnStore(db, deployment);
const fixture = createTurnFixture({ db, deployment, userId, store, send });
const argsDigest = Buffer.from(sha256('{}'), 'hex');
const B = 'race-B';
const D = 'race-D';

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

async function propose(ids = [B], policy?: { maxCallsPerOperation?: number; ordered?: boolean }) {
  const { turnId, acquired, dispatch, commit } = await fixture(true, undefined, false);
  await dispatch();
  if (policy)
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const plan = await readPlan(turn);
      Object.assign(
        plan.tools.find((t) => t.name === 'read')!,
        policy,
      );
      await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    });
  const request = create(RegisterRequestSchema, {
    turnId,
    epoch: 1n,
    registrationId: 'reg',
    versions: acquired.plan?.versions,
    proposals: ids.map((actionId, index) => ({
      actionId,
      originTurn: turnId,
      ownerTurn: turnId,
      target: 'reader',
      iterationNo: 1,
      deadlineMs: BigInt(Date.now() + 120000),
      definitionVersion: 1n,
      dispatchId: 'dispatch-' + actionId,
      argsDigest,
      call: { id: 'call-' + actionId, index, name: 'read', argumentsJson: '{}' },
    })),
  });
  const result = await withLockedTurn(db, deployment, turnId, (turn) => register(turn, request));
  if (!policy) expect(result.actions.map((a) => a.status)).toEqual(ids.map(() => 'pending'));
  const approve = (actionId: string, commandId = 'approve-' + actionId) =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      decide(turn, actionId, { version: 1, commandId, decision: 'approve' }, userId),
    );
  const sync = () =>
    store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch: 1n,
        lastApplied: 1n,
        historyRev: 1n,
        workerId: 'worker',
        versions: acquired.plan?.versions,
      }),
    );
  return { approve, commit, sync, turnId, request, result };
}

async function dispatchOnce(turnId: string, actionId: string) {
  const input = create(ClaimRequestSchema, {
    turnId,
    epoch: 1n,
    claimId: 'claim-' + actionId,
    actionId,
    version: 2n,
    executor: 'browser',
    target: 'reader',
    argsDigest,
  });
  const run = () =>
    withLockedTurn(db, deployment, turnId, (turn) => claim(turn, deployment, input, true));
  const claims = await Promise.all([run(), run()]);
  expect(claims.filter((item) => !item.alreadyDispatched)).toHaveLength(1);
  return makeReceipt(
    actionId,
    'dispatch-' + actionId,
    'browser',
    'completed',
    '{"content":"ok"}',
    1,
    2,
  );
}
async function completeOnce(turnId: string, actionId: string) {
  const receipt = await dispatchOnce(turnId, actionId);
  const deliver = () =>
    withLockedTurn(db, deployment, turnId, async (turn) =>
      record(turn, await lockAction(turn, actionId), receipt),
    );
  expect((await deliver()).response.duplicate).toBe(false);
  expect((await deliver()).response.duplicate).toBe(true);
  expect(
    await db
      .select({ id: toolResults.actionId })
      .from(toolResults)
      .where(eq(toolResults.actionId, actionId)),
  ).toHaveLength(1);
}

const successors = (turnId: string) =>
  db
    .select({ seq: agentLoopOutbox.acceptedSeq, ack: agentLoopOutbox.ackAt })
    .from(agentLoopOutbox)
    .where(and(eq(agentLoopOutbox.turnId, turnId), eq(agentLoopOutbox.kind, 'followUp')));
const statuses = () =>
  db
    .select({ id: toolRequests.id, status: toolRequests.status })
    .from(toolRequests)
    .where(eq(toolRequests.registrationId, 'reg'))
    .orderBy(toolRequests.id);

describe('manifest constraints', () => {
  it('rejects the complete burst before requesting approvals', async () => {
    await expect(propose(Array.from({ length: 51 }, (_, i) => B + i))).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
    expect(await statuses()).toEqual([]);
  });
  it('preserves all 50 calls at the burst limit', async () => {
    const { result } = await propose(Array.from({ length: 50 }, (_, i) => B + i));
    expect(result.actions).toHaveLength(50);
  });

  it('counts capped calls once across registrations, arguments and retransmission', async () => {
    const { turnId, request, result, approve } = await propose([B], { maxCallsPerOperation: 2 });
    const again = () => withLockedTurn(db, deployment, turnId, (turn) => register(turn, request));
    expect((await again()).actions).toEqual(result.actions);
    const next = (index: number) => {
      const arg = JSON.stringify({ query: 'rephrased ' + index });
      return withLockedTurn(db, deployment, turnId, (turn) =>
        register(
          turn,
          create(RegisterRequestSchema, {
            ...request,
            registrationId: 'run-' + index,
            proposals: [
              {
                ...request.proposals[0],
                actionId: D + index,
                iterationNo: index,
                attemptId: 'model-' + index,
                argsDigest: Buffer.from(sha256(arg), 'hex'),
                dispatchId: 'dispatch-' + D + index,
                call: {
                  ...request.proposals[0].call!,
                  id: 'call-' + index,
                  name: 'read',
                  argumentsJson: arg,
                },
              },
            ],
          }),
        ),
      );
    };
    expect((await next(2)).actions[0].status).toBe('pending');
    expect((await next(3)).actions[0]).toMatchObject({ status: 'limited', version: 1n });
    await expect(approve(D + '3')).rejects.toBeDefined();
    expect(
      await db
        .select({ id: toolResults.id })
        .from(toolResults)
        .where(eq(toolResults.actionId, D + '3')),
    ).toHaveLength(0);
  });

  it('applies the cap inside one batch and preserves other approvals', async () => {
    const { result, approve, turnId } = await propose([B, D], { maxCallsPerOperation: 1 });
    expect(result.actions.map((a) => a.status)).toEqual(['pending', 'limited']);
    await approve(B);
    await dispatchOnce(turnId, B);
    expect(await statuses()).toEqual([
      { id: B, status: 'claimed' },
      { id: D, status: 'limited' },
    ]);
  });

  it('does not allow an out-of-order browser claim after reverse approval', async () => {
    const { turnId, approve } = await propose([D, B], { ordered: true });
    await approve(B);
    await expect(dispatchOnce(turnId, B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await approve(D);
    const first = await dispatchOnce(turnId, D);
    await expect(dispatchOnce(turnId, B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await withLockedTurn(db, deployment, turnId, async (turn) =>
      record(turn, await lockAction(turn, D), first),
    );
    await dispatchOnce(turnId, B);
  });
});

describe('durable approval ordering', () => {
  const stop = (turnId: string) =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      submitCommand(turn, { commandId: 'stop', kind: 'stop' }, userId),
    );
  it('blocks approval, dispatch and unsolicited receipts when stop takes the lock first', async () => {
    const { turnId, approve, commit } = await propose();
    await stop(turnId);
    await expect(approve(B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await expect(dispatchOnce(turnId, B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await commit(2n);
    const fake = makeReceipt(B, 'dispatch-' + B, 'browser', 'completed', '{}', 1, 2);
    await expect(
      withLockedTurn(db, deployment, turnId, async (turn) =>
        record(turn, await lockAction(turn, B), fake),
      ),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await statuses()).toEqual([{ id: B, status: 'cancelled' }]);
    expect(await successors(turnId)).toEqual([]);
  });
  it.each([false, true])(
    'retains an authentic result after stop without a new turn (already closed=%s)',
    async (closed) => {
      const { turnId, approve, commit } = await propose();
      await approve(B);
      const receipt = await dispatchOnce(turnId, B);
      await stop(turnId);
      if (closed) {
        await commit(3n);
        expect(await statuses()).toEqual([{ id: B, status: 'unknown' }]);
      }
      const deliver = (value = receipt) =>
        withLockedTurn(db, deployment, turnId, async (turn) =>
          record(turn, await lockAction(turn, B), value),
        );
      await expect(deliver({ ...receipt, dispatchId: 'foreign' })).rejects.toMatchObject({
        code: Code.InvalidArgument,
      });
      await expect(deliver()).resolves.toMatchObject({
        eventId: undefined,
        response: { duplicate: false, acceptedSeq: 3n },
      });
      if (!closed) await commit(3n);
      await expect(deliver()).resolves.toMatchObject({
        response: { duplicate: true, acceptedSeq: 3n },
      });
      await expect(
        deliver(makeReceipt(B, 'dispatch-' + B, 'other', 'failed', '{}', 2, 3)),
      ).rejects.toMatchObject({ code: Code.AlreadyExists });
      expect(await statuses()).toEqual([{ id: B, status: 'completed' }]);
      expect(await successors(turnId)).toEqual([]);
      expect(
        await db
          .select({ id: toolResults.actionId })
          .from(toolResults)
          .where(eq(toolResults.actionId, B)),
      ).toHaveLength(1);
      expect(
        await db.select({ id: commands.id }).from(commands).where(eq(commands.turnId, turnId)),
      ).toHaveLength(3);
      expect(
        await db
          .select({ status: agentOperations.status })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId)),
      ).toEqual([{ status: 'interrupted' }]);
    },
  );
  it('rejects a second group with disjoint actions reusing the same registration ID', async () => {
    const { turnId, request } = await propose();
    const changed = create(RegisterRequestSchema, {
      ...request,
      proposals: [
        {
          ...request.proposals[0],
          actionId: D,
          dispatchId: 'second-dispatch',
          call: { ...request.proposals[0].call!, id: 'new-call' },
        },
      ],
    });
    await expect(
      withLockedTurn(db, deployment, turnId, (turn) => register(turn, changed)),
    ).rejects.toMatchObject({ code: Code.AlreadyExists });
    expect(await statuses()).toEqual([{ id: B, status: 'pending' }]);
  });

  it('matches a full cold replay to bounded suffix reads on either side of the window', async () => {
    const { turnId } = await propose();
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      for (let i = 1; i <= 66; i++) {
        await submitCommand(
          turn,
          { kind: 'steer', commandId: 'steer-' + i, text: 'instruction ' + i },
          userId,
        );
      }
      const all = await readCommands(turn, 1n);
      expect(all).toHaveLength(66);
      expect(all.at(-1)).toMatchObject({ seq: 67n, text: 'instruction 66' });
      for (const applied of [2, 3, 4, 66, 67])
        expect(await readCommands(turn, BigInt(applied))).toEqual(all.slice(applied - 1));
    });
  });
  it('reads a contiguous command suffix across receipt storage formats and refuses a missing decision', async () => {
    const { turnId, approve, sync } = await propose();
    await approve(B);
    await completeOnce(turnId, B);
    const first = (await sync()).commands;
    expect(first).toMatchObject([
      { seq: 2n, kind: 'decision' },
      { seq: 3n, kind: 'receipt', action: { receipt: { actionId: B } } },
    ]);
    const inputs = await db
      .select({ id: commands.id, seq: commands.seq })
      .from(commands)
      .where(eq(commands.turnId, turnId))
      .orderBy(commands.seq);
    // Previous versions used the action as parent and stored no position.
    await db
      .update(asyncTasks)
      .set({ parentId: actionKey(B), metadata: sql`${asyncTasks.metadata}-'resultKey'` })
      .where(eq(asyncTasks.id, inputs[2].id));
    expect((await sync()).commands).toEqual(first);
    await db.delete(asyncTasks).where(eq(asyncTasks.id, inputs[1].id));
    await expect(sync()).rejects.toMatchObject({ code: Code.InvalidArgument });
  });

  it('prevents an old close after approval even when the wake is lost', async () => {
    const { turnId, approve, commit, sync } = await propose();
    expect((await approve(B)).result).toMatchObject({ acceptedSeq: 2 });
    await expect(commit(1n)).rejects.toMatchObject({ code: Code.Aborted });
    expect((await sync()).commands).toMatchObject([
      { seq: 2n, kind: 'decision', action: { status: 'approved' } },
    ]);
    await completeOnce(turnId, B);
    await commit(3n);
    expect(await successors(turnId)).toEqual([]);
    expect(await statuses()).toEqual([{ id: B, status: 'completed' }]);
  });
  it.each(['reject', 'expire'])(
    'closes the pending card after seal without a new run on %s',
    async (decision) => {
      const { turnId, commit } = await propose();
      await commit(1n, 1n, { actionId: B, callId: 'call-' + B });
      const card = async () =>
        db
          .select({ state: messagePlugins.state })
          .from(messagePlugins)
          .where(eq(messagePlugins.toolCallId, 'call-' + B));
      expect(await card()).toMatchObject([{ state: { status: 'pending_approval' } }]);
      const reject = (text = 'declined') =>
        withLockedTurn(db, deployment, turnId, (turn) =>
          decide(
            turn,
            B,
            { commandId: 'reject-' + B, version: 1, decision: 'reject', text },
            userId,
          ),
        );
      if (decision === 'reject') {
        expect((await reject()).result).toMatchObject({ acceptedSeq: 2, duplicate: false });
        expect((await reject()).result).toMatchObject({ acceptedSeq: 2, duplicate: true });
        await expect(reject('other')).rejects.toMatchObject({ code: Code.AlreadyExists });
      } else {
        await withLockedTurn(db, deployment, turnId, (turn) => expireAction(turn, [B], true));
        await expect(reject()).rejects.toMatchObject({ code: Code.FailedPrecondition });
      }
      expect(await successors(turnId)).toEqual([]);
      expect(await card()).toMatchObject([
        { state: { status: decision === 'reject' ? 'rejected' : 'expired' } },
      ]);
      await withLockedTurn(db, deployment, turnId, async (turn) =>
        expect(turn.state.pendingCount).toBe(0),
      );
      const view = await withLockedTurn(db, deployment, turnId, (turn) =>
        snapshot(turn, deployment, { userId }),
      );
      expect(view.pendingFollowUp).toBe(false);
      await drainOutbox(db, deployment);
      expect(
        await db
          .select({ id: agentOperations.id })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId)),
      ).toEqual([{ id: turnId }]);
    },
  );
  it('starts one successor after a late approval and a lost scheduler lease', async () => {
    const { turnId, approve, commit } = await propose();
    await commit(1n);
    const decisions = await Promise.allSettled([approve(B), approve(B, 'other-window')]);
    expect(decisions.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(await successors(turnId)).toEqual([{ seq: 2, ack: null }]);
    const event = and(eq(agentLoopOutbox.turnId, turnId), eq(agentLoopOutbox.kind, 'followUp'));
    // Simulate process loss after claiming the event, before creating a turn.
    await db
      .update(agentLoopOutbox)
      .set({ attempts: 1, nextAt: new Date(0) })
      .where(event);
    await Promise.all([drainOutbox(db, deployment), drainOutbox(db, deployment)]);
    const [source] = await db
      .select({ id: commands.successorTurnId })
      .from(commands)
      .where(and(eq(commands.turnId, turnId), eq(commands.seq, 2)));
    expect(source.id).toBeTruthy();
    expect(source.id).not.toBe(turnId);
    const next = source.id!;
    const original = registeredTools(turnId, 'reg');
    expect(await db.select({ owner: original.ownerTurn }).from(original)).toEqual([
      { owner: next },
    ]);
    expect(await db.select().from(registeredTools(next, 'reg'))).toEqual([]);
    expect(await successors(turnId)).toEqual([{ seq: 2, ack: expect.any(Date) }]);
    // Losing acknowledgement after startup must not reserve another fee or run.
    await db
      .update(agentLoopOutbox)
      .set({ ackAt: null, nextAt: new Date(0) })
      .where(event);
    await drainOutbox(db, deployment);
    expect(await successors(turnId)).toEqual([{ seq: 2, ack: expect.any(Date) }]);
    const fresh = new TurnStore(db, deployment);
    expect((await fresh.acquire(acquireRequest(next, 2n))).originActionId).toBe(B);
    await completeOnce(next, B);
    expect(
      await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.userId, userId)),
    ).toHaveLength(2);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });
  it('expires only the unresolved card after close and never schedules an empty turn', async () => {
    const { turnId, approve, commit } = await propose([B, D]);
    await approve(D);
    await completeOnce(turnId, D);
    await commit(3n);
    await changeTool(db, B, { deadline: new Date(0) });
    await db
      .update(agentLoopOutbox)
      .set({ nextAt: new Date(0) })
      .where(and(eq(agentLoopOutbox.turnId, turnId), eq(agentLoopOutbox.kind, 'deadline')));
    await drainOutbox(db, deployment);
    await drainOutbox(db, deployment);
    await expect(approve(B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await statuses()).toEqual([
      { id: B, status: 'expired' },
      { id: D, status: 'completed' },
    ]);
    expect(await successors(turnId)).toEqual([]);
    expect(
      await db.select({ id: commands.id }).from(commands).where(eq(commands.turnId, turnId)),
    ).toHaveLength(3);
  });
});
