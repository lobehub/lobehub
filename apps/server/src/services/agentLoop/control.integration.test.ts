import { randomUUID } from 'node:crypto';

import { create, fromBinary } from '@bufbuild/protobuf';
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentLoopOutbox as jobs, agentOperations, agents, users } from '@/database/schemas';
import { CommandSchema, SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';

import { actionOwner } from './actionState';
import { loopApi } from './api';
import { change, confirmControl, publishControl, stage } from './controlReceipt';
import { controlService } from './delivery';
import { clearDeliveries } from './delivery.testHelper';
import { submitCommand } from './inbox';
import { controlFeature } from './protocol';
import { scopeKey, sha256 } from './state';
import { startSuccessor } from './successor';
import { controlledTurn, readTurn, withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  registerBrowserFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

// Supply the authenticated application context. Keep the actual procedure,
// permission guards, database, worker and Redis handoff.
vi.mock('@/server/routers/lambda/aiAgent/procedures', async () => ({
  aiAgentBaseProcedure: (await import('@trpc/server')).initTRPC.create().procedure,
}));
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  requireLoopDeployment: () => deployment,
}));

vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: async () => workerProfile([...acquireRequest('probe').capabilities, controlFeature]),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const id = randomUUID().slice(0, 10);
const userId = 'ctl-' + id;
const agentId = 'agent-' + id;
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://127.0.0.1:18481',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://127.0.0.1:18482',
};
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_' + id,
  'msg_u_' + id,
  'msg_a_' + id,
);
const service = controlService(deployment);
const key = (turnId: string) => ({
  turnId,
  partition: sha256(scopeKey({ userId })),
  deploymentId: deployment.LOOP_DEPLOYMENT_ID,
});
const inspect = (turnId: string, afterSeq = 0n) =>
  service.inspect({ key: key(turnId), afterSeq, limit: 16 });
const pending = (turnId: string) =>
  db
    .select({ id: jobs.id, handoff: jobs.handoff })
    .from(jobs)
    .where(and(eq(jobs.turnId, turnId), eq(jobs.kind, 'control'), isNull(jobs.ackAt)));
const input = { kind: 'steer' as const, commandId: 'second', text: 'change the output' };
const mutation = change('input', input.commandId, userId, input);
const steer = (turnId: string) =>
  controlledTurn(db, deployment, turnId, mutation, (turn) => submitCommand(turn, input, userId));

// Opt in with a local Go worker backed by a disposable durable Redis. No
// gateway or public endpoint is contacted by this test.
describe.runIf(process.env.LOOP_TEST_CONTROL === '1')('PG → worker control handoff', () => {
  beforeEach(async () => {
    await db.insert(users).values({ id: userId });
    await db
      .insert(agents)
      .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
  });
  afterEach(async () => {
    await clearDeliveries(db, userId);
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  });

  it('commits a single admission and serializes simultaneous inputs while serving verified increments', async () => {
    const initial = await send();
    const turnId = initial.operationId;
    expect(await send()).toEqual(initial);
    expect(await pending(turnId)).toEqual([]);
    expect((await inspect(turnId)).head).toMatchObject({ revision: 1n, acceptedSeq: 1n });
    const store = new TurnStore(db, deployment);
    const request = acquireRequest(turnId);
    await expect(store.acquire(request)).rejects.toThrow('UNSUPPORTED_PLAN');
    request.capabilities.push(controlFeature);
    const acquired = await store.acquire(request);
    await store.acquire(request);
    expect((await inspect(turnId)).head).toMatchObject({ revision: 2n, epoch: 1n });
    const entries = await Promise.all([steer(turnId), steer(turnId)]);
    expect(entries.map(({ result }) => result.duplicate).sort()).toEqual([false, true]);
    const page = await inspect(turnId, 1n);
    expect(page.head).toMatchObject({ revision: 3n, acceptedSeq: 2n });
    expect(page.missingPrefix).toBe(false);
    expect(page.commands).toHaveLength(1);
    expect(fromBinary(CommandSchema, page.commands[0])).toMatchObject(input);
    const sync = create(SyncRequestSchema, {
      turnId,
      epoch: 1n,
      historyRev: acquired.historyRev,
      lastApplied: 1n,
      workerId: 'worker',
      versions: acquired.plan?.versions,
      cachedControlRef: page.head?.ref,
      cachedThrough: 2n,
    });
    expect(await store.sync(sync)).toMatchObject({ useCachedCommands: true, commands: [] });
    sync.cachedControlRef = 'old';
    expect(await store.sync(sync)).toMatchObject({ useCachedCommands: false, commands: [input] });
    expect(await pending(turnId)).toEqual([]);
  });
  it('acknowledges a retried decision through the API after the approved action changes owner', async () => {
    const store = new TurnStore(db, deployment);
    const acquire = store.acquire.bind(store);
    vi.spyOn(store, 'acquire').mockImplementation((input) => {
      input.capabilities.push(controlFeature);
      return acquire(input);
    });
    const fixture = createTurnFixture({
      db,
      deployment,
      userId,
      store,
      send: () => send({ commandId: 'approval-start-' + id }),
    });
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
        body: { commandId: 'approval-' + id, decision: 'approve', text, version: 1 },
      });
    expect(await decide()).toMatchObject({ turnId, acceptedSeq: 2, duplicate: false });
    await startSuccessor(db, deployment, turnId, 2);
    const next = await actionOwner(db, actionId);
    expect(next).not.toBe(turnId);
    const before = (await inspect(next)).head;
    expect(before).toBeDefined();
    expect(await decide()).toMatchObject({ turnId: next, acceptedSeq: 2, duplicate: true });
    await expect(decide('changed')).rejects.toThrow();
    expect((await inspect(next)).head).toEqual(before);
  });
  it('never exposes a rolled back command and recovers a lost post-commit publication', async () => {
    const { operationId: turnId } = await send({ commandId: 'lost' });
    const { row, state } = await readTurn(db, deployment, turnId);
    const input = { kind: 'steer' as const, commandId: 'recover', text: 'recover' };
    const mutation = change('input', input.commandId, userId, input);
    const candidate = await stage(deployment, row, turnId, mutation, state.control);
    const run = (rollback: boolean) =>
      withLockedTurn(db, deployment, turnId, async (turn) => {
        await submitCommand(turn, input, userId);
        await confirmControl(turn.db, turnId, turn.state, candidate);
        if (rollback) throw new Error('rollback');
      });
    await expect(run(true)).rejects.toThrow('rollback');
    expect(await pending(turnId)).toEqual([]);
    await publishControl(db, deployment, turnId, candidate.ref);
    expect((await inspect(turnId)).head?.acceptedSeq).toBe(1n);
    await run(false);
    expect(await pending(turnId)).toHaveLength(1);
    expect((await inspect(turnId)).head?.acceptedSeq).toBe(1n);
    await Promise.all([
      publishControl(db, deployment, turnId, candidate.ref),
      publishControl(db, deployment, turnId, candidate.ref),
    ]);
    expect(await pending(turnId)).toEqual([]);
    expect((await inspect(turnId)).head).toMatchObject({ acceptedSeq: 2n, revision: 2n });
    expect(
      (
        await controlledTurn(db, deployment, turnId, mutation, (turn) =>
          submitCommand(turn, input, userId),
        )
      ).result.duplicate,
    ).toBe(true);
  });
});
