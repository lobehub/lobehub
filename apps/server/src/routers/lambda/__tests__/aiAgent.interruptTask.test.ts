// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  chatGroups,
  sessions,
  tasks,
  taskTopics,
  threads,
  topics,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { ThreadStatus, ThreadType } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import { TaskService } from '@/server/services/task';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

// `X-Workspace-Id` is verified against `workspace_members` in production. This
// suite builds its caller context by hand (and usually mocks the database), so a
// membership lookup is not part of what it asserts: the builder and the scoped
// role gate keep their pre-verification behaviour here. Real verification is
// covered by `workspaceAuth.test.ts` and `workspaceScope.content.test.ts`.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRoleWhenScoped: () => passThrough,
    wsCompatProcedure: authedProcedure,
  };
});

// Mock getServerDB to return our test database instance
let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

const mockInterruptOperation = vi.fn();

// Mock AgentRuntimeService
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      interruptOperation: mockInterruptOperation,
    };
  }),
}));

// Mock AiChatService
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

// Mock deviceGateway so we can assert cancelHeteroTask dispatches without a
// live device connection. Use vi.hoisted so the mock fn is available to the
// hoisted vi.mock factory.
const { mockExecuteToolCall } = vi.hoisted(() => ({
  mockExecuteToolCall: vi.fn(),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    executeToolCall: mockExecuteToolCall,
  },
  getScopedOnlineDevices: vi.fn(() => []),
}));

const { mockSettleAgentRunFee } = vi.hoisted(() => ({
  mockSettleAgentRunFee: vi.fn(),
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  settleAgentRunFee: mockSettleAgentRunFee,
}));

