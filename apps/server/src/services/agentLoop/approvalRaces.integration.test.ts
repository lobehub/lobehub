import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { and, eq, ne, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import * as topicUsage from '@/database/models/topicUsage';
import {
  agentOperations,
  agents,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { claim, expireAction, makeReceipt, record, register } from './actions';
import { lockAction } from './actionState';
import { clearDeliveries } from './delivery.testHelper';
import { connection } from './execution';
import { registerRequest } from './execution/modelRequests';
import { changeTool, listTurnTools, readTool, registeredTools } from './execution/toolRequests';
import { notifyFollowUp, submitCommand } from './inbox';
import { drainOutbox } from './outbox';
import { reconcileStarts, repairDecisions } from './outboxClaims';
import { storePlan } from './plan';
import { saveProgress } from './progress';
import { sha256 } from './state';
import { decideForOwner, decisionPage } from './successor';
import { readCommands, readPlan, withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  installBrowserTool,
  runtimeFixture,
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
      'execution.redis.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'switch.v1',
      'trace.v1',
    ]),
  ),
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
let originalTurnId: string;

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
  originalTurnId = turnId;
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
      attemptId: 'model-1',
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
  const result = await saveProgress(
    db,
    deployment,
    create(SaveProgressRequestSchema, {
      turnId,
      epoch: 1n,
      historyRev: acquired.historyRev,
      registrationId: request.registrationId,
      versions: request.versions,
      proposals: request.proposals,
      run: {
        attemptId: 'model-1',
        iterationNo: 1,
        requestKey: 'request1',
        model: acquired.model,
        provider: acquired.provider,
        response: {
          role: 'assistant',
          id: 'response-1',
          toolCalls: request.proposals.map((p) => p.call!),
        },
      },
    }),
  );
  if (!policy) expect(result.actions.map((a) => a.status)).toEqual(ids.map(() => 'pending'));
  const approve = (actionId: string, commandId = 'approve-' + actionId) =>
    decideForOwner(
      db,
      deployment,
      turnId,
      actionId,
      { version: 1, commandId, decision: 'approve' },
      userId,
      async () => {},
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
  return { acquired, approve, commit, sync, turnId, request, result };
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
  expect((await readTool(db, turnId, actionId))?.receipt).toBeDefined();
}

const successors = (turnId: string) =>
  db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(and(eq(agentOperations.userId, userId), ne(agentOperations.id, turnId)));
