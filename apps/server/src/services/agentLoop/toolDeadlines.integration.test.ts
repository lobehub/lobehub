import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentInterventions,
  agentOperations,
  agents,
  messagePlugins,
  messages,
  users,
} from '@/database/schemas';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { claim, expireAction, makeReceipt, record } from './actions';
import { lockAction } from './actionState';
import { deliverDeadline } from './deadlines';
import { changeTool, readTool } from './execution/toolRequests';
import { loadSpine } from './loadSpine';
import { saveProgress } from './progress';
import { decide as acceptDecision, decideForOwner, pendingDecisions } from './successor';
import { closeToolCard } from './toolCard';
import { withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createParkFixture,
  createTurnFixture,
  registerBrowserFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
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
const agentId = 'loop-deadline-agent';
const userId = 'loop-deadline-user';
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
  'tpc_loop_deadline',
  'msg_loop_deadline_user',
  'msg_loop_deadline_reply',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const card = async () =>
  (
    await db
      .select({
        content: messages.content,
        intervention: messagePlugins.intervention,
        metadata: messages.metadata,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messages.id, messagePlugins.id))
      .where(eq(messagePlugins.toolCallId, 'call'))
  )[0];
const review = async (turnId: string) =>
  (
    await db
      .select({ status: agentInterventions.status })
      .from(agentInterventions)
      .where(eq(agentInterventions.operationId, turnId))
  )[0].status;
const commands = (turnId: string) =>
  [...(runtimeFixture.commands.get(turnId)?.values() ?? [])].map((entry) => entry.command);
const setDeadline = (turnId: string, actionId: string, at: number) =>
  withLockedTurn(db, deployment, turnId, (turn) =>
    changeTool(turn.db, actionId, { deadline: new Date(at) }, turnId),
  );
const due = (turnId: string, actionId: string) =>
  deliverDeadline(db, deployment, turnId, { kind: 'action', actionId });

const decide = (turnId: string, actionId: string, decision: 'approve' | 'reject', text?: string) =>
  decideForOwner(
    db,
    deployment,
    turnId,
    actionId,
    { version: 1, decision, commandId: decision, text },
    userId,
    async () => {},
  );

describe('what later turns read about a call', () => {
  const follow = async () => {
    const next = await send({
      appContext: { topicId: 'tpc_loop_deadline' },
      commandId: 'message-2',
      clientIds: {
        topicId: 'tpc_loop_deadline',
        userMessageId: 'msg_loop_deadline_user_2',
        assistantMessageId: 'msg_loop_deadline_reply_2',
      },
      prompt: 'next question',
    });
    return store.acquire(acquireRequest(next.operationId, BigInt(next.generation!)));
  };

  it.each(['reject', 'expire'])('includes an outcome after the turn ended (%s)', async (kind) => {
    const { turnId, actionId, commit } = await registerBrowserFixture(
      db,
      deployment,
      fixture,
      false,
    );
    await commit(1n);
    if (kind === 'reject') await decide(turnId, actionId, 'reject', 'too risky');
    else {
      await setDeadline(turnId, actionId, 0);
      await due(turnId, actionId);
    }
    const { messages: input } = await follow();
    const update = input.findIndex((message) => message.name === 'read' && message.role === 'user');
    if (kind === 'reject')
      expect((await card()).content).toBe('User reject this tool calling with reason: too risky');
    expect(input[update].content).toBe('Tool update for read (call): ' + (await card()).content);
    expect(input[update + 1].content).toContain('next question');
    expect(input.find((message) => message.role === 'tool')?.content).toContain('pending_approval');
  });

  it.each([true, false])(
    'repeats the result which the model received directly (waitInTurn=%s)',
    async (waitInTurn) => {
      const { turnId, acquired, actionId, argsDigest, dispatch } = await registerBrowserFixture(
        db,
        deployment,
        fixture,
        waitInTurn,
      );
      await decide(turnId, actionId, 'approve');
      const request = create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'claim',
        actionId,
        version: 2n,
        executor: 'browser',
        target: 'reader',
        argsDigest,
      });
      await withLockedTurn(db, deployment, turnId, (turn) =>
        claim(turn, deployment, request, true),
      );
      const receipt = makeReceipt(actionId, 'dispatch', 'r', 'completed', '{"content":"ok"}', 1, 2);
      await withLockedTurn(db, deployment, turnId, async (turn) =>
        record(turn, await lockAction(turn, actionId), receipt),
      );
      const attempt = { attemptId: 'model-2', requestKey: 'request2', iterationNo: 2 };
      await dispatch(
        create(StreamModelRequestSchema, {
          ...attempt,
          turnId,
          epoch: 1n,
          model: acquired.model,
          provider: acquired.provider,
          plan: acquired.plan,
          planDigest: 'digest2',
        }),
      );
      const { messageId } = await saveProgress(
        db,
        deployment,
        create(SaveProgressRequestSchema, {
          turnId,
          epoch: 1n,
          historyRev: acquired.historyRev,
          registrationId: 'run-model-2',
          versions: acquired.plan?.versions,
          run: {
            ...attempt,
            model: acquired.model,
            provider: acquired.provider,
            inputs: [
              {
                role: 'tool',
                id: actionId + '/4',
                toolCallId: 'call',
                name: 'read',
                content: 'ok',
              },
            ],
            response: { role: 'assistant', id: 'response-2', content: 'done' },
          },
        }),
      );
      const row = { topicId: 'tpc_loop_deadline', userId, workspaceId: null };
      // The fixture model declares no tool support.
      const history = await loadSpine({ db, row, state: {} }, undefined, messageId);
      expect(history.slice(-3).map((message) => [message.role, message.content])).toEqual([
        ['assistant', ''],
        ['tool', 'ok'],
        ['assistant', 'done'],
      ]);
    },
  );
});

