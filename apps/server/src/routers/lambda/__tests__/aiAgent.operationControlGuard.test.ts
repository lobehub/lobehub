// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { agentOperations, type ThreadItem, threads, topics } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

const { mockRuntimeMetadata } = vi.hoisted(() => ({
  mockRuntimeMetadata: vi.fn(),
}));
vi.mock('@/server/modules/AgentRuntime/factory', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createAgentStateManager: () => ({ getOperationMetadata: mockRuntimeMetadata }),
}));

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const mockStartExecution = vi.fn();
const mockProcessHumanIntervention = vi.fn();
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      processHumanIntervention: mockProcessHumanIntervention,
      startExecution: mockStartExecution,
    };
  }),
}));

const mockInterruptTask = vi.fn();
const mockStopPendingApproval = vi.fn();
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return {
      interruptTask: mockInterruptTask,
      stopPendingApproval: mockStopPendingApproval,
    };
  }),
}));

vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

/**
 * Starting, stopping and resuming a run are keyed by operation id only, so the
 * router must tie the id back to the caller before the runtime acts on it.
 */
describe('aiAgentRouter operation control guard', () => {
  let serverDB: LobeChatDatabase;
  let ownerId: string;
  let otherUserId: string;
  let operationId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    ownerId = await createTestUser(serverDB);
    otherUserId = await createTestUser(serverDB);
    operationId = `op-control-${crypto.randomUUID()}`;

    await serverDB.insert(agentOperations).values({
      id: operationId,
      model: 'gpt-4o-mini',
      provider: 'openai',
      status: 'running',
      userId: ownerId,
    });

    mockRuntimeMetadata.mockReset().mockResolvedValue(null);
    mockStartExecution.mockReset().mockResolvedValue({ operationId, success: true });
    mockProcessHumanIntervention.mockReset().mockResolvedValue({ messageId: 'msg-1' });
    mockInterruptTask.mockReset().mockResolvedValue({ operationId, success: true });
    mockStopPendingApproval.mockReset().mockResolvedValue({ operationId, success: true });
  });

  afterEach(async () => {
    await serverDB.delete(agentOperations).where(eq(agentOperations.id, operationId));
    await cleanupTestUser(serverDB, otherUserId);
    await cleanupTestUser(serverDB, ownerId);
    vi.clearAllMocks();
  });

  const callerFor = (userId: string) =>
    aiAgentRouter.createCaller({ jwtPayload: { userId }, userId } as any);

  const approveInput = (id: string) => ({
    action: 'approve' as const,
    data: { approvedToolCall: { id: 'call-1' } },
    operationId: id,
    stepIndex: 1,
    toolMessageId: 'tool-msg-1',
  });

  describe('processHumanIntervention', () => {
    it("rejects resuming another user's run", async () => {
      await expect(
        callerFor(otherUserId).processHumanIntervention(approveInput(operationId)),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(mockProcessHumanIntervention).not.toHaveBeenCalled();
    });

    it('lets the owner resume their own run', async () => {
      const result = await callerFor(ownerId).processHumanIntervention(approveInput(operationId));

      expect(result.success).toBe(true);
      expect(mockProcessHumanIntervention).toHaveBeenCalledWith(
        expect.objectContaining({ operationId }),
      );
    });
  });

  // Resume and start queue a step that runs later. An id with neither a row
  // nor runtime metadata (which also covers a runtime read that failed) must
  // not get through, or the queued step could land on a run that reappears.
  describe('unknown operation id on resume / start', () => {
    it('refuses to resume or start an operation it cannot resolve', async () => {
      await expect(
        callerFor(otherUserId).processHumanIntervention(approveInput('op-unknown')),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        callerFor(otherUserId).startExecution({ operationId: 'op-unknown' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(mockProcessHumanIntervention).not.toHaveBeenCalled();
      expect(mockStartExecution).not.toHaveBeenCalled();
    });

    it('still lets the starter resume a run that only exists in runtime state', async () => {
      const liveOnlyId = `op-live-only-${crypto.randomUUID()}`;
      mockRuntimeMetadata.mockResolvedValue({ userId: ownerId });

      await callerFor(ownerId).processHumanIntervention(approveInput(liveOnlyId));

      expect(mockProcessHumanIntervention).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: liveOnlyId }),
      );
    });
  });

  describe('startExecution', () => {
    it("rejects starting another user's run", async () => {
      await expect(callerFor(otherUserId).startExecution({ operationId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      expect(mockStartExecution).not.toHaveBeenCalled();
    });

    it('lets the owner start their own run', async () => {
      await callerFor(ownerId).startExecution({ operationId });

      expect(mockStartExecution).toHaveBeenCalledWith(expect.objectContaining({ operationId }));
    });
  });

  describe('interruptTask', () => {
    it("rejects stopping another user's run by id", async () => {
      await expect(callerFor(otherUserId).interruptTask({ operationId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      expect(mockInterruptTask).not.toHaveBeenCalled();
    });

    it('lets the owner stop their own run', async () => {
      const result = await callerFor(ownerId).interruptTask({ operationId });

      expect(result.success).toBe(true);
      expect(mockInterruptTask).toHaveBeenCalledWith(expect.objectContaining({ operationId }));
    });

    it('checks the live runtime owner when the run has no database row', async () => {
      const liveOnlyId = `op-live-only-${crypto.randomUUID()}`;
      mockRuntimeMetadata.mockResolvedValue({ userId: ownerId });

      await expect(
        callerFor(otherUserId).interruptTask({ operationId: liveOnlyId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockInterruptTask).not.toHaveBeenCalled();

      await callerFor(ownerId).interruptTask({ operationId: liveOnlyId });
      expect(mockInterruptTask).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: liveOnlyId }),
      );
    });

    // Share runs execute under the creator's userId on the visitor's behalf;
    // they are stopped through the share endpoints, never through this one.
    it("keeps the creator off a share visitor's run", async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({ senderId: otherUserId, title: 'visitor chat', userId: ownerId })
        .returning();
      await serverDB
        .update(agentOperations)
        .set({ topicId: topic.id })
        .where(eq(agentOperations.id, operationId));

      await expect(callerFor(ownerId).interruptTask({ operationId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        callerFor(ownerId).processHumanIntervention(approveInput(operationId)),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockInterruptTask).not.toHaveBeenCalled();
      expect(mockProcessHumanIntervention).not.toHaveBeenCalled();
    });

    it('keeps a runtime-only share run off this endpoint', async () => {
      mockRuntimeMetadata.mockResolvedValue({ streamOwnerUserId: otherUserId, userId: ownerId });

      await expect(
        callerFor(ownerId).interruptTask({ operationId: `op-share-${crypto.randomUUID()}` }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockInterruptTask).not.toHaveBeenCalled();
    });

    // A runtime read that failed must not read as "nobody owns this id".
    it('refuses the stop when the runtime owner cannot be read', async () => {
      mockRuntimeMetadata.mockRejectedValue(new Error('redis down'));

      await expect(
        callerFor(otherUserId).interruptTask({ operationId: 'op-runtime-unreadable' }),
      ).rejects.toThrow();
      expect(mockInterruptTask).not.toHaveBeenCalled();
      expect(mockRuntimeMetadata).toHaveBeenCalledWith('op-runtime-unreadable', {
        throwOnError: true,
      });
    });

    // A thread stop ends the run recorded on the thread, so that run is the
    // one that must belong to the caller, not just the thread row.
    it("rejects a thread stop that names another user's run", async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({ title: 'caller chat', userId: otherUserId })
        .returning();
      const [thread] = (await serverDB
        .insert(threads)
        .values({
          metadata: { operationId },
          topicId: topic.id,
          type: 'standalone',
          userId: otherUserId,
        })
        .returning()) as ThreadItem[];

      await expect(
        callerFor(otherUserId).interruptTask({ threadId: thread.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockInterruptTask).not.toHaveBeenCalled();
    });

    it('lets the owner stop their own run by its thread', async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({ title: 'owner chat', userId: ownerId })
        .returning();
      const [thread] = (await serverDB
        .insert(threads)
        .values({
          metadata: { operationId },
          topicId: topic.id,
          type: 'standalone',
          userId: ownerId,
        })
        .returning()) as ThreadItem[];

      await callerFor(ownerId).interruptTask({ threadId: thread.id });
      expect(mockInterruptTask).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: thread.id }),
      );
    });

    it('rejects a thread stop for a thread outside the caller scope', async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({ title: 'owner chat', userId: ownerId })
        .returning();
      const [thread] = (await serverDB
        .insert(threads)
        .values({
          metadata: { operationId },
          topicId: topic.id,
          type: 'standalone',
          userId: ownerId,
        })
        .returning()) as ThreadItem[];

      await expect(
        callerFor(otherUserId).interruptTask({ threadId: thread.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockInterruptTask).not.toHaveBeenCalled();
    });

    it('leaves an id nobody owns to the runtime, as before (stop only)', async () => {
      await callerFor(otherUserId).interruptTask({ operationId: 'op-unknown' });

      expect(mockInterruptTask).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'op-unknown' }),
      );
    });
  });

  describe('stopPendingApproval', () => {
    it("rejects stopping another user's parked run", async () => {
      await expect(
        callerFor(otherUserId).stopPendingApproval({
          batchId: 'batch-1',
          operationId,
          toolMessageIds: ['tool-msg-1'],
          topicId: 'tpc-caller',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(mockStopPendingApproval).not.toHaveBeenCalled();
    });
  });
});
