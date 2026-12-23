import './runtime.testHelper';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import { branchHead } from '@/database/utils/loopBranch';

import { hookDispatcher } from '../agentRuntime/hooks';
import { startTurn } from './delivery';
import { deliveries } from './delivery.testHelper';
import { connection, records } from './execution';
import { reconcileStarts } from './outboxClaims';
import * as plans from './plan';
import { readLaunch, UnrecoverableLaunchError } from './planProjection';
import { readTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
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

const db = await getTestDB();
const agentId = 'loop-launch-agent';
const userId = 'loop-launch-user';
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
const topicId = 'tpc_loop_launch';
const userMessageId = 'msg_loop_launch_user';
const reply = 'msg_loop_launch_reply';
const send = createAdmissionFixture(db, deployment, userId, agentId, topicId, userMessageId, reply);
beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function loseAdmission(params: Parameters<typeof send>[0] = {}) {
  const { operationId } = await send(params);
  const original = await readLaunch(db, operationId);
  runtimeFixture.heads.delete(operationId);
  runtimeFixture.starts.delete(operationId);
  runtimeFixture.values.delete(operationId);
  return { id: operationId, original };
}

describe('host exit between admission and the first launch', () => {
  const hooks = [
    {
      type: 'onComplete' as const,
      id: 'task',
      webhook: { url: '/api/workflows/task/on-topic-complete', body: {} },
    },
  ];
  const operation = async () =>
    (await db.select().from(agentOperations).where(eq(agentOperations.userId, userId)))[0];
  const age = (ms: number) =>
    db
      .update(agentOperations)
      .set({ createdAt: new Date(Date.now() - ms) })
      .where(eq(agentOperations.userId, userId));
  beforeEach(() => {
    vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it('closes a turn whose linking callback was lost and still notifies its owner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The process that owned this callback never comes back.
    const linked = new Promise<void>((resolve) => {
      void send({
        hooks,
        onOperationCreated: () => {
          resolve();
          return new Promise(() => {});
        },
      }).catch(() => {});
    });
    await linked;
    const { id } = await operation();
    // A slow callback keeps its turn.
    await age(60_000);
    await reconcileStarts(db, deployment);
    expect(await operation()).toMatchObject({ status: 'running' });
    await age(300_000);
    await reconcileStarts(db, deployment);
    expect(await operation()).toMatchObject({
      status: 'error',
      metadata: { loop: { commitId: 'host-start-failed' } },
    });
    expect((await branchHead(db, { userId }, topicId))?.activeTurnId).toBeNull();
    const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
    expect(topic.metadata?.runningOperation).toBeNull();
    expect(deliveries(id).map((item) => item.kind)).toEqual(
      expect.arrayContaining(['hook', 'settle']),
    );
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it('starts a turn that only has durable hooks from its stored plan', async () => {
    let atRisk: string | undefined;
    vi.spyOn(hookDispatcher, 'hasHooks').mockReturnValue(false);
    vi.spyOn(hookDispatcher, 'register').mockImplementation((id) => {
      // Exactly the state a process exit would leave behind.
      const head = runtimeFixture.values.get(id)?.get('head:state');
      if (head) atRisk = Buffer.from(head.data).toString();
    });
    const { operationId: id } = await send({ hooks });
    expect(JSON.parse(atRisk!)).not.toHaveProperty('startPending');
    await age(60_000);
    await reconcileStarts(db, deployment);
    expect(runtimeFixture.starts.get(id)).toEqual([7n]);
  });
});

describe('committed operation awaiting first launch', () => {
  it('recompiles from PostgreSQL once across scans without reserving, billing or writing business records again', async () => {
    const { id, original } = await loseAdmission({
      userInterventionConfig: { approvalMode: 'manual' },
    });
    const build = vi.spyOn(plans, 'buildPlan');
    const business = async () => ({
      rows: await db
        .select()
        .from(messages)
        .where(eq(messages.topicId, topicId))
        .orderBy(messages.id),
      operations: await db.select().from(agentOperations).where(eq(agentOperations.id, id)),
      topics: await db.select().from(topics).where(eq(topics.id, topicId)),
    });
    const before = await business();
    await Promise.all([startTurn(db, deployment, id), startTurn(db, deployment, id)]);
    expect(await business()).toEqual(before);
    expect(build).toHaveBeenCalledTimes(1);
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
    expect(acquireAgentRunSlot).toHaveBeenCalledTimes(1);
    expect(runtimeFixture.starts.get(id)).toEqual([7n]);
    const recovered = await readLaunch(db, id);
    expect(recovered.plan).toMatchObject({
      causeId: original.plan.causeId,
      route: { model: 'model', provider: 'provider' },
      interventionJson: original.plan.interventionJson,
      tools: [],
    });
    expect(recovered.plan.budget!.deadlineMs <= original.plan.budget!.deadlineMs).toBe(true);
    expect(recovered.sources?.revision).toBeTruthy();
    expect(await records(db, id).list('grant')).toHaveLength(1);
    expect((await readTurn(db, deployment, id)).state).toMatchObject({
      slotMode: 'enforced',
      originalMessageId: userMessageId,
      activeAssistantId: reply,
      epoch: 0,
    });
    const acquired = await store.acquire(acquireRequest(id));
    expect(acquired.plan?.causeId).toBe(original.plan.causeId);
  });
  it.each([
    { maxSteps: 3 },
    { timeLimitMs: 2000 },
    { instructions: 'transient' },
    { userInterventionConfig: { approvalMode: 'allow-list' as const, allowList: ['private/run'] } },
  ])('does not relax an unprovable custom request %#', async (params) => {
    const { id } = await loseAdmission(params);
    await expect(startTurn(db, deployment, id)).rejects.toBeInstanceOf(UnrecoverableLaunchError);
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it('refuses a replaced source even with a valid original placeholder', async () => {
    const { id } = await loseAdmission();
    await db.update(messages).set({ content: 'edited' }).where(eq(messages.id, userMessageId));
    await expect(startTurn(db, deployment, id)).rejects.toBeInstanceOf(UnrecoverableLaunchError);
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it('never replays an operation after it has had an epoch', async () => {
    const { operationId: id } = await send();
    await startTurn(db, deployment, id);
    await store.acquire(acquireRequest(id));
    runtimeFixture.heads.delete(id);
    runtimeFixture.values.delete(id);
    const build = vi.spyOn(plans, 'buildPlan');
    await expect(startTurn(db, deployment, id)).rejects.toThrow();
    expect(build).not.toHaveBeenCalled();
  });

  it('leaves a recoverable launch after failed dispatch, including a lost response', async () => {
    const { id } = await loseAdmission({
      clientProtocol: 2,
      acceptsArtboardWorks: true,
      acceptsImageToolErrorCard: true,
    });
    const build = vi.spyOn(plans, 'buildPlan');
    const dispatch = connection(db).dispatch;
    const original = dispatch.start;
    vi.spyOn(dispatch, 'start')
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockImplementationOnce(async (input) => {
        await original(input);
        throw new Error('lost response');
      });
    await expect(startTurn(db, deployment, id)).rejects.toThrow('network timeout');
    expect(runtimeFixture.starts.has(id)).toBe(false);
    expect((await readLaunch(db, id)).sources?.followUpSettings).toMatchObject({
      clientProtocol: 2,
      acceptsArtboardWorks: true,
      acceptsFileWorks: false,
      acceptsImageToolErrorCard: true,
    });
    await expect(startTurn(db, deployment, id)).rejects.toThrow('lost response');
    await startTurn(db, deployment, id);
    expect(build).toHaveBeenCalledTimes(1);
    expect(runtimeFixture.starts.get(id)).toEqual([7n]);
  });
  it('rechecks current permissions before reading the original request', async () => {
    const { id } = await loseAdmission();
    await db.update(agents).set({ isDeleted: true }).where(eq(agents.id, agentId));
    const build = vi.spyOn(plans, 'buildPlan');
    await expect(startTurn(db, deployment, id)).rejects.toBeInstanceOf(UnrecoverableLaunchError);
    expect(build).not.toHaveBeenCalled();
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it('cannot acquire another branch or recover across deployments', async () => {
    const { id } = await loseAdmission();
    await expect(startTurn(db, { ...deployment, LOOP_DEPLOYMENT_ID: 'other' }, id)).rejects.toThrow(
      'Turn not found',
    );
    await db
      .update(topics)
      .set({ metadata: { harness: 'go-v1' } })
      .where(eq(topics.id, topicId));
    await expect(startTurn(db, deployment, id)).rejects.toBeInstanceOf(UnrecoverableLaunchError);
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it.each(['head:state', 'launch:plan'])(
    'can replace a missing %s without publishing a partial plan',
    async (key) => {
      const { operationId: id } = await send();
      runtimeFixture.heads.delete(id);
      runtimeFixture.starts.delete(id);
      runtimeFixture.values.get(id)!.delete(key);
      await db
        .update(agents)
        .set({ chatConfig: { newTopicHarness: 'legacy' } })
        .where(eq(agents.id, agentId));
      await startTurn(db, deployment, id);
      expect(runtimeFixture.starts.get(id)).toEqual([7n]);
      expect((await readTurn(db, deployment, id)).state.causeId).toEqual(
        (await readLaunch(db, id)).plan.causeId,
      );
    },
  );

  it('finishes a non-reconstructible admission through the scanner and releases its own branch once', async () => {
    const { id } = await loseAdmission({ maxSteps: 3 });
    await db
      .update(agentOperations)
      .set({ createdAt: new Date(Date.now() - 60000) })
      .where(eq(agentOperations.id, id));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await reconcileStarts(db, deployment);
    await reconcileStarts(db, deployment);
    const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
    expect(operation).toMatchObject({
      status: 'error',
      completionReason: 'error',
      metadata: { loop: { commitId: 'execution-missing' } },
    });
    expect(operation.completedAt).toBeInstanceOf(Date);
    const [answer] = await db.select().from(messages).where(eq(messages.id, reply));
    const message = 'Operation abandoned: execution_state_unrecoverable';
    const error = {
      attribution: 'harness',
      body: { message, reason: 'execution_state_unrecoverable' },
      category: 'stream',
      countAsFailure: true,
      httpStatus: 500,
      isFallback: false,
      message,
      numericId: 7002,
      retryable: false,
      severity: 'error',
      type: 'OperationInactivityTimeout',
    };
    expect(answer.content).toBe('');
    expect(answer.error).toEqual(error);
    expect(operation.error).toEqual(error);
    expect((await branchHead(db, { userId }, topicId))?.activeTurnId).toBeNull();
    expect(deliveries(id).filter((item) => item.kind === 'settle')).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(runtimeFixture.starts.has(id)).toBe(false);
  });
  it('keeps an eligible request pending on a transient error and reuses the same launch on retry', async () => {
    const { id } = await loseAdmission();
    await db
      .update(agentOperations)
      .set({ createdAt: new Date(Date.now() - 60000) })
      .where(eq(agentOperations.id, id));
    const build = vi.spyOn(plans, 'buildPlan');
    vi.spyOn(connection(db).dispatch, 'start').mockRejectedValueOnce(
      new Error('connection interrupted'),
    );
    await reconcileStarts(db, deployment);
    const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, id));
    expect(operation).toMatchObject({ status: 'running', completedAt: null });
    await reconcileStarts(db, deployment);
    expect(build).toHaveBeenCalledTimes(1);
    expect(runtimeFixture.starts.get(id)).toEqual([7n]);
  });
});