describe('aiAgentRouter.interruptTask', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let testAgentId: string;
  let testGroupId: string;
  let testTopicId: string;
  let testThreadId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    mockInterruptOperation.mockReset();
    mockInterruptOperation.mockResolvedValue(true);
    mockExecuteToolCall.mockReset();
    mockExecuteToolCall.mockResolvedValue({ content: '{}', success: true });
    mockSettleAgentRunFee.mockReset();

    // Create test agent
    const [agent] = await serverDB
      .insert(agents)
      .values({
        userId,
        title: 'Test SubAgent',
        model: 'gpt-4o-mini',
        provider: 'openai',
        systemRole: 'You are a helpful assistant.',
      })
      .returning();
    testAgentId = agent.id;

    // Create test session
    const [session] = await serverDB.insert(sessions).values({ userId, type: 'group' }).returning();

    // Create test group
    const [group] = await serverDB
      .insert(chatGroups)
      .values({
        userId,
        title: 'Test Group',
      })
      .returning();
    testGroupId = group.id;

    // Create test topic
    const [topic] = await serverDB
      .insert(topics)
      .values({
        userId,
        title: 'Test Topic',
        agentId: testAgentId,
        sessionId: session.id,
        groupId: testGroupId,
      })
      .returning();
    testTopicId = topic.id;

    // Create test thread with operationId in metadata
    const [thread] = (await serverDB
      .insert(threads)
      .values({
        userId,
        agentId: testAgentId,
        topicId: testTopicId,
        groupId: testGroupId,
        sourceMessageId: 'source-msg-1',
        type: ThreadType.Isolation,
        status: ThreadStatus.Processing,
        metadata: { operationId: 'op-interrupt-test' },
      })
      .returning()) as any[];
    testThreadId = thread.id;
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
    vi.clearAllMocks();
  });

  const createTestContext = () => ({
    userId,
    jwtPayload: { userId },
  });

  describe('interrupt by threadId', () => {
    it('should interrupt task and update thread status to cancel', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({
        threadId: testThreadId,
      });

      expect(result.success).toBe(true);
      expect(result.threadId).toBe(testThreadId);
      expect(result.operationId).toBe('op-interrupt-test');

      // Verify thread status was updated
      const [updatedThread] = await serverDB
        .select()
        .from(threads)
        .where(eq(threads.id, testThreadId));

      expect(updatedThread.status).toBe(ThreadStatus.Cancel);
      expect(updatedThread.metadata?.completedAt).toBeDefined();
    });

    it('should throw NOT_FOUND when thread does not exist', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      await expect(
        caller.interruptTask({
          threadId: 'non-existent-thread-id',
        }),
      ).rejects.toThrow('Thread not found');
    });

    it('should work even when thread has no operationId (only updates thread status)', async () => {
      // Create a thread without operationId
      const [threadWithoutOp] = (await serverDB
        .insert(threads)
        .values({
          userId,
          agentId: testAgentId,
          topicId: testTopicId,
          groupId: testGroupId,
          sourceMessageId: 'source-msg-2',
          type: ThreadType.Isolation,
          status: ThreadStatus.Processing,
          metadata: {},
        })
        .returning()) as any[];

      const caller = aiAgentRouter.createCaller(createTestContext());

      // Should throw BAD_REQUEST because no operationId found
      await expect(
        caller.interruptTask({
          threadId: threadWithoutOp.id,
        }),
      ).rejects.toThrow('Operation ID not found');
    });
  });

  describe('interrupt by operationId', () => {
    it('should interrupt task by operationId directly', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({
        operationId: 'op-direct-interrupt',
      });

      expect(result.success).toBe(true);
      expect(result.operationId).toBe('op-direct-interrupt');
      // threadId should be undefined when only operationId is provided
      expect(result.threadId).toBeUndefined();
    });

    it('should use both threadId and operationId when both provided', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({
        threadId: testThreadId,
        operationId: 'op-override',
      });

      // operationId should take precedence
      expect(result.operationId).toBe('op-override');
      expect(result.threadId).toBe(testThreadId);

      // Thread should still be updated
      const [updatedThread] = await serverDB
        .select()
        .from(threads)
        .where(eq(threads.id, testThreadId));

      expect(updatedThread.status).toBe(ThreadStatus.Cancel);
    });
  });

  describe('interrupt failure handling', () => {
    it('should return success=false and keep thread processing when runtime interrupt fails', async () => {
      mockInterruptOperation.mockResolvedValue(false);

      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({
        threadId: testThreadId,
      });

      expect(result.success).toBe(false);
      expect(result.threadId).toBe(testThreadId);
      expect(result.operationId).toBe('op-interrupt-test');

      const [updatedThread] = await serverDB
        .select()
        .from(threads)
        .where(eq(threads.id, testThreadId));

      expect(updatedThread.status).toBe(ThreadStatus.Processing);
      expect(updatedThread.metadata?.completedAt).toBeUndefined();
    });
  });

  describe('thread status preservation', () => {
    it('should preserve existing thread metadata when updating status', async () => {
      // Update thread to have some existing metadata
      await serverDB
        .update(threads)
        .set({
          metadata: {
            operationId: 'op-interrupt-test',
            startedAt: '2024-01-01T00:00:00Z',
            customField: 'preserved',
          },
        })
        .where(eq(threads.id, testThreadId));

      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.interruptTask({
        threadId: testThreadId,
      });

      const [updatedThread] = await serverDB
        .select()
        .from(threads)
        .where(eq(threads.id, testThreadId));

      // Existing metadata should be preserved
      expect(updatedThread.metadata?.operationId).toBe('op-interrupt-test');
      expect(updatedThread.metadata?.startedAt).toBe('2024-01-01T00:00:00Z');
      expect(updatedThread.metadata?.customField).toBe('preserved');
      // New metadata should be added
      expect(updatedThread.metadata?.completedAt).toBeDefined();
    });
  });

  describe('input validation', () => {
    it('should require at least one of threadId or operationId', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      await expect(caller.interruptTask({} as any)).rejects.toThrow();
    });
  });

  describe('already cancelled thread', () => {
    it('should handle re-interrupting an already cancelled thread', async () => {
      // Update thread to cancelled status
      await serverDB
        .update(threads)
        .set({
          status: ThreadStatus.Cancel,
          metadata: {
            operationId: 'op-interrupt-test',
            completedAt: '2024-01-01T00:00:00Z',
          },
        })
        .where(eq(threads.id, testThreadId));

      const caller = aiAgentRouter.createCaller(createTestContext());

      // Should still succeed (idempotent operation)
      const result = await caller.interruptTask({
        threadId: testThreadId,
      });

      expect(result.success).toBe(true);
    });
  });

  // Regression: previously only remote-task hetero types (openclaw / hermes)
  // triggered a `cancelHeteroTask` dispatch to the device. Local-cli types
  // (claude-code / codex / devin / trae / qoder) that also run on a remote
  // device via `dispatchAgentRun` were silently skipped — the UI showed
  // cancelled but the CLI process kept running. Now any hetero type with a
  // deviceId in the topic's runningOperation triggers the cancel dispatch.
  describe('device hetero cancel dispatch', () => {
    it.each(['devin', 'claude-code', 'codex', 'trae', 'qoder', 'openclaw', 'hermes'] as const)(
      'dispatches cancelHeteroTask for %s running on a device',
      async (heteroType) => {
        // Seed topic.metadata.runningOperation with a device + heteroType so
        // interruptTask can resolve the target without a separate device lookup.
        await serverDB
          .update(topics)
          .set({
            metadata: {
              runningOperation: {
                assistantMessageId: 'asst-cancel-test',
                deviceId: 'device-1',
                deviceWorkspaceId: 'ws-device',
                heteroType,
                operationId: 'op-device-cancel',
              },
            },
          })
          .where(eq(topics.id, testTopicId));

        // Also point the thread's operationId at the same op so the router
        // resolves it without needing a separate operation row.
        await serverDB
          .update(threads)
          .set({ metadata: { operationId: 'op-device-cancel' } })
          .where(eq(threads.id, testThreadId));

        const caller = aiAgentRouter.createCaller(createTestContext());

        await caller.interruptTask({
          operationId: 'op-device-cancel',
          topicId: testTopicId,
        });

        expect(mockExecuteToolCall).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: 'device-1' }),
          expect.objectContaining({
            apiName: 'cancelHeteroTask',
            identifier: 'cancelHeteroTask',
          }),
          10_000,
        );

        // The signal should be SIGINT (graceful) and taskId should match the
        // operationId so the device can look up the process.
        const [, toolCall] = mockExecuteToolCall.mock.calls[0];
        const args = JSON.parse(toolCall.arguments);
        expect(args.signal).toBe('SIGINT');
        expect(args.taskId).toBe('op-device-cancel');
      },
    );

    // Regression: a stopped device CLI run never reaches CompletionLifecycle
    // (heteroFinish skips a cancelled run), so its run fee stayed held until
    // the hold expired instead of being charged or given back.
    describe('run fee of a stopped device run', () => {
      const seedRunningCodexRun = async (operationId: string) => {
        await serverDB.insert(agentOperations).values({
          id: operationId,
          startedAt: new Date(Date.now() - 40_000),
          status: 'running',
          topicId: testTopicId,
          userId,
        });
        await serverDB
          .update(topics)
          .set({
            metadata: {
              runningOperation: {
                assistantMessageId: 'asst-fee',
                deviceId: 'device-1',
                heteroType: 'codex',
                operationId,
              },
            },
          })
          .where(eq(topics.id, testTopicId));
        mockExecuteToolCall.mockResolvedValue({ state: { exited: true }, success: true });
      };

      it('settles the fee as interrupted with the run duration once the device exits', async () => {
        await seedRunningCodexRun('op-fee-stop');
        const caller = aiAgentRouter.createCaller(createTestContext());

        await caller.interruptTask({ operationId: 'op-fee-stop', topicId: testTopicId });

        expect(mockSettleAgentRunFee).toHaveBeenCalledTimes(1);
        const [params] = mockSettleAgentRunFee.mock.calls[0];
        expect(params).toMatchObject({
          operationId: 'op-fee-stop',
          reason: 'interrupted',
          userId,
        });
        expect(params.durationMs).toBeGreaterThanOrEqual(40_000);
      });

      it('does not settle the fee again when a repeated stop finds the run already settled', async () => {
        await seedRunningCodexRun('op-fee-stop-twice');
        const caller = aiAgentRouter.createCaller(createTestContext());

        await caller.interruptTask({ operationId: 'op-fee-stop-twice', topicId: testTopicId });
        await caller.interruptTask({ operationId: 'op-fee-stop-twice', topicId: testTopicId });

        expect(mockSettleAgentRunFee).toHaveBeenCalledTimes(1);
      });

      it('keeps the stop successful when settling the fee fails', async () => {
        await seedRunningCodexRun('op-fee-stop-fails');
        mockSettleAgentRunFee.mockRejectedValue(new Error('billing down'));
        const caller = aiAgentRouter.createCaller(createTestContext());

        const result = await caller.interruptTask({
          operationId: 'op-fee-stop-fails',
          topicId: testTopicId,
        });

        expect(result.success).toBe(true);
      });
    });

    it('does not dispatch cancelHeteroTask when the operation has no deviceId', async () => {
      // runningOperation with heteroType but no deviceId — e.g. a cloud-sandbox
      // run that has no remote process to kill.
      await serverDB
        .update(topics)
        .set({
          metadata: {
            runningOperation: {
              assistantMessageId: 'asst-no-device',
              heteroType: 'devin',
              operationId: 'op-no-device',
            },
          },
        })
        .where(eq(topics.id, testTopicId));

      await serverDB
        .update(threads)
        .set({ metadata: { operationId: 'op-no-device' } })
        .where(eq(threads.id, testThreadId));

      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.interruptTask({
        operationId: 'op-no-device',
        topicId: testTopicId,
      });

      expect(mockExecuteToolCall).not.toHaveBeenCalled();
    });
  });

  // Regression (T-15122): a device run stopped from its own conversation left
  // the Task `running`, and every later "Stop task" failed because the device
  // no longer had the process.
  describe('task run stopped on a device', () => {
    let taskId: string;

    const seedTaskDeviceRun = async (operationId: string) => {
      const task = await new TaskModel(serverDB, userId).create({ instruction: 'Device run' });
      taskId = task.id;
      await serverDB.update(tasks).set({ status: 'running' }).where(eq(tasks.id, taskId));
      await serverDB
        .insert(taskTopics)
        .values({ operationId, seq: 1, status: 'running', taskId, topicId: testTopicId, userId });
      await serverDB.insert(agentOperations).values({
        id: operationId,
        startedAt: new Date(Date.now() - 10_000),
        status: 'running',
        topicId: testTopicId,
        userId,
      });
      await serverDB
        .update(topics)
        .set({
          metadata: {
            runningOperation: {
              assistantMessageId: 'asst-task-run',
              deviceId: 'device-1',
              heteroType: 'claude-code',
              operationId,
            },
          },
        })
        .where(eq(topics.id, testTopicId));
    };

    const readTaskState = async () => {
      const [task] = await serverDB.select().from(tasks).where(eq(tasks.id, taskId));
      const [run] = await serverDB
        .select()
        .from(taskTopics)
        .where(and(eq(taskTopics.taskId, taskId), eq(taskTopics.topicId, testTopicId)));
      return { runStatus: run.status, taskStatus: task.status };
    };

    it('pauses the task when its run is stopped from the conversation', async () => {
      await seedTaskDeviceRun('op-task-topic-stop');
      mockExecuteToolCall.mockResolvedValue({ state: { exited: true }, success: true });
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({ operationId: 'op-task-topic-stop' });

      expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
      expect(await readTaskState()).toEqual({ runStatus: 'canceled', taskStatus: 'paused' });
    });

    it('pauses the task when the whole topic is stopped', async () => {
      await seedTaskDeviceRun('op-task-topic-stop-all');
      mockExecuteToolCall.mockResolvedValue({ state: { exited: true }, success: true });
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({ topicId: testTopicId });

      expect(result).toMatchObject({ running: 1, stopped: 1, success: true });
      expect(await readTaskState()).toEqual({ runStatus: 'canceled', taskStatus: 'paused' });
    });

    it('leaves the task running while the device has not confirmed the exit', async () => {
      await seedTaskDeviceRun('op-task-topic-unconfirmed');
      mockExecuteToolCall.mockResolvedValue({ error: 'Device is offline', success: false });
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.interruptTask({ operationId: 'op-task-topic-unconfirmed' });

      expect(result.success).toBe(false);
      expect(await readTaskState()).toEqual({ runStatus: 'running', taskStatus: 'running' });
    });

    it('does not settle a run a newer operation took over', async () => {
      await seedTaskDeviceRun('op-task-topic-old');
      await serverDB
        .update(taskTopics)
        .set({ operationId: 'op-task-topic-new' })
        .where(eq(taskTopics.taskId, taskId));
      mockExecuteToolCall.mockResolvedValue({ state: { exited: true }, success: true });
      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.interruptTask({ operationId: 'op-task-topic-old', topicId: testTopicId });

      expect(await readTaskState()).toEqual({ runStatus: 'running', taskStatus: 'running' });
    });

    it.each([
      {
        answer: { state: { exited: true, reason: 'not_found', success: true }, success: true },
        client: 'current CLI',
        operationId: 'op-task-stop-again-current',
      },
      {
        answer: {
          state: {
            message: 'No task found with taskId: op-task-stop-again-legacy',
            success: false,
          },
          success: false,
        },
        client: 'older CLI',
        operationId: 'op-task-stop-again-legacy',
      },
    ])(
      'stops the task from the task page once the $client no longer has the process',
      async ({ answer, operationId }) => {
        await seedTaskDeviceRun(operationId);
        // The first stop ended the device run but, before the fix, left the
        // Task's run row `running`.
        await serverDB
          .update(agentOperations)
          .set({ completedAt: new Date(), status: 'interrupted' })
          .where(eq(agentOperations.id, operationId));
        mockExecuteToolCall.mockResolvedValue(answer);

        await new TaskService(serverDB, userId).cancelTopic(testTopicId);

        expect(await readTaskState()).toEqual({ runStatus: 'canceled', taskStatus: 'paused' });
      },
    );
  });
});
