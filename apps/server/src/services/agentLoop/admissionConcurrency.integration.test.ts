import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopOutbox,
  agentOperations,
  agents,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';

import { negotiate } from './capabilities';
import { clearDeliveries } from './delivery.testHelper';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';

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
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

const db = await getTestDB();
const userId = 'loop-concurrent-user';
const agentId = 'loop-concurrent-agent';
const topicId = 'tpc_loop_accept';
const userMessageId = 'msg_loop_user';
const assistantMessageId = 'msg_loop_assistant';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};

beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('concurrent admission', () => {
  it('reserves one workspace command across members, even after delivery cleanup', async () => {
    const other = 'loop-peer',
      workspaceId = 'ws-loop-admission';
    const config = {
      ...deployment,
      LOOP_DEPLOYMENT_ID: 'workspace-command',
      LOOP_ENABLED_USERS: [userId, other],
    };
    const scope = eq(agentLoopOutbox.deploymentId, config.LOOP_DEPLOYMENT_ID);
    await db.insert(users).values({ id: other });
    try {
      await db
        .insert(workspaces)
        .values({ id: workspaceId, primaryOwnerId: userId, slug: workspaceId, name: 'Test' });
      await db.insert(workspaceMembers).values([
        { workspaceId, userId, role: 'owner' },
        { workspaceId, userId: other, role: 'member' },
      ]);
      await db
        .update(agents)
        .set({ workspaceId, visibility: 'public' })
        .where(eq(agents.id, agentId));
      const senders = [userId, other].map((actor, i) =>
        createAdmissionFixture(
          db,
          config,
          actor,
          agentId,
          topicId + i,
          userMessageId + i,
          assistantMessageId + i,
          { userId, workspaceId, visibility: 'public' },
        ),
      );
      const race = await Promise.allSettled(senders.map((start) => start()));
      const winner = race.findIndex((item) => item.status === 'fulfilled');
      expect(race.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
      expect(negotiate).toHaveBeenCalledTimes(1);
      const tickets = () =>
        db
          .select({ id: agentLoopOutbox.id })
          .from(agentLoopOutbox)
          .where(and(scope, eq(agentLoopOutbox.kind, 'admission')));
      expect(await tickets()).toHaveLength(1);
      await db.delete(agentLoopOutbox).where(scope);
      await expect(senders[1 - winner]()).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await tickets()).toHaveLength(0);
      expect(negotiate).toHaveBeenCalledTimes(1);
      const duplicate = await senders[winner]();
      expect(race[winner]).toMatchObject({ value: { operationId: duplicate.operationId } });
    } finally {
      await db.delete(agentLoopOutbox).where(scope);
      await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
      await db.delete(users).where(eq(users.id, other));
    }
  });
});
