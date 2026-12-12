// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  acceptances,
  agentOperations,
  agents,
  tasks,
  taskTopics,
  topics,
  verifyReports,
  verifyRuns,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cleanupTestUser,
  createTestUser,
} from '@/server/routers/lambda/__tests__/integration/setup';

import { AcceptanceService } from '../acceptanceService';

/**
 * A round delivered on a Task while the Task's own run is still going, with
 * real task and acceptance rows. The round names no publishing run when the
 * agent ingested with its session variables unset, or someone else published.
 * Completing the Task used to interrupt that run mid-command; the agent read the
 * interrupt as a refused publish and published the same round again.
 */
let serverDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: () => serverDB }));
const interruptTask = vi.fn();
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn().mockImplementation(function () {
    return { interruptTask };
  }),
}));

describe('a delivery on a Task whose run is still going', () => {
  let userId: string;
  let taskId: string;
  let operationId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    userId = await createTestUser(serverDB);
    taskId = `task_${randomUUID().slice(0, 12)}`;
    operationId = `op-${randomUUID()}`;
    interruptTask.mockResolvedValue({ success: true });

    const [agent] = await serverDB.insert(agents).values({ title: 'Builder', userId }).returning();
    const [topic] = await serverDB.insert(topics).values({ agentId: agent.id, userId }).returning();
    await serverDB
      .insert(agentOperations)
      .values({ agentId: agent.id, id: operationId, status: 'running', topicId: topic.id, userId });
    await serverDB.insert(tasks).values({
      assigneeAgentId: agent.id,
      createdByUserId: userId,
      id: taskId,
      identifier: 'T-1',
      instruction: 'Ship the recommended plans page',
      seq: 1,
      status: 'running',
    });
    await serverDB
      .insert(taskTopics)
      .values({ operationId, seq: 1, status: 'running', taskId, topicId: topic.id, userId });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await cleanupTestUser(serverDB, userId);
  });

  const deliver = async (origin?: { operationId: string }) => {
    const [acceptance] = await serverDB
      .insert(acceptances)
      .values({ status: 'verifying', subjectId: taskId, subjectType: 'task', userId })
      .returning();
    const [run] = await serverDB
      .insert(verifyRuns)
      .values({
        acceptanceId: acceptance.id,
        metadata: origin ? { origin } : {},
        roundIndex: 1,
        userId,
      })
      .returning();
    await serverDB.insert(verifyReports).values({ userId, verifyRunId: run.id });

    return new AcceptanceService(serverDB, userId).recomputeStatus(acceptance.id);
  };

  const readTask = () => serverDB.query.tasks.findFirst({ where: eq(tasks.id, taskId) });
  const readTaskTopic = () =>
    serverDB.query.taskTopics.findFirst({
      where: and(eq(taskTopics.taskId, taskId), eq(taskTopics.operationId, operationId)),
    });

  it('lets the run finish and completes the Task when it ends, for a round with no publishing run', async () => {
    await expect(deliver()).resolves.toBe('delivered');

    expect(interruptTask).not.toHaveBeenCalled();
    expect(await readTaskTopic()).toMatchObject({ status: 'running' });
    expect(await readTask()).toMatchObject({
      context: { completion: { requestedByOperationId: operationId } },
      status: 'running',
    });
  });

  it('lets the run finish when another run published the round', async () => {
    await expect(deliver({ operationId: 'op-someone-else' })).resolves.toBe('delivered');

    expect(interruptTask).not.toHaveBeenCalled();
    expect(await readTask()).toMatchObject({
      context: { completion: { requestedByOperationId: operationId } },
      status: 'running',
    });
  });

  it('completes a Task with no run going right away', async () => {
    await serverDB
      .update(taskTopics)
      .set({ status: 'completed' })
      .where(eq(taskTopics.taskId, taskId));

    await deliver();

    expect(interruptTask).not.toHaveBeenCalled();
    expect(await readTask()).toMatchObject({ status: 'completed' });
  });
});
