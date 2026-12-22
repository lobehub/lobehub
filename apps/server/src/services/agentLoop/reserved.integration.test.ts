import { channelRunMetadata, RequestTrigger } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdAgentRunFee } from '@/business/server/agent-run/runFee';
import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  agentShares,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { clearDeliveries, reservations } from './delivery.testHelper';
import { assertStillAuthorized, readTurn } from './transaction';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  releaseAgentRunSlot: vi.fn(),
  rebindAgentRunSlot: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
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
      'switch.v1',
      'context.v1',
      'trace.v1',
      'visitor.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop_reserved_owner';
const visitorUserId = 'loop_reserved_guest';
const agentId = 'agt_reserved';
const topicId = 'tpc_reserved';
const operationId = 'op_go_' + 'b'.repeat(32);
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
  topicId,
  'msg_reserved_user',
  'msg_reserved_assistant',
);

const input = {
  trigger: 'channel',
  commandId: 'channel:' + operationId,
  reservedOperationId: operationId,
  appContext: { topicId },
  interactiveStart: false,
};

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values([{ id: userId }, { id: visitorUserId }]);
  await db.insert(agents).values({ id: agentId, userId });
  await db
    .insert(topics)
    .values({ agentId, userId, id: topicId, metadata: { harness: 'go-v1' }, trigger: 'channel' });
  await db.insert(agentOperations).values({
    id: operationId,
    agentId,
    userId,
    topicId,
    trigger: 'channel',
    status: 'idle',
    metadata: channelRunMetadata({ requesterAuthored: false }),
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(workspaces).where(eq(workspaces.id, 'ws-reserved'));
  await db.delete(users).where(inArray(users.id, [userId, visitorUserId]));
});

describe('host reservation promotion', () => {
  it('preserves the exact operation, host provenance and visitor scope with one durable callback', async () => {
    vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 41).toString('base64'));
    const [share] = await db
      .insert(agentShares)
      .values({ agentId, visibility: 'link' })
      .returning({ shareId: agentShares.id });
    await db.update(topics).set({ senderId: visitorUserId }).where(eq(topics.id, topicId));
    const shareGate = { agentId, visitorUserId, ...share, canUseDevice: false, shareConfig: {} };
    const params: Parameters<typeof send>[0] = {
      ...input,
      trigger: RequestTrigger.AgentShare,
      shareGate,
      hooks: [
        {
          id: 'channel:job',
          type: 'onComplete',
          handler: async () => {},
          webhook: {
            url: '/api/agent/webhooks/channel-callback',
            delivery: 'qstash',
            fallback: 'none',
            body: { channelId: 'channel', jobId: 'job' },
          },
        },
      ],
    };
    expect((await send(params)).operationId).toBe(operationId);
    expect((await send(params)).operationId).toBe(operationId);
    const [op] = await db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(eq(agentOperations.id, operationId));
    expect(op.metadata).toMatchObject({
      channelRun: { requesterAuthored: false },
      loop: { agentShare: { agentId, visitorUserId, ...share }, hasHooks: true },
    });
    const turn = await store.acquire(acquireRequest(operationId));
    expect(turn).toMatchObject({ viewScope: 'visitor', viewerUserId: visitorUserId });
    expect(holdAgentRunFee).toHaveBeenCalledTimes(1);
  });
  it.each(['connected', 'sponsored'] as const)(
    'checks the reserved %s sender on admission, replay and resumed execution',
    async (kind) => {
      const workspaceId = kind === 'sponsored' ? 'ws-reserved' : undefined;
      const binding = {
        version: 1 as const,
        kind,
        requesterId: visitorUserId,
        executionUserId: userId,
      };
      if (workspaceId) {
        await db
          .insert(workspaces)
          .values({ id: workspaceId, name: 'test', slug: workspaceId, primaryOwnerId: userId });
        await db.insert(workspaceMembers).values({ workspaceId, userId, role: 'owner' });
        await db.update(agents).set({ workspaceId }).where(eq(agents.id, agentId));
      }
      await db
        .update(topics)
        .set({ workspaceId, senderId: visitorUserId })
        .where(eq(topics.id, topicId));
      await db
        .update(agentOperations)
        .set({ workspaceId, appContext: { channelBinding: binding } })
        .where(eq(agentOperations.id, operationId));
      const start = workspaceId
        ? createAdmissionFixture(
            db,
            deployment,
            userId,
            agentId,
            topicId,
            'msg_reserved_user',
            'msg_reserved_assistant',
            { workspaceId },
          )
        : send;
      expect((await start(input)).operationId).toBe(operationId);
      expect((await start(input)).operationId).toBe(operationId);
      const turn = await readTurn(db, deployment, operationId);
      expect(turn.row.appContext?.channelBinding).toEqual(binding);
      expect(turn.state.agentShare).toBeUndefined();
      await assertStillAuthorized(turn);
      const claim = await store.acquire(acquireRequest(operationId));
      expect(claim.viewScope).toBe('owner');
      await db.update(topics).set({ senderId: null }).where(eq(topics.id, topicId));
      await expect(
        assertStillAuthorized(await readTurn(db, deployment, operationId)),
      ).rejects.toThrow();
      await expect(start(input)).rejects.toThrow();
    },
  );

  it('never trusts a request-supplied binding or a non-Channel sender topic', async () => {
    const binding = {
      version: 1 as const,
      kind: 'connected' as const,
      requesterId: visitorUserId,
      executionUserId: userId,
    };
    await db.update(topics).set({ senderId: visitorUserId }).where(eq(topics.id, topicId));
    const appContext = { topicId, channelBinding: binding };
    await expect(send({ ...input, appContext })).rejects.toThrow();
    await db
      .update(agentOperations)
      .set({ appContext: { channelBinding: binding } })
      .where(eq(agentOperations.id, operationId));
    await db.update(topics).set({ trigger: 'chat' }).where(eq(topics.id, topicId));
    await expect(send(input)).rejects.toThrow();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toEqual([]);
  });

  it('never takes a mismatched or retired reservation', async () => {
    await expect(send({ ...input, commandId: 'different' })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await db
      .update(agentOperations)
      .set({ status: 'interrupted' })
      .where(eq(agentOperations.id, operationId));
    await expect(send(input)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(holdAgentRunFee).not.toHaveBeenCalled();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.topicId, topicId)),
    ).toHaveLength(0);
  });
  it('returns the temporary admission after a failed promotion and permits a clean retry', async () => {
    await expect(send({ ...input, fileIds: ['missing'] })).rejects.toBeTruthy();
    const [prior] = await db
      .select({ phase: reservations.phase })
      .from(reservations)
      .where(eq(reservations.turnId, operationId));
    expect(prior.phase).toBe('released');
    expect((await send(input)).operationId).toBe(operationId);
    await expect(store.acquire(acquireRequest(operationId))).resolves.toMatchObject({
      settled: false,
    });
  });
});
