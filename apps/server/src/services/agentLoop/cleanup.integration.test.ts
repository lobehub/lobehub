import './recoveryMocks.testHelper';

import type { LoopReservation } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { SessionModel } from '@/database/models/session';
import { TopicModel } from '@/database/models/topic';
import { UserModel } from '@/database/models/user';
import { WorkspaceModel } from '@/database/models/workspace';
import { agentOperations, agents, chatGroups, sessions, topics, users } from '@/database/schemas';
import { type DeletionScope, registerLoopDeletion } from '@/database/utils/loopDeletion';

import { drainAdmissions, freezeSettlement } from './admission';
import { interruptedDuration } from './cleanup';
import { drainDeletedTurns, prepareDeletion } from './deletion';
import { connection, records } from './execution';
import {
  db,
  deployment,
  expireQueue,
  fixture,
  operation,
  send,
  store,
  topicId,
  userId,
} from './recovery.testHelper';
import { type LoopState } from './state';
import { withLockedTurn } from './transaction';
import { createParkFixture, registerBrowserFixture, runtimeFixture } from './turnFixture';

const outstanding = (queue: string) =>
  [...runtimeFixture.scheduled.values()].filter((v) => v.queue === queue);
const drain = () => drainDeletedTurns(db, deployment);
const remove = async (id: string) => db.delete(agentOperations).where(eq(agentOperations.id, id));

beforeEach(() => registerLoopDeletion((tx, scope) => prepareDeletion(tx, scope, deployment)));
afterEach(() => registerLoopDeletion());

