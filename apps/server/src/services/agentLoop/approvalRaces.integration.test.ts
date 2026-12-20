import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopActions,
  agentLoopAdmissions,
  agentLoopInbox,
  agentLoopOutbox,
  agentLoopReceipts,
  agentOperations,
  agents,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { claim, decide, makeReceipt, record, register } from './actions';
import { lockAction } from './actionState';
import { submitCommand } from './inbox';
import { drainOutbox } from './outbox';
import { storePlan } from './plan';
import { sha256 } from './state';
import { readPlan, withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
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
  await db.insert(agents).values({ id: agentId, userId });
});
afterEach(async () => {
  await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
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
      runNo: 1,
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
      .select({ id: agentLoopReceipts.actionId })
      .from(agentLoopReceipts)
      .where(eq(agentLoopReceipts.actionId, actionId)),
  ).toHaveLength(1);
}

const successors = (turnId: string) =>
  db
    .select({ seq: agentLoopOutbox.acceptedSeq, ack: agentLoopOutbox.ackAt })
    .from(agentLoopOutbox)
    .where(and(eq(agentLoopOutbox.turnId, turnId), eq(agentLoopOutbox.kind, 'followUp')));
const statuses = () =>
  db
    .select({ id: agentLoopActions.id, status: agentLoopActions.status })
    .from(agentLoopActions)
    .where(eq(agentLoopActions.registrationId, 'reg'))
    .orderBy(agentLoopActions.id);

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
                runNo: index,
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
        .select({ id: agentLoopReceipts.id })
        .from(agentLoopReceipts)
        .where(eq(agentLoopReceipts.actionId, D + '3')),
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
          .select({ id: agentLoopReceipts.actionId })
          .from(agentLoopReceipts)
          .where(eq(agentLoopReceipts.actionId, B)),
      ).toHaveLength(1);
      expect(
        await db
          .select({ id: agentLoopInbox.id })
          .from(agentLoopInbox)
          .where(eq(agentLoopInbox.turnId, turnId)),
      ).toHaveLength(3);
      expect(
        await db
          .select({ status: agentOperations.status })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId)),
      ).toEqual([{ status: 'interrupted' }]);
    },
  );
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
      .select({ id: agentLoopInbox.successorTurnId })
      .from(agentLoopInbox)
      .where(and(eq(agentLoopInbox.turnId, turnId), eq(agentLoopInbox.seq, 2)));
    expect(source.id).toBeTruthy();
    expect(source.id).not.toBe(turnId);
    const next = source.id!;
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
    await db
      .update(agentLoopActions)
      .set({ deadline: new Date(0) })
      .where(eq(agentLoopActions.id, B));
    await drainOutbox(db, deployment);
    await drainOutbox(db, deployment);
    await expect(approve(B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await statuses()).toEqual([
      { id: B, status: 'expired' },
      { id: D, status: 'completed' },
    ]);
    expect(await successors(turnId)).toEqual([]);
    expect(
      await db
        .select({ id: agentLoopInbox.id })
        .from(agentLoopInbox)
        .where(eq(agentLoopInbox.turnId, turnId)),
    ).toHaveLength(3);
  });
});
