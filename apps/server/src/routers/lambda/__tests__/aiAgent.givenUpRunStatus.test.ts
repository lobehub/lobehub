// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agentOperations, topics, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { AgentRuntimeCoordinator } from '@/server/modules/AgentRuntime';
import { AbandonOperationService } from '@/server/services/agentRuntime/AbandonOperationService';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

// File storage is not configured in tests and nothing here reads files.
vi.mock('@/server/services/file', () => ({ FileService: vi.fn() }));
vi.mock('@/server/services/aiChat', () => ({ AiChatService: vi.fn() }));
vi.mock('@/server/services/aiAgent', () => ({ AiAgentService: vi.fn() }));

/**
 * The server deletes the runtime state of a run it gives up, so the row is all
 * that is left to answer from. Real database, model, runtime service and
 * give-up service; only the state store is the in-memory one.
 */
describe('aiAgentRouter.getOperationStatus for a run the server gave up', () => {
  let ownerId: string;
  let otherId: string;
  let operationId: string;
  let workspaceId: string | undefined;

  beforeEach(async () => {
    testDB = await getTestDB();
    ownerId = await createTestUser(testDB);
    otherId = await createTestUser(testDB);
    operationId = `op-given-up-${crypto.randomUUID()}`;
    workspaceId = undefined;
    await testDB.insert(agentOperations).values({
      id: operationId,
      model: 'gpt-4o-mini',
      provider: 'openai',
      startedAt: new Date(Date.now() - 3_600_000),
      status: 'running',
      stepCount: 3,
      totalCost: 0.02,
      updatedAt: new Date(Date.now() - 1_800_000),
      userId: ownerId,
    });
  });

  afterEach(async () => {
    await testDB.delete(agentOperations).where(eq(agentOperations.id, operationId));
    if (workspaceId) await testDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await cleanupTestUser(testDB, otherId);
    await cleanupTestUser(testDB, ownerId);
  });

  const statusFor = (userId: string) =>
    aiAgentRouter
      .createCaller({ jwtPayload: { userId }, userId } as any)
      .getOperationStatus({ operationId });

  const reclaimLease = async () => {
    expect(
      await new AgentOperationModel(testDB, ownerId).settleStaleRunning(operationId, new Date()),
    ).toBe(true);
    await new AbandonOperationService(testDB, { snapshotStore: null }).finalizeAbandoned(
      operationId,
      'lease_expired',
      { settledAsAbandoned: true },
    );
  };

  it('reports `abandoned` as a failure once its lease was reclaimed', async () => {
    await reclaimLease();

    expect(await statusFor(ownerId)).toMatchObject({
      currentState: {
        error: 'Operation abandoned: lease_expired',
        status: 'abandoned',
        stepCount: 3,
      },
      hasError: true,
      isActive: false,
      isCompleted: false,
      needsHumanInput: false,
      operationId,
      stats: { totalCost: 0.02, totalSteps: 3 },
    });
  });

  it('reports the failure the inactivity watchdog recorded', async () => {
    await new AbandonOperationService(testDB, { snapshotStore: null }).finalizeAbandoned(
      operationId,
      'inactivity_watchdog',
    );

    expect(await statusFor(ownerId)).toMatchObject({
      currentState: { error: 'Operation abandoned: inactivity_watchdog', status: 'error' },
      hasError: true,
      isActive: false,
      isCompleted: false,
    });
  });

  // Between two steps the state is `idle`. The mark of the claim keeps the reason
  // through its later phases, whatever else records it.
  it('keeps the reason of a run given up between two steps', async () => {
    const coordinator = new AgentRuntimeCoordinator();
    await coordinator.createAgentOperation(operationId, { userId: ownerId } as any);
    await coordinator.saveAgentState(operationId, {
      messages: [],
      metadata: {},
      operationId,
      origin: { userId: ownerId },
      status: 'idle',
      stepCount: 1,
    } as any);
    await new AbandonOperationService(testDB, {
      coordinator,
      snapshotStore: null,
    }).finalizeAbandoned(operationId, 'inactivity_watchdog');

    const row = await new AgentOperationModel(testDB, ownerId).findById(operationId);
    expect(row).toMatchObject({
      metadata: { abandonment: { phase: 'finalized', reason: 'inactivity_watchdog' } },
    });
    expect(await statusFor(ownerId)).toMatchObject({
      currentState: { error: 'Operation abandoned: inactivity_watchdog', status: 'error' },
      hasError: true,
    });
  });

  it('still hides it from another user', async () => {
    await reclaimLease();

    await expect(statusFor(otherId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('still hides a share visitor run from the creator it ran as', async () => {
    const [topic] = await testDB
      .insert(topics)
      .values({ senderId: otherId, title: 'visitor chat', userId: ownerId })
      .returning();
    await testDB
      .update(agentOperations)
      .set({ topicId: topic.id })
      .where(eq(agentOperations.id, operationId));
    await testDB
      .update(agentOperations)
      .set({ status: 'abandoned' })
      .where(eq(agentOperations.id, operationId));

    await expect(statusFor(ownerId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(statusFor(otherId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // An ordinary end keeps its `null`: clients read it as "outcome not
  // confirmed" and must not act on it (a queued follow-up is not sent).
  it.each(['done', 'error', 'interrupted', 'running'] as const)(
    'keeps answering nothing for an expired run that is %s',
    async (status) => {
      await testDB
        .update(agentOperations)
        .set({ status })
        .where(eq(agentOperations.id, operationId));

      expect(await statusFor(ownerId)).toBeNull();
    },
  );
});
