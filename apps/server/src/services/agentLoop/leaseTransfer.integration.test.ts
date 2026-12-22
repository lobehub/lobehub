import './recoveryMocks.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { agentOperations, messages } from '@/database/schemas';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { connection, records } from './execution';
import { modelRequests } from './execution/modelRequests';
import { reconcileStarts } from './outboxClaims';
import { saveProgress } from './progress';
import { db, deployment, fixture, operation, send, store } from './recovery.testHelper';
import { type LoopState } from './state';
import { readTurn } from './transaction';
import {
  acquireRequest,
  createParkFixture,
  registerBrowserFixture,
  runtimeFixture,
  testClaim,
} from './turnFixture';

const assume = (turnId: string, epoch: bigint) => {
  const request = acquireRequest(turnId, 1n, epoch);
  request.workerId = 'worker-' + epoch;
  request.claimId = 'claim-' + epoch;
  testClaim(turnId, 1n, request.claimId, request.workerId, epoch);
  return request;
};

describe('Redis ownership across worker processes', () => {
  it.each(['alarm', 'slot'])(
    'finishes a partial park after a failed %s without starting a new operation',
    async (stage) => {
      const { turnId, actionId } = await registerBrowserFixture(db, deployment, fixture);
      const { park } = createParkFixture(turnId, actionId);
      const { releaseAgentRunSlot } = await import('@/business/server/agent-run/runConcurrency');
      if (stage === 'alarm')
        vi.spyOn(connection(db).dispatch, 'schedule').mockRejectedValueOnce(
          new Error('alarm failed'),
        );
      else vi.mocked(releaseAgentRunSlot).mockRejectedValueOnce(new Error('slot failed'));
      await expect(store.park(park)).rejects.toThrow(stage + ' failed');
      expect((await operation(turnId)).status).toBe('running');
      const ack = await store.park(park);
      expect(ack.parked).toBe(true);
      expect((await operation(turnId)).status).toBe('waiting_for_human');
      expect(await store.park(park)).toEqual(ack);
      expect(releaseAgentRunSlot).toHaveBeenCalledTimes(stage === 'slot' ? 2 : 1);
      expect((await records(db, turnId).list('wait')).map((r) => r.id).sort()).toEqual([
        'last',
        'park:park',
        'summary:park',
      ]);
    },
  );
  it('requires the live worker, generation and epoch, and treats a repeated Acquire as one claim', async () => {
    const { operationId: id } = await send();
    const request = assume(id, 1n);
    for (const malformed of [
      { epoch: 0n },
      { workerId: 'other' },
      { generation: 2n },
      { claimId: 'other' },
    ]) {
      await expect(store.acquire({ ...request, ...malformed })).rejects.toMatchObject({
        code: Code.FailedPrecondition,
      });
    }
    const first = await store.acquire(request);
    expect((await operation(id)).metadata?.loop).toMatchObject({ epoch: 1, generation: 1 });
    expect(await store.acquire(request)).toEqual(first);
    runtimeFixture.heads.get(id)!.leaseUntilMs = BigInt(Date.now() - 1);
    await expect(store.acquire(request)).rejects.toMatchObject({ code: Code.FailedPrecondition });
  });
  it('fences both workers between the Redis claim and the business fence then rejects a second paid attempt', async () => {
    const { turnId, request, commit } = await fixture();
    await store.dispatch(request);
    const next = assume(turnId, 2n);
    const heartbeat = (epoch: bigint) =>
      saveProgress(
        db,
        deployment,
        create(SaveProgressRequestSchema, {
          heartbeat: true,
          epoch,
          historyRev: 1n,
          turnId,
        }),
      );
    for (const epoch of [1n, 2n])
      await expect(heartbeat(epoch)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await expect(commit(1n)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    const acquired = await store.acquire(next);
    expect(acquired.epoch).toBe(2n);
    expect((await operation(turnId)).metadata?.loop).toMatchObject({ generation: 1, epoch: 2 });
    await heartbeat(2n);
    await expect(heartbeat(1n)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    await expect(
      store.dispatch({ ...request, epoch: 2n, plan: acquired.plan }),
    ).rejects.toMatchObject({ code: Code.AlreadyExists });
    expect(await modelRequests(db, turnId)).toMatchObject([
      { attemptId: request.attemptId, epoch: 1, status: 'dispatched' },
    ]);
  });
  it('preserves unconsumed commands across repeated takeovers without transferring a local checkpoint', async () => {
    const { turnId, command } = await fixture();
    await command('request');
    await store.acquire(assume(turnId, 2n));
    const claim = assume(turnId, 3n);
    const current = await store.acquire(claim);
    const sync = create(SyncRequestSchema, {
      turnId,
      epoch: claim.epoch,
      workerId: claim.workerId,
      lastApplied: 1n,
      historyRev: current.historyRev,
      versions: current.plan?.versions,
    });
    const result = await store.sync(sync);
    expect(result.commands).toMatchObject([{ seq: 2n, kind: 'followUps' }]);
    expect(result.acceptedSeq).toBe(2n);
    expect((await store.sync({ ...sync, lastApplied: 2n })).commands).toEqual([]);
    await expect(store.sync({ ...sync, workerId: 'worker-2', epoch: 2n })).rejects.toThrow();
    expect((await operation(turnId)).metadata?.loop).not.toHaveProperty('workerId');
  });
  it('refreshes only the 90 second heartbeat when no business progress occurred', async () => {
    const { turnId } = await fixture();
    const before = (await operation(turnId)).updatedAt;
    const heartbeat = () =>
      saveProgress(
        db,
        deployment,
        create(SaveProgressRequestSchema, {
          turnId,
          epoch: 1n,
          historyRev: 1n,
          heartbeat: true,
        }),
      );
    await heartbeat();
    expect((await operation(turnId)).updatedAt).toEqual(before);
    const runtime = records(db, turnId, 1n);
    const prior = await runtime.get<LoopState>('head', 'state');
    await runtime.write(
      'head',
      'state',
      { ...prior!.data, lastHeartbeatMs: Date.now() - 91000 },
      prior!.version,
    );
    await heartbeat();
    expect((await operation(turnId)).updatedAt.getTime()).toBeGreaterThan(before.getTime());
    expect((await readTurn(db, deployment, turnId)).state.lastHeartbeatMs).toBeGreaterThan(
      before.getTime(),
    );
  });
  it('recovers a lost Start only before Acquire, never redispatching after confirmed loss', async () => {
    const { operationId: turnId } = await send();
    const start = vi.spyOn(connection(db).dispatch, 'start');
    runtimeFixture.heads.delete(turnId);
    const stale = () =>
      db
        .update(agentOperations)
        .set({ createdAt: new Date(0), updatedAt: new Date(0) })
        .where(eq(agentOperations.id, turnId));
    await stale();
    await reconcileStarts(db, deployment);
    await reconcileStarts(db, deployment);
    expect(start).toHaveBeenCalledOnce();
    await store.acquire(assume(turnId, 1n));
    await stale();
    runtimeFixture.heads.delete(turnId);
    runtimeFixture.values.delete(turnId);
    await reconcileStarts(db, deployment);
    expect(start).toHaveBeenCalledOnce();
    const row = await operation(turnId);
    expect(row).toMatchObject({
      status: 'error',
      metadata: { loop: { commitId: 'execution-missing' } },
    });
    const answer = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.topicId, row.topicId!));
    expect(answer.map((m) => m.content)).toContain('');
  });
});