const statuses = async () =>
  (await listTurnTools(db, originalTurnId))
    .map(({ id, status }) => ({ id, status }))
    .sort((a, b) => a.id.localeCompare(b.id));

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
    expect((await readTool(db, turnId, D + '3'))?.receipt).toBeFalsy();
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
      expect((await readTool(db, turnId, B))?.receipt).toBeDefined();
      expect(runtimeFixture.heads.get(turnId)?.acceptedSeq).toBe(3n);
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
    for (let i = 1; i <= 66; i++) await notifyFollowUp(db, turnId, 'steer-' + i, userId, 'steer');
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const all = await readCommands(turn, 1n);
      expect(all).toHaveLength(66);
      expect(all.at(-1)).toMatchObject({ seq: 67n, kind: 'followUps' });
      for (const applied of [2, 3, 4, 66, 67])
        expect(await readCommands(turn, BigInt(applied))).toEqual(all.slice(applied - 1));
    });
  });
  it('reads a contiguous command suffix in execution storage and refuses a missing decision', async () => {
    const { turnId, approve, sync } = await propose();
    await approve(B);
    await completeOnce(turnId, B);
    const first = (await sync()).commands;
    expect(first).toMatchObject([
      { seq: 2n, kind: 'decision' },
      { seq: 3n, kind: 'receipt', action: { receipt: { actionId: B } } },
    ]);
    runtimeFixture.commands.get(turnId)!.delete('approve-' + B);
    await expect(sync()).rejects.toMatchObject({ code: Code.FailedPrecondition });
  });

  it.each(['before', 'after'])(
    'repairs a lost decision %s Redis acceptance while fencing Commit',
    async (mode) => {
      const { turnId, approve, commit, sync } = await propose();
      const client = connection(db).dispatch;
      const append = client.append.bind(client);
      const lost = vi.spyOn(client, 'append').mockImplementationOnce(async (input) => {
        if (mode === 'after') await append(input);
        throw new Error('lost delivery');
      });
      try {
        await approve(B);
        await expect(commit(mode === 'before' ? 1n : 2n)).rejects.toMatchObject({
          code: Code.Aborted,
        });
        expect(await decisionPage(db, 'other-cluster')).toEqual([]);
        const page = await decisionPage(db, deployment.LOOP_DEPLOYMENT_ID);
        expect(page).toHaveLength(1);
        expect(
          await decisionPage(db, deployment.LOOP_DEPLOYMENT_ID, {
            id: page[0].id,
            at: page[0].cursorAt,
          }),
        ).toEqual([]);
        await repairDecisions(db, deployment);
        expect(await decisionPage(db, deployment.LOOP_DEPLOYMENT_ID)).toEqual([]);
        expect((await sync()).commands).toMatchObject([
          { seq: 2n, kind: 'decision', action: { status: 'approved' } },
        ]);
        await completeOnce(turnId, B);
        await commit(3n);
        expect(await statuses()).toEqual([{ id: B, status: 'completed' }]);
      } finally {
        lost.mockRestore();
      }
    },
  );
  it('prevents an old close after approval even when the wake is lost', async () => {
    const { turnId, approve, commit, sync } = await propose();
    expect(await approve(B)).toMatchObject({ acceptedSeq: 2 });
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
          .select({ intervention: messagePlugins.intervention })
          .from(messagePlugins)
          .where(eq(messagePlugins.toolCallId, 'call-' + B));
      expect(await card()).toMatchObject([{ intervention: { status: 'pending' } }]);
      const reject = (text = 'declined') =>
        decideForOwner(
          db,
          deployment,
          turnId,
          B,
          { commandId: 'reject-' + B, version: 1, decision: 'reject', text },
          userId,
          async () => {},
        );
      if (decision === 'reject') {
        expect(await reject()).toMatchObject({ acceptedSeq: 2, duplicate: false });
        expect(await reject()).toMatchObject({ acceptedSeq: 2, duplicate: true });
        await expect(reject('other')).rejects.toMatchObject({ code: Code.AlreadyExists });
        const [answer] = await db
          .select({ content: messages.content })
          .from(messages)
          .innerJoin(messagePlugins, eq(messages.id, messagePlugins.id))
          .where(eq(messagePlugins.toolCallId, 'call-' + B));
        expect(answer.content).toBe('User reject this tool calling with reason: declined');
      } else {
        await withLockedTurn(db, deployment, turnId, (turn) =>
          expireAction(turn, [B], { mode: 'all' }),
        );
        await expect(reject()).rejects.toMatchObject({ code: Code.FailedPrecondition });
      }
      expect(await successors(turnId)).toEqual([]);
      expect(await card()).toMatchObject([
        { intervention: { status: decision === 'reject' ? 'rejected' : 'aborted' } },
      ]);
      await withLockedTurn(db, deployment, turnId, async (turn) =>
        expect(turn.state.pendingCount).toBe(0),
      );
      const view = await withLockedTurn(db, deployment, turnId, (turn) =>
        snapshot(turn, deployment, { userId }),
      );
      expect(view.pendingActions).toEqual([]);
      await drainOutbox(db, deployment);
      expect(
        await db
          .select({ id: agentOperations.id })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId)),
      ).toEqual([{ id: turnId }]);
    },
  );
  it.each(['approve', 'reject'] as const)(
    'routes a late %s to the already active turn without creating a third',
    async (decision) => {
      const { turnId, commit } = await propose();
      await commit(1n, 1n, { actionId: B, callId: 'call-' + B });
      const topicId = 'tpc_loop_approval';
      const next = await send({
        appContext: { topicId },
        commandId: 'message-2',
        clientIds: {
          topicId,
          userMessageId: 'msg_race_second_user',
          assistantMessageId: 'msg_race_second_asst',
        },
      });
      await installBrowserTool(db, deployment, next.operationId, true, false);
      await store.acquire(acquireRequest(next.operationId, BigInt(next.generation!)));
      const decide = () =>
        decideForOwner(
          db,
          deployment,
          turnId,
          B,
          {
            version: 1,
            commandId: 'late-' + B,
            decision,
            ...(decision === 'reject' && { text: ' wrong file ' }),
          },
          userId,
          async () => {},
        );
      expect(await decide()).toMatchObject({
        turnId: next.operationId,
        duplicate: false,
        acceptedSeq: 2,
      });
      expect(await decide()).toMatchObject({
        turnId: next.operationId,
        duplicate: true,
        acceptedSeq: 2,
      });
      expect(await successors(turnId)).toEqual([{ id: next.operationId }]);
      expect((await readTool(db, turnId, B))?.ownerTurn).toBe(next.operationId);
      expect(
        [...runtimeFixture.commands.get(next.operationId)!.values()].map((x) => x.command.kind),
      ).toEqual(['decision']);
      if (decision === 'approve') await completeOnce(next.operationId, B);
      else {
        const command = [...runtimeFixture.commands.get(next.operationId)!.values()][0].command;
        // The reason alone would read as the output of the tool.
        expect(command.action?.decisionContent).toBe(
          'User reject this tool calling with reason: wrong file',
        );
        expect(command.action?.receipt).toBeUndefined();
        await expect(dispatchOnce(next.operationId, B)).rejects.toBeDefined();
      }
    },
  );
  describe('a late decision that cannot be handed over', () => {
    const card = async () =>
      (
        await db
          .select({ content: messages.content, intervention: messagePlugins.intervention })
          .from(messagePlugins)
          .innerJoin(messages, eq(messages.id, messagePlugins.id))
          .where(eq(messagePlugins.toolCallId, 'call-' + B))
      )[0];
    const follow = async (parent?: string) => {
      const topicId = 'tpc_loop_approval';
      const assistantMessageId = 'msg_race_second_asst';
      const next = await send({
        appContext: { topicId },
        commandId: 'message-2',
        clientIds: { topicId, userMessageId: 'msg_race_second_user', assistantMessageId },
      });
      // A regenerated answer hangs off the original question, beside the old one.
      if (parent)
        await db
          .update(messages)
          .set({ parentId: parent })
          .where(eq(messages.id, assistantMessageId));
      await store.acquire(acquireRequest(next.operationId, BigInt(next.generation!)));
      return next.operationId;
    };
    const kinds = (turnId: string) =>
      [...(runtimeFixture.commands.get(turnId)?.values() ?? [])].map((x) => x.command.kind);

    it.each(['missing', 'changed'])(
      'ends only that call when the tool is %s in the active turn',
      async (kind) => {
        const { turnId, approve, commit } = await propose();
        await commit(1n);
        const next = await follow();
        if (kind === 'changed') {
          await installBrowserTool(db, deployment, next, true, false);
          await withLockedTurn(db, deployment, next, async (turn) => {
            const plan = await readPlan(turn);
            plan.tools.find((t) => t.name === 'read')!.version = 2n;
            await storePlan(turn.db, next, turn.state.branchId!, plan);
          });
        }
        expect(await approve(B)).toMatchObject({ turnId, duplicate: false });
        expect((await readTool(db, turnId, B))?.status).toBe('expired');
        expect((await card()).content).toContain('definition, target or permission changed');
        expect(kinds(next)).toEqual([]);
        expect(await successors(turnId)).toEqual([{ id: next }]);
        await expect(approve(B, 'again')).rejects.toMatchObject({ code: Code.FailedPrecondition });
      },
    );

    it.each(['running', 'finished'])(
      'does not run a call from a replaced answer (new answer is %s)',
      async (phase) => {
        const { turnId, approve, commit } = await propose();
        await commit(1n);
        const next = await follow('msg_race_user');
        await installBrowserTool(db, deployment, next, true, false);
        if (phase === 'finished') {
          const [topic] = await db
            .select({ metadata: topics.metadata })
            .from(topics)
            .where(eq(topics.id, 'tpc_loop_approval'));
          const { runningOperation: _, ...metadata } = topic.metadata as Record<string, any>;
          Object.assign(metadata.loopBranch, {
            activeTurnId: null,
            tailMessageId: 'msg_race_second_asst',
          });
          await db.update(topics).set({ metadata }).where(eq(topics.id, 'tpc_loop_approval'));
        }
        await approve(B);
        expect((await readTool(db, turnId, B))?.status).toBe('expired');
        expect((await card()).content).toContain('has since been replaced');
        expect(kinds(next)).toEqual([]);
        expect(await successors(turnId)).toEqual([{ id: next }]);
      },
    );

    it.each(['approve', 'reject'] as const)(
      'keeps the card while another member is running the conversation (%s)',
      async (decision) => {
        const { turnId, commit } = await propose();
        await commit(1n);
        const next = await follow();
        await installBrowserTool(db, deployment, next, true, false);
        await db.insert(users).values({ id: 'loop-approval-colleague' });
        await db
          .update(agentOperations)
          .set({ userId: 'loop-approval-colleague' })
          .where(eq(agentOperations.id, next));
        try {
          await expect(
            decideForOwner(
              db,
              deployment,
              turnId,
              B,
              { version: 1, commandId: 'late', decision },
              userId,
              async () => {},
            ),
          ).rejects.toMatchObject({
            code: Code.FailedPrecondition,
            message: expect.stringContaining('Another member is running this conversation'),
          });
          expect((await readTool(db, turnId, B))?.status).toBe('pending');
          expect((await card()).intervention).toMatchObject({ status: 'pending' });
        } finally {
          await db.delete(agentOperations).where(eq(agentOperations.id, next));
          await db.delete(users).where(eq(users.id, 'loop-approval-colleague'));
        }
      },
    );
  });
  it('starts one successor after a late approval and a lost scheduler lease', async () => {
    const { turnId, approve, commit } = await propose();
    await commit(1n);
    const start = vi
      .spyOn(connection(db).dispatch, 'start')
      .mockRejectedValueOnce(new Error('Lost Start'));
    const decisions = await Promise.allSettled([approve(B), approve(B, 'other-window')]);
    expect(decisions.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const nextOperations = await successors(turnId);
    expect(nextOperations).toHaveLength(1);
    const next = nextOperations[0].id;
    expect(runtimeFixture.heads.has(next)).toBe(false);
    start.mockRestore();
    await db
      .update(agentOperations)
      .set({ createdAt: new Date(0) })
      .where(eq(agentOperations.id, next));
    await Promise.all([reconcileStarts(db, deployment), reconcileStarts(db, deployment)]);
    await drainOutbox(db, deployment);
    expect(runtimeFixture.heads.get(next)?.found).toBe(true);
    expect((await registeredTools(db, turnId, 'reg')).map((r) => r.ownerTurn)).toEqual([next]);
    expect(await registeredTools(db, next, 'reg')).toEqual([]);
    expect(await successors(turnId)).toEqual([{ id: next }]);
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
  it('records the same model facts on a successor as on the turn that asked', async () => {
    const { turnId, approve, commit } = await propose();
    await commit(1n);
    await approve(B);
    const [next] = await successors(turnId);
    const configs = await db
      .select({ config: agentOperations.modelRuntimeConfig, id: agentOperations.id })
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId));
    const config = (id: string) => configs.find((row) => row.id === id)?.config;
    expect(config(turnId)).toHaveProperty('mediaCapabilities');
    expect(config(next.id)).toEqual(config(turnId));
  });
  it('expires only the unresolved card after close and never schedules an empty turn', async () => {
    const { turnId, approve, commit } = await propose([B, D]);
    await approve(D);
    await completeOnce(turnId, D);
    await commit(3n);
    await withLockedTurn(db, deployment, turnId, (turn) =>
      changeTool(turn.db, B, { deadline: new Date(0) }, turnId),
    );
    for (const entry of runtimeFixture.scheduled.values()) {
      if (
        entry.turnId === turnId &&
        JSON.parse(Buffer.from(entry.payload).toString()).kind === 'deadline'
      )
        entry.dueAtMs = 0n;
    }
    await drainOutbox(db, deployment);
    await drainOutbox(db, deployment);
    await expect(approve(B)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await statuses()).toEqual([
      { id: B, status: 'expired' },
      { id: D, status: 'completed' },
    ]);
    expect(await successors(turnId)).toEqual([]);
    expect(runtimeFixture.heads.get(turnId)?.acceptedSeq).toBe(3n);
  });
});

