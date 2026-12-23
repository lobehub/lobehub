import './recoveryMocks.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { describe, expect, it, vi } from 'vitest';

import {
  ClaimRequestSchema,
  RecordReceiptRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { claim, expireAction, makeReceipt, receive } from './actions';
import { actionOwner } from './actionState';
import { loopApi } from './api';
import { connection, records } from './execution';
import { notifyFollowUp } from './inbox';
import { storePlan } from './plan';
import { db, deployment, fixture, operation, send, store, userId } from './recovery.testHelper';
import { readPlan, withLockedTurn } from './transaction';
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
  it('tells a client that the call it wants to run has been closed', async () => {
    const { turnId, actionId, argsDigest } = await registerBrowserFixture(db, deployment, fixture);
    const caller = loopApi.createCaller({ userId, serverDB: db } as Parameters<
      typeof loopApi.createCaller
    >[0]);
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      await expireAction(turn, [actionId], { mode: 'all' });
      // The tool was removed from the turn, which is why the call was closed.
      const plan = await readPlan(turn);
      plan.tools = plan.tools.filter((tool) => tool.executor !== 'browser');
      await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    });
    const claimed = await caller.claim({
      actionId,
      body: {
        argsDigest: argsDigest.toString('hex'),
        claimId: 'late',
        target: 'reader',
        version: 1,
      },
    });
    expect(claimed).toMatchObject({ alreadyDispatched: true, grant: '' });
    expect(claimed.browserTool).toBeUndefined();
  });
  it('shortens a long client result before the worker reads it', async () => {
    const { turnId, actionId, argsDigest } = await registerBrowserFixture(db, deployment, fixture);
    const caller = loopApi.createCaller({ userId, serverDB: db } as Parameters<
      typeof loopApi.createCaller
    >[0]);
    await caller.decision({
      actionId,
      body: { commandId: 'decision-long', decision: 'approve', version: 1 },
    });
    const { grant } = await withLockedTurn(db, deployment, turnId, (turn) =>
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
    const content = 'a long line of text\n'.repeat(2000);
    const resultJson = JSON.stringify({ success: true, content });
    const body = {
      dispatchId: 'dispatch',
      receiptId: 'client',
      status: 'completed' as const,
      resultJson,
      startedAtMs: 1,
      finishedAtMs: 2,
      grant,
    };
    // Another user must not be able to store anything for this agent.
    const stranger = loopApi.createCaller({ userId: 'stranger', serverDB: db } as never);
    await expect(stranger.receipt({ actionId, body })).rejects.toThrow();
    await caller.receipt({ actionId, body });
    // The worker reads the original from its inbox and confirms it here.
    const receipt = makeReceipt(actionId, 'dispatch', 'client', 'completed', resultJson, 1, 2);
    const saved = await receive(
      db,
      deployment,
      create(RecordReceiptRequestSchema, { turnId, actionId, epoch: 1n, receipt }),
    );
    expect(saved.duplicate).toBe(true);
    expect(saved.content!.length).toBeLessThan(26_000);
    expect(saved.content).toContain('[Showing lines');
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