describe('source deletion without database triggers', () => {
  it.skipIf(process.env.TEST_SERVER_DB !== '1')(
    'includes a newly committed operation after waiting for the session topic lock',
    async () => {
      const sessionId = 'legacy-' + userId;
      const turnId = 'op_go_concurrent_' + userId;
      await db.insert(sessions).values({ id: sessionId, userId });
      await db.insert(topics).values({ id: topicId, userId, sessionId });
      let deleting: Promise<unknown> | undefined;
      try {
        await db.transaction(async (tx) => {
          // The uncommitted operation holds a KEY SHARE lock on the topic.
          // Its new row cannot be seen by a statement that is already waiting.
          await tx.insert(agentOperations).values({
            id: turnId,
            userId,
            topicId,
            status: 'done',
            metadata: { loop: { deploymentId: deployment.LOOP_DEPLOYMENT_ID } },
          });
          deleting = new SessionModel(db, userId).delete(sessionId);
          await vi.waitFor(
            async () => {
              const waiting = await tx.execute(sql`select 1 from pg_locks where not granted
              and pg_backend_pid()=any(pg_blocking_pids(pid)) limit 1`);
              expect(waiting.rows).toHaveLength(1);
            },
            { timeout: 3000, interval: 15 },
          );
        });
      } finally {
        await deleting;
      }
      expect((await operation(turnId)).topicId).toBeNull();
      expect(outstanding('cleanup').map((job) => job.turnId)).toEqual([turnId]);
      await drain();
      expect(runtimeFixture.retireTrace).toHaveBeenCalledWith({ operationId: turnId });
    },
  );
  it.each(['sessions', 'groups', 'agents', 'accounts'] as const)(
    'matches only the locked %s batch and retires its real foreign-key cascade',
    async (source) => {
      const { turnId } = await fixture();
      const id = 'owned-' + userId;
      const sourceAgent = (await operation(turnId)).agentId!;
      if (source === 'sessions') {
        await db.insert(sessions).values({ id, userId });
        await db.update(topics).set({ sessionId: id }).where(eq(topics.id, topicId));
      } else if (source === 'groups') {
        await db.insert(chatGroups).values({ id, userId });
        await db.update(topics).set({ groupId: id }).where(eq(topics.id, topicId));
      }
      const scope = (value: string): DeletionScope => {
        if (source === 'accounts') return { userIds: [value] };
        if (source === 'agents') return { agentIds: [value] };
        if (source === 'groups') return { groupIds: [value] };
        return { sessionIds: [value] };
      };
      await db.transaction(async (tx) => {
        await prepareDeletion(tx, scope('other-' + userId), deployment);
        expect(outstanding('cleanup')).toHaveLength(0);
        await prepareDeletion(
          tx,
          scope(source === 'accounts' ? userId : source === 'agents' ? sourceAgent : id),
          deployment,
        );
        if (source === 'accounts') await tx.delete(users).where(eq(users.id, userId));
        else if (source === 'sessions') await tx.delete(sessions).where(eq(sessions.id, id));
        else if (source === 'agents') await tx.delete(agents).where(eq(agents.id, sourceAgent));
        else await tx.delete(chatGroups).where(eq(chatGroups.id, id));
      });
      expect(outstanding('cleanup').map((job) => job.turnId)).toEqual([turnId]);
      expect((await operation(turnId))?.topicId ?? null).toBeNull();
      await drain();
      expect(runtimeFixture.retireTrace).toHaveBeenCalledWith({ operationId: turnId });
      expect(outstanding('cleanup')).toHaveLength(0);
    },
  );
  it('only schedules an authorized workspace and retires the operation after the cascade', async () => {
    const owner = new WorkspaceModel(db, userId);
    const workspace = await owner.create({ name: 'Local loop', slug: userId });
    const { turnId } = await fixture();
    await db
      .update(agentOperations)
      .set({ workspaceId: workspace.id })
      .where(eq(agentOperations.id, turnId));
    await new WorkspaceModel(db, 'unauthorized').delete(workspace.id);
    expect(outstanding('cleanup')).toHaveLength(0);
    expect(await operation(turnId)).toBeDefined();
    await owner.delete(workspace.id);
    expect(await operation(turnId)).toBeUndefined();
    expect(outstanding('cleanup')).toHaveLength(1);
    await drain();
    expect(outstanding('cleanup')).toHaveLength(0);
    expect(runtimeFixture.retireTrace).toHaveBeenCalledWith({ operationId: turnId });
  });
  it('keeps a soft-deleted topic recoverable and registers cleanup before purging it', async () => {
    const { turnId } = await fixture();
    const model = new TopicModel(db, userId);
    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
    expect(outstanding('cleanup')).toHaveLength(0);
    expect(await model.purge([topicId])).toEqual([topicId]);
    const [event] = outstanding('cleanup');
    expect(event.turnId).toBe(turnId);
    expect(Buffer.from(event.payload).toString()).not.toMatch(
      /user input|authorization|agent-traces/,
    );
    expect(runtimeFixture.commands.get(turnId)?.get('deleted-' + turnId)?.command.kind).toBe(
      'stop',
    );
    expect((await operation(turnId)).topicId).toBeNull();
    await drain();
    expect(runtimeFixture.retireTrace).toHaveBeenCalledWith({ operationId: turnId });
    expect(runtimeFixture.heads.has(turnId)).toBe(false);
    expect(outstanding('cleanup')).toHaveLength(0);
    expect(outstanding('admission')).toHaveLength(0);
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(userId, turnId);
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: turnId, reason: 'interrupted' }),
    );
  });
  it('cancels an uncommitted intention without revoking any object', async () => {
    const { turnId } = await fixture();
    await expect(
      db.transaction(async (tx) => {
        await prepareDeletion(tx, { topicIds: [topicId] }, deployment);
        await tx.delete(topics).where(eq(topics.id, topicId));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(outstanding('cleanup')).toHaveLength(1);
    await drain();
    expect(outstanding('cleanup')).toHaveLength(0);
    expect(runtimeFixture.retireTrace).not.toHaveBeenCalled();
    expect(runtimeFixture.heads.has(turnId)).toBe(true);
    expect(settleAgentRunFee).not.toHaveBeenCalled();
  });
  it('does not commit a physical deletion when cleanup registration failed', async () => {
    await send();
    vi.spyOn(connection(db).dispatch, 'schedule').mockRejectedValueOnce(
      new Error('Redis unavailable'),
    );
    await expect(new TopicModel(db, userId).delete(topicId)).rejects.toThrow('Redis unavailable');
    expect(
      await db.select({ id: topics.id }).from(topics).where(eq(topics.id, topicId)),
    ).toHaveLength(1);
  });
  it('retries a failed settlement without losing the deletion time or turning a retry into another run', async () => {
    const { turnId } = await fixture();
    const started = (await operation(turnId)).startedAt!.getTime();
    vi.mocked(settleAgentRunFee).mockRejectedValueOnce(new Error('unavailable'));
    await new TopicModel(db, userId).delete(topicId);
    const [pending] = outstanding('cleanup');
    const { occurredAt } = JSON.parse(Buffer.from(pending.payload).toString());
    await drain();
    expect(outstanding('cleanup')).toHaveLength(1);
    expect(runtimeFixture.values.has(turnId)).toBe(true);
    expireQueue('cleanup');
    await drain();
    expect(settleAgentRunFee).toHaveBeenCalledTimes(2);
    for (const [request] of vi.mocked(settleAgentRunFee).mock.calls)
      expect(request).toMatchObject({
        durationMs: Math.max(0, occurredAt - started),
        operationId: turnId,
      });
    expect(runtimeFixture.values.has(turnId)).toBe(false);
    expect(outstanding('cleanup')).toHaveLength(0);
  });
  it('accounts only through the last confirmed heartbeat for an out-of-band cascade', async () => {
    const { turnId } = await fixture();
    const state = records(db, turnId, 1n);
    const grant = await state.get<LoopReservation>('handoff', 'reservation');
    const head = await state.get<LoopState>('head', 'state');
    await state.write(
      'handoff',
      'reservation',
      { ...grant!.data, startedAtMs: 1000 },
      grant!.version,
    );
    await state.write(
      'head',
      'state',
      { ...head!.data, waitDurationMs: 5000, lastHeartbeatMs: 35000 },
      head!.version,
    );
    await remove(turnId);
    expireQueue('admission');
    await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: 29000, operationId: turnId }),
    );
    expect(runtimeFixture.values.has(turnId)).toBe(false);
    expect(runtimeFixture.retireTrace).toHaveBeenCalledOnce();
  });
  it('preserves a frozen final fee and does not treat a resumed wait as terminal', async () => {
    const { turnId } = await fixture();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      freezeSettlement(turn.db, turnId, 'max_steps', 2000),
    );
    const grant = (await records(db, turnId, 1n).get<LoopReservation>('handoff', 'reservation'))!
      .data;
    expect(interruptedDuration(grant, undefined, Date.now() + 60000)).toBe(2000);
    const resumed = { ...grant, startedAtMs: 1000, parked: true };
    expect(interruptedDuration(resumed, { phase: 'parked' } as LoopState, 250000)).toBe(2000);
    expect(
      interruptedDuration(resumed, {
        phase: 'claimed',
        lastHeartbeatMs: 105000,
        waitDurationMs: 100000,
      } as LoopState),
    ).toBe(4000);
    expect(
      interruptedDuration({ ...grant, durationMs: undefined, startedAtMs: undefined }),
    ).toBeUndefined();
  });
  it('purges a parked operation and its outstanding alarms through account deletion', async () => {
    const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
    const { park } = createParkFixture(turnId, actionId);
    await store.park(park);
    const state = records(db, turnId, 1n);
    const grant = await state.get<LoopReservation>('handoff', 'reservation');
    expect(grant?.data.parked).toBe(true);
    await UserModel.deleteUser(db, userId);
    await drain();
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: grant?.data.durationMs }),
    );
    expect(outstanding('delivery').filter((x) => x.turnId === turnId)).toHaveLength(0);
    expect(runtimeFixture.retireTrace).toHaveBeenCalledOnce();
  });
  it('retires a completed archive after its execution records have already gone', async () => {
    const { turnId, dispatch, commit } = await fixture();
    await dispatch();
    await commit(1n);
    runtimeFixture.values.delete(turnId);
    runtimeFixture.heads.delete(turnId);
    vi.clearAllMocks();
    await new TopicModel(db, userId).delete(topicId);
    await drain();
    expect(runtimeFixture.retireTrace).toHaveBeenCalledWith({ operationId: turnId });
    expect(settleAgentRunFee).not.toHaveBeenCalled();
  });
});