// Only a server runs two transactions at the same time.
describe.skipIf(process.env.TEST_SERVER_DB !== '1')('locks', () => {
  const approve = () =>
    decideForOwner(
      db,
      deployment,
      originalTurnId,
      B,
      { commandId: 'approve', decision: 'approve', version: 1 },
      userId,
      async () => {},
    );
  /** Let the other transaction take every lock it can get before this one goes on. */
  const waitForBlocked = () =>
    vi.waitFor(
      async () => {
        const { rows } = await db.execute(
          sql`select pid from pg_locks where not granted and pid<>pg_backend_pid()`,
        );
        expect(rows.length).toBeGreaterThan(0);
      },
      { interval: 10, timeout: 3000 },
    );

  it('saves progress while an approval waits for the same turn', async () => {
    const { acquired, turnId } = await propose();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      registerRequest(turn, {
        attemptId: 'model-2',
        epoch: 1,
        iterationNo: 2,
        model: acquired.model,
        provider: acquired.provider,
        requestKey: 'request2',
        status: 'completed',
        turnId,
      } as Parameters<typeof registerRequest>[1]),
    );
    let decision: ReturnType<typeof approve> | undefined;
    const recompute = topicUsage.recomputeTopicUsage;
    vi.spyOn(topicUsage, 'recomputeTopicUsage').mockImplementationOnce(async (...args) => {
      decision = approve();
      decision.catch(() => {});
      await waitForBlocked();
      return recompute(...args);
    });
    await saveProgress(
      db,
      deployment,
      create(SaveProgressRequestSchema, {
        epoch: 1n,
        historyRev: acquired.historyRev,
        registrationId: 'second',
        run: {
          attemptId: 'model-2',
          iterationNo: 2,
          model: acquired.model,
          provider: acquired.provider,
          requestKey: 'request2',
          response: { content: 'more', id: 'response-2', role: 'assistant' },
        },
        turnId,
        versions: acquired.plan?.versions,
      }),
    );
    await expect(decision).resolves.toMatchObject({ turnId });
  });

  it('adds a message to a topic whose approval waits for the same turn', async () => {
    const { turnId } = await propose();
    let decision: ReturnType<typeof approve> | undefined;
    await withLockedTurn(db, deployment, turnId, async ({ db: tx, row }) => {
      decision = approve();
      decision.catch(() => {});
      await waitForBlocked();
      await tx.insert(messages).values({ role: 'assistant', topicId: row.topicId, userId });
    });
    await expect(decision).resolves.toMatchObject({ turnId });
  });
});