describe('tool deadlines', () => {
  it('closes an expired card in a running turn and tells the model why', async () => {
    const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
    await setDeadline(turnId, actionId, 0);
    await due(turnId, actionId);
    const shown = await card();
    expect(shown.content).toBe(
      'The request was not answered in time and has expired. The tool was not executed.',
    );
    // Nobody cancelled it, so the card only says that the call has ended.
    expect(shown.intervention).toMatchObject({
      rejectedReason: 'session_ended',
      status: 'aborted',
    });
    expect(commands(turnId)).toMatchObject([
      { kind: 'expire', action: { status: 'expired', decisionContent: shown.content } },
    ]);
    expect(await review(turnId)).toBe('timed_out');
  });

  it.each(['running', 'committed'])(
    'finishes an interrupted expiry exactly once (%s)',
    async (phase) => {
      const { turnId, actionId, commit } = await registerBrowserFixture(
        db,
        deployment,
        fixture,
        false,
      );
      if (phase === 'committed') await commit(1n);
      await setDeadline(turnId, actionId, 0);
      await expect(
        withLockedTurn(db, deployment, turnId, async (turn) => {
          await expireAction(turn, [actionId]);
          throw new Error('The database connection was lost');
        }),
      ).rejects.toThrow('The database connection was lost');
      // Redis already holds the new state. The database transaction rolled back.
      expect((await readTool(db, turnId, actionId))?.status).toBe('expired');
      expect(await review(turnId)).toBe('pending');
      for (let i = 0; i < 2; i++) {
        await due(turnId, actionId);
        expect(await review(turnId)).toBe('timed_out');
        expect((await card()).metadata).toMatchObject({
          loopAction: { status: 'expired', version: 2 },
        });
        await withLockedTurn(db, deployment, turnId, async (turn) =>
          expect(turn.state.pendingCount).toBe(0),
        );
        expect(commands(turnId)).toHaveLength(phase === 'running' ? 1 : 0);
      }
    },
  );

  it.each([true, false])(
    'says who ended the call when a turn ends (stopped: %s)',
    async (stopped) => {
      const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
      await withLockedTurn(db, deployment, turnId, async (turn) => {
        const stored = await lockAction(turn, actionId);
        await closeToolCard(
          { ...turn, state: { ...turn.state, stopRequested: stopped } },
          { ...stored, status: 'cancelled', version: 2 },
        );
      });
      const { intervention } = await card();
      expect(intervention?.status).toBe('aborted');
      expect(intervention?.rejectedReason).toBe(stopped ? undefined : 'session_ended');
    },
  );

  it('applies an accepted decision before a deadline that passed meanwhile', async () => {
    const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
    const { resolutionId } = await withLockedTurn(db, deployment, turnId, async (turn) => {
      const { eventId } = await acceptDecision(
        turn,
        actionId,
        {
          version: 1,
          decision: 'reject',
          commandId: 'reject',
          text: 'no',
        },
        userId,
        turn,
      );
      return { resolutionId: eventId };
    });
    expect(resolutionId).toBeDefined();
    await setDeadline(turnId, actionId, 0);
    await due(turnId, actionId);
    expect(await readTool(db, turnId, actionId)).toMatchObject({ status: 'rejected', version: 2 });
    expect(await pendingDecisions(db, turnId)).toEqual([]);
    expect(commands(turnId).map((command) => command.kind)).toEqual(['decision']);
  });

  it('measures the execution time from the claim, not from the proposal', async () => {
    const { turnId, actionId, argsDigest } = await registerBrowserFixture(db, deployment, fixture);
    await setDeadline(turnId, actionId, Date.now() + 5000);
    await decide(turnId, actionId, 'approve');
    const { expiresAtMs } = await withLockedTurn(db, deployment, turnId, (turn) =>
      claim(
        turn,
        deployment,
        create(ClaimRequestSchema, {
          turnId,
          epoch: 1n,
          claimId: 'claim',
          actionId,
          version: 2n,
          executor: 'browser',
          target: 'reader',
          argsDigest,
        }),
        true,
      ),
    );
    expect(Number(expiresAtMs)).toBeGreaterThan(Date.now() + 55_000);
    // The alarm moves with it, and the old one cannot end the running tool.
    await due(turnId, actionId);
    expect((await readTool(db, turnId, actionId))?.status).toBe('claimed');
    const alarms = [...runtimeFixture.scheduled.values()].filter(
      (entry) => JSON.parse(Buffer.from(entry.payload).toString()).handoff?.actionId === actionId,
    );
    expect(alarms.map((entry) => entry.dueAtMs)).toEqual([expiresAtMs]);
    await setDeadline(turnId, actionId, 0);
    await due(turnId, actionId);
    expect((await readTool(db, turnId, actionId))?.status).toBe('unknown');
    expect(await card()).toMatchObject({
      content: expect.stringContaining('may still have taken effect'),
      intervention: { status: 'approved' },
    });
  });

  it('does not wait for a day until a client runs an approved call', async () => {
    const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
    await setDeadline(turnId, actionId, Date.now() + 86_400_000);
    await decide(turnId, actionId, 'approve');
    const { park } = createParkFixture(turnId, actionId);
    park.seenSeq = 2n;
    park.recovery!.lastApplied = 2n;
    park.deadlineMs = BigInt(Date.now() + 86_400_000);
    expect((await store.park(park)).parked).toBe(true);
    // The user approved the call and closed the page.
    const waiting = (await readTool(db, turnId, actionId))!;
    expect(waiting.status).toBe('approved');
    expect(waiting.deadline.getTime()).toBeGreaterThan(Date.now() + 55_000);
    expect(waiting.deadline.getTime()).toBeLessThan(Date.now() + 125_000);
    const alarms = [...runtimeFixture.scheduled.values()].filter(
      (entry) => JSON.parse(Buffer.from(entry.payload).toString()).handoff?.actionId === actionId,
    );
    expect(alarms.map((entry) => Number(entry.dueAtMs))).toEqual([waiting.deadline.getTime()]);
    await setDeadline(turnId, actionId, 0);
    await due(turnId, actionId);
    expect((await readTool(db, turnId, actionId))?.status).toBe('expired');
    expect(commands(turnId).at(-1)).toMatchObject({ kind: 'expire' });
  });

  it('keeps an open request when the turn stops waiting for it', async () => {
    const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
    await setDeadline(turnId, actionId, Date.now() + 86_400_000);
    const { park } = createParkFixture(turnId, actionId);
    expect((await store.park(park)).parked).toBe(true);
    await deliverDeadline(db, deployment, turnId, { kind: 'wait', parkId: 'park', epoch: 1 });
    expect((await readTool(db, turnId, actionId))?.status).toBe('pending');
    expect(await review(turnId)).toBe('pending');
    // The worker resumes to finish the turn.
    expect(commands(turnId)).toMatchObject([{ kind: 'invalidate' }]);
    const [operation] = await db
      .select({ status: agentOperations.status })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(operation.status).toBe('running');
  });
});
