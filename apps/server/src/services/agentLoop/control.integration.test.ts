import './recoveryMocks.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { describe, expect, it, vi } from 'vitest';

import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { actionOwner } from './actionState';
import { loopApi } from './api';
import { connection, records } from './execution';
import { notifyFollowUp } from './inbox';
import { db, deployment, fixture, operation, send, store, userId } from './recovery.testHelper';
import { acquireRequest, registerBrowserFixture, runtimeFixture } from './turnFixture';

vi.mock('@/server/routers/lambda/aiAgent/procedures', async () => ({
  aiAgentBaseProcedure: (await import('@trpc/server')).initTRPC.create().procedure,
}));

describe('Go execution control', () => {
  it('commits one admission and sends only deduplicated notifications to the command stream', async () => {
    const initial = await send();
    const turnId = initial.operationId;
    expect((await send()).operationId).toBe(turnId);
    expect((await operation(turnId)).status).toBe('running');
    const acquired = await store.acquire(acquireRequest(turnId));
    const notify = () => notifyFollowUp(db, turnId, 'secret-text', userId, 'steer');
    expect(await Promise.all([notify(), notify()])).toEqual(['accepted', 'accepted']);
    const sync = create(SyncRequestSchema, {
      turnId,
      epoch: acquired.epoch,
      workerId: 'worker',
      historyRev: acquired.historyRev,
      lastApplied: 1n,
      versions: acquired.plan?.versions,
    });
    const increment = await store.sync(sync);
    expect(increment.acceptedSeq).toBe(2n);
    expect(increment.commands).toMatchObject([{ kind: 'followUps', actorId: userId }]);
    expect(increment.commands[0].commandId).not.toContain('secret-text');
    expect(increment.commands[0].text || '').toBe('');
    expect((await store.sync({ ...sync, lastApplied: 2n })).commands).toHaveLength(0);
    await expect(store.sync({ ...sync, lastApplied: 3n })).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
  });
  it('acknowledges a retried decision through the API after the approved action changes owner', async () => {
    const { turnId, commit, actionId } = await registerBrowserFixture(
      db,
      deployment,
      fixture,
      false,
    );
    await commit(1n);
    const caller = loopApi.createCaller({ userId, serverDB: db } as Parameters<
      typeof loopApi.createCaller
    >[0]);
    const decide = (text = 'ok') =>
      caller.decision({
        actionId,
        body: { commandId: 'decision-1', decision: 'approve', text, version: 1 },
      });
    const approved = await decide();
    const next = await actionOwner(db, actionId);
    expect(next).not.toBe(turnId);
    expect(approved).toMatchObject({ turnId: next, acceptedSeq: 1, duplicate: false });
    expect(await decide()).toMatchObject({ turnId: next, acceptedSeq: 1, duplicate: true });
    await expect(decide('changed')).rejects.toThrow();
    expect(runtimeFixture.starts.get(next)).toHaveLength(1);
  });
  it('rejects stale record changes as a unit even after an acknowledgement was lost', async () => {
    const { turnId } = await fixture();
    const store = records(db, turnId, 1n);
    const version = await store.write('evidence', 'request', { status: 'pending' });
    await store.write('evidence', 'request', { status: 'accepted' }, version);
    await expect(
      store.mutate([
        { collection: 'evidence', id: 'prerequisite', data: { accepted: true } },
        { collection: 'evidence', id: 'request', data: { status: 'stale' }, version },
      ]),
    ).rejects.toMatchObject({ code: Code.Aborted });
    expect(await store.get('evidence', 'prerequisite')).toBeUndefined();
    expect((await store.get('evidence', 'request'))?.data).toEqual({ status: 'accepted' });
    expect((await connection(db).dispatch.inspect({ turnId })).epoch).toBe(1n);
  });
});
