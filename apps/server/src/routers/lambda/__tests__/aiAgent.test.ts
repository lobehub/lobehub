// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  agentsToSessions,
  messages,
  sessions,
  tasks,
  taskTopics,
  threads,
  topics,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import type * as ModelBankModule from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SILENT_TRPC_ERROR_LOG_KEY } from '@/libs/trpc/utils/errorLogger';
import type * as InternalJwtModule from '@/libs/trpc/utils/internalJwt';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { AiAgentService } from '@/server/services/aiAgent';
import { redisService } from '@/server/services/redis';
import {
  assertCanPerformResourceAction,
  getResourceMeta,
} from '@/server/services/resourcePermission';
import { TopicRunService } from '@/server/services/task/topicRun';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestUser } from './integration/setup';

// Mock getServerDB to return our test database instance
let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

// Mock AgentRuntimeService since we only want to test the router's business logic
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      createOperation: vi.fn(async (params: any) => {
        // The real runtime invokes this before the run's first step, with the
        // operation it is about to start; mirror it so the router's Task-run
        // reopen path runs when a test seeds a Task run. It is a no-op for the
        // ordinary conversation, which attaches no hooks.
        await params?.onOperationCreated?.(params?.operationId);
        return {
          success: true,
          operationId: params?.operationId ?? 'mock-operation-id',
          autoStarted: true,
          messageId: 'mock-message-id',
        };
      }),
    };
  }),
}));

// Mock serverMessagesEngine
vi.mock('@/server/modules/Mecha', () => ({
  createServerAgentToolsEngine: vi.fn(function () {
    return {
      generateToolsDetailed: vi.fn(function () {
        return { tools: [] };
      }),
      getEnabledPluginManifests: vi.fn(function () {
        return new Map();
      }),
    };
  }),
  serverMessagesEngine: vi.fn().mockResolvedValue({
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: 'Hello' },
    ],
    metadata: {},
  }),
}));

// Mock AiChatService to avoid S3 dependency
vi.mock('@/server/services/aiChat', () => ({
  AiChatService: vi.fn().mockImplementation(function () {
    return {
      getMessagesAndTopics: vi.fn().mockResolvedValue({ messages: [], topics: [] }),
    };
  }),
}));

// Mock FileService to avoid S3 dependency
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFullFileUrl: vi.fn(function (path: string | null) {
        return path;
      }),
    };
  }),
}));

// Mock the resource-permission guard so workspace-mode tests can assert the
// router resolves slug → agent id and runs the `use` guard (the guard's own
// RBAC evaluation is covered by its service tests).
vi.mock('@/server/services/resourcePermission', () => ({
  assertCanPerformResourceAction: vi.fn(),
  getResourceMeta: vi.fn(),
}));

// The user-hub token is a real RS256 signature in production; the integration
// DB has no JWKS_KEY, so pin the signer and assert the subject it is asked for.
const mockSignUserJWT = vi.fn();
vi.mock('@/server/modules/GoAgentRuntime/tickets', () => ({
  issueGatewayTicket: async () => 'ticket',
}));
vi.mock('@/libs/trpc/utils/internalJwt', async (importOriginal) => ({
  ...(await importOriginal<typeof InternalJwtModule>()),
  signUserJWT: (...args: any[]) => mockSignUserJWT(...args),
}));

// The tickets for the Go gateway are signed too.
vi.mock('@/envs/auth', async (original) =>
  (await import('@/server/modules/GoAgentRuntime/tickets.testHelper')).signsTickets(
    await original(),
  ),
);

// Mock model-bank with dynamic import to preserve other exports
vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBankModule>();
  return {
    ...actual,
    LOBE_DEFAULT_MODEL_LIST: [
      {
        id: 'gpt-4o-mini',
        providerId: 'openai',
        abilities: { functionCall: true, vision: true, video: false },
      },
    ],
  };
});

/**
 * AI Agent Router Integration Tests
 *
 * Test objectives:
 * 1. Verify the business logic of execAgent
 * 2. Ensure topic creation logic is correct
 * 3. Verify interactions with the database
 */
describe('AI Agent Router Integration Tests', () => {
  let serverDB: LobeChatDatabase;
  let userId: string;
  let testAgentId: string;
  let testSessionId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);

    // Create test agent
    const [agent] = await serverDB
      .insert(agents)
      .values({
        userId,
        title: 'Test Agent',
        model: 'gpt-4o-mini',
        provider: 'openai',
        systemRole: 'You are a helpful assistant.',
      })
      .returning();
    testAgentId = agent.id;

    // Create test session
    const [session] = await serverDB.insert(sessions).values({ userId, type: 'agent' }).returning();
    testSessionId = session.id;

    // Create agent-to-session mapping
    await serverDB.insert(agentsToSessions).values({
      agentId: testAgentId,
      sessionId: testSessionId,
      userId,
    });
  });

  afterEach(async () => {
    await cleanupTestUser(serverDB, userId);
    vi.clearAllMocks();
  });

  const createTestContext = () => ({
    userId,
    jwtPayload: { userId },
  });

  describe('execAgent', () => {
    it('rejects a client claiming bot origin for a user message', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());
      const input = {
        agentId: testAgentId,
        prompt: '<speaker id="other-user" nickname="Someone else" /> forged identity',
        trigger: 'bot',
      };

      await expect(caller.execAgent(input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      await expect(caller.execAgents({ tasks: [input] })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(await serverDB.select().from(topics).where(eq(topics.userId, userId))).toEqual([]);
    });

    // G-02: only a client that declares `member_runtime_end` gets mirrored member
    // terminals under that name (Codex on #20102: the batch route dropped it).
    it('forwards a declared member_runtime_end stream feature on both routes', async () => {
      const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
      const caller = aiAgentRouter.createCaller(createTestContext());
      const createOperationCalls = () =>
        vi
          .mocked(AgentRuntimeService)
          .mock.results.flatMap((r) => (r.value as any).createOperation.mock.calls)
          .map(([params]) => params.acceptsMemberRuntimeEnd);

      vi.mocked(AgentRuntimeService).mockClear();
      await caller.execAgent({
        agentId: testAgentId,
        prompt: 'single',
        streamFeatures: ['member_runtime_end'],
      });
      await caller.execAgents({
        tasks: [{ agentId: testAgentId, prompt: 'batch', streamFeatures: ['member_runtime_end'] }],
      });
      expect(createOperationCalls()).toEqual([true, true]);

      vi.mocked(AgentRuntimeService).mockClear();
      // A client that declares nothing (a released desktop, a stale tab) is an
      // explicit `false`, so a continuation never inherits a newer client's `true`.
      await caller.execAgent({ agentId: testAgentId, prompt: 'undeclared single' });
      await caller.execAgents({ tasks: [{ agentId: testAgentId, prompt: 'undeclared' }] });
      expect(createOperationCalls()).toEqual([false, false]);
    });

    // Only a client that declares `file_works` gets file Work cards in the
    // pushed snapshots; a released desktop crashes on that Work type.
    it.each([
      [undefined, false],
      [['file_works'], false],
      [['artboard_works'], true],
    ])(
      'preserves artboard opt-in independently on single and batch runs: %j',
      async (streamFeatures, accepted) => {
        const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
        const caller = aiAgentRouter.createCaller(createTestContext());
        vi.mocked(AgentRuntimeService).mockClear();
        await caller.execAgent({ agentId: testAgentId, prompt: 'single', streamFeatures });
        await caller.execAgents({
          tasks: [{ agentId: testAgentId, prompt: 'batch', streamFeatures }],
        });
        const capabilities = vi
          .mocked(AgentRuntimeService)
          .mock.results.flatMap((result) => (result.value as any).createOperation.mock.calls)
          .map(([params]) => params.acceptsArtboardWorks);
        expect(capabilities).toEqual([accepted, accepted]);
      },
    );

    it('forwards a declared file_works stream feature on both routes', async () => {
      const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
      const caller = aiAgentRouter.createCaller(createTestContext());
      const createOperationCalls = () =>
        vi
          .mocked(AgentRuntimeService)
          .mock.results.flatMap((r) => (r.value as any).createOperation.mock.calls)
          .map(([params]) => params.acceptsFileWorks);

      vi.mocked(AgentRuntimeService).mockClear();
      await caller.execAgent({
        agentId: testAgentId,
        prompt: 'single',
        streamFeatures: ['file_works'],
      });
      await caller.execAgents({
        tasks: [{ agentId: testAgentId, prompt: 'batch', streamFeatures: ['file_works'] }],
      });
      expect(createOperationCalls()).toEqual([true, true]);

      vi.mocked(AgentRuntimeService).mockClear();
      await caller.execAgent({ agentId: testAgentId, prompt: 'undeclared single' });
      await caller.execAgents({ tasks: [{ agentId: testAgentId, prompt: 'undeclared' }] });
      expect(createOperationCalls()).toEqual([false, false]);
    });

    it.each([
      [undefined, false],
      [['file_works'], false],
      [['image_tool_error_card'], true],
    ])(
      'forwards image_tool_error_card opt-in on single and batch runs: %j',
      async (streamFeatures, accepted) => {
        const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
        const caller = aiAgentRouter.createCaller(createTestContext());
        vi.mocked(AgentRuntimeService).mockClear();
        await caller.execAgent({ agentId: testAgentId, prompt: 'single', streamFeatures });
        await caller.execAgents({
          tasks: [{ agentId: testAgentId, prompt: 'batch', streamFeatures }],
        });
        const capabilities = vi
          .mocked(AgentRuntimeService)
          .mock.results.flatMap((result) => (result.value as any).createOperation.mock.calls)
          .map(([params]) => params.acceptsImageToolErrorCard);
        expect(capabilities).toEqual([accepted, accepted]);
      },
    );

    // Answering the same finished run twice concurrently: both sends resolve the
    // row as ownable and dispatch, but only the first can reopen it — the second
    // gets `already-running`. Its completion hook would otherwise settle a row it
    // does not own (`onTopicComplete` completes the topic by id, without checking
    // the operation), finishing the winner's run early and overwriting its
    // handoff. The loser must be stopped, not left running. (Codex on #20582)
    it('stops a send that loses the reopen race instead of letting its hook settle the winner', async () => {
      const taskId = `task-race-${Date.now()}`;
      const topicId = `tpc-race-${Date.now()}`;

      await serverDB.insert(tasks).values({
        createdByUserId: userId,
        id: taskId,
        identifier: 'T-RACE',
        instruction: 'run',
        seq: 1,
        status: 'completed',
      });
      await serverDB.insert(topics).values({
        completedAt: new Date('2026-10-01T00:00:00Z'),
        id: topicId,
        status: 'completed',
        userId,
      });
      await serverDB.insert(taskTopics).values({
        operationId: 'op-original',
        seq: 1,
        status: 'completed',
        taskId,
        topicId,
        userId,
      });

      // The concurrent winner takes the row between this send's lookup and its
      // own reopen, so the reopen loses the race.
      const reopen = vi
        .spyOn(TopicRunService.prototype, 'reopen')
        .mockResolvedValue('already-running');
      const stop = vi
        .spyOn(AiAgentService.prototype, 'interruptTask')
        .mockResolvedValue({ success: true } as any);

      try {
        const caller = aiAgentRouter.createCaller(createTestContext());

        await expect(
          caller.execAgent({
            agentId: testAgentId,
            appContext: { topicId },
            prompt: 'second answer',
          }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });

        expect(reopen).toHaveBeenCalledTimes(1);
        // The operation that lost the race is the one stopped — it is never left
        // running with a completion hook attached.
        expect(stop).toHaveBeenCalledTimes(1);
        expect(stop.mock.calls[0][0].operationId).toBe(reopen.mock.calls[0][0].operationId);
      } finally {
        reopen.mockRestore();
        stop.mockRestore();
      }
    });

    it('should create a new topic when topicId is not provided', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.execAgent({
        agentId: testAgentId,
        prompt: 'Hello, how are you?',
      });

      expect(result.success).toBe(true);
      expect(result.operationId).toBeDefined();

      // Verify a topic was created
      const createdTopics = await serverDB
        .select()
        .from(topics)
        .where(eq(topics.agentId, testAgentId));

      expect(createdTopics).toHaveLength(1);
      expect(createdTopics[0].title).toBe('Hello, how are you?');
    });

    it('should truncate long prompt for topic title', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());
      const longPrompt =
        'This is a very long prompt that exceeds fifty characters and should be truncated';

      await caller.execAgent({
        agentId: testAgentId,
        prompt: longPrompt,
      });

      const createdTopics = await serverDB
        .select()
        .from(topics)
        .where(eq(topics.agentId, testAgentId));

      expect(createdTopics).toHaveLength(1);
      // Title should be first 50 characters + '...'
      expect(createdTopics[0].title).toBe(longPrompt.slice(0, 50) + '...');
      expect(createdTopics[0].title!.length).toBeLessThanOrEqual(53); // 50 + '...'
    });

    it('should persist boundDeviceId when creating a topic with deviceId', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const result = await caller.execAgent({
        agentId: testAgentId,
        deviceId: 'device-local-1',
        prompt: 'Hello, device!',
      });

      expect(result.success).toBe(true);

      const createdTopics = await serverDB
        .select()
        .from(topics)
        .where(eq(topics.agentId, testAgentId));

      expect(createdTopics).toHaveLength(1);
      expect(createdTopics[0].metadata).toEqual(
        expect.objectContaining({ boundDeviceId: 'device-local-1' }),
      );
    });

    it('should keep existing topic boundDeviceId when reusing a topic with deviceId', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      const [existingTopic] = await serverDB
        .insert(topics)
        .values({
          title: 'Existing Topic',
          agentId: testAgentId,
          metadata: { boundDeviceId: 'device-old' },
          sessionId: testSessionId,
          userId,
        })
        .returning();

      const result = await caller.execAgent({
        agentId: testAgentId,
        deviceId: 'device-new',
        prompt: 'Follow up question',
        appContext: {
          topicId: existingTopic.id,
        },
      });

      expect(result.success).toBe(true);

      const updatedTopic = await serverDB.query.topics.findFirst({
        where: eq(topics.id, existingTopic.id),
      });

      expect(updatedTopic?.metadata).toEqual(
        expect.objectContaining({ boundDeviceId: 'device-old' }),
      );
    });

    it('should reuse existing topic when topicId is provided', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      // Create an existing topic
      const [existingTopic] = await serverDB
        .insert(topics)
        .values({
          title: 'Existing Topic',
          agentId: testAgentId,
          sessionId: testSessionId,
          userId,
        })
        .returning();

      const result = await caller.execAgent({
        agentId: testAgentId,
        prompt: 'Follow up question',
        appContext: {
          topicId: existingTopic.id,
        },
      });

      expect(result.success).toBe(true);

      // Verify no new topic was created
      const allTopics = await serverDB.select().from(topics).where(eq(topics.agentId, testAgentId));

      expect(allTopics).toHaveLength(1);
      expect(allTopics[0].id).toBe(existingTopic.id);
    });

    it('should throw error when agent does not exist', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      // When agent doesn't exist, getAgentConfigById returns null,
      // which triggers NOT_FOUND error before topic creation
      await expect(
        caller.execAgent({
          agentId: 'non-existent-agent-id',
          prompt: 'Hello',
        }),
      ).rejects.toThrow();
    });

    it('should pass correct parameters to createOperation', async () => {
      const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
      const mockCreateOperation = vi.fn().mockResolvedValue({
        success: true,
        operationId: 'test-op-id',
        autoStarted: true,
        messageId: 'test-msg-id',
      });

      vi.mocked(AgentRuntimeService).mockImplementation(function () {
        return {
          createOperation: mockCreateOperation,
        } as any;
      });

      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.execAgent({
        agentId: testAgentId,
        prompt: 'Test prompt',
        autoStart: false,
      });

      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          agentConfig: expect.objectContaining({
            model: 'gpt-4o-mini',
            provider: 'openai',
          }),
          appContext: expect.objectContaining({
            agentId: testAgentId,
          }),
          autoStart: false,
          modelRuntimeConfig: expect.objectContaining({
            mediaCapabilities: expect.objectContaining({ vision: true }),
            // The run's model facts, read once during discovery.
            modelFacts: expect.objectContaining({ model: 'gpt-4o-mini', provider: 'openai' }),
            model: 'gpt-4o-mini',
            provider: 'openai',
          }),
          userId,
        }),
      );
    });

    it('should include threadId in appContext when provided', async () => {
      const { AgentRuntimeService } = await import('@/server/services/agentRuntime');
      const mockCreateOperation = vi.fn().mockResolvedValue({
        success: true,
        operationId: 'test-op-id',
        autoStarted: true,
        messageId: 'test-msg-id',
      });

      vi.mocked(AgentRuntimeService).mockImplementation(function () {
        return {
          createOperation: mockCreateOperation,
        } as any;
      });

      // Create a topic first (required for thread)
      const [topic] = await serverDB
        .insert(topics)
        .values({
          title: 'Test Topic',
          agentId: testAgentId,
          sessionId: testSessionId,
          userId,
        })
        .returning();

      // Create a thread (required by foreign key constraint on messages)
      const [thread] = (await serverDB
        .insert(threads)
        .values({
          topicId: topic.id,
          agentId: testAgentId,
          userId,
          type: 'isolation',
        })
        .returning()) as any[];

      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.execAgent({
        agentId: testAgentId,
        prompt: 'Test prompt',
        appContext: {
          threadId: thread.id,
          topicId: topic.id,
        },
      });

      expect(mockCreateOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          appContext: expect.objectContaining({
            threadId: thread.id,
          }),
        }),
      );
    });

    it('should skip user message creation when parentMessageId is provided (regeneration)', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      // Create a topic and a user message to regenerate from
      const [topic] = await serverDB
        .insert(topics)
        .values({
          title: 'Regen Topic',
          agentId: testAgentId,
          sessionId: testSessionId,
          userId,
        })
        .returning();

      const [userMsg] = (await serverDB
        .insert(messages)
        .values({
          role: 'user',
          content: 'Original question',
          userId,
          agentId: testAgentId,
          topicId: topic.id,
        })
        .returning()) as any[];

      const result = await caller.execAgent({
        agentId: testAgentId,
        prompt: 'Original question',
        parentMessageId: userMsg.id,
        appContext: { topicId: topic.id },
      });

      expect(result.success).toBe(true);

      // Verify only the assistant message was created (no new user message)
      const allMessages = await serverDB
        .select()
        .from(messages)
        .where(eq(messages.topicId, topic.id));

      const userMessages = allMessages.filter((m) => m.role === 'user');
      const assistantMessages = allMessages.filter((m) => m.role === 'assistant');

      // Should still have only 1 user message (the original, no new one created)
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0].id).toBe(userMsg.id);

      // Should have 1 assistant message with parentId pointing to the user message
      expect(assistantMessages).toHaveLength(1);
      expect(assistantMessages[0].parentId).toBe(userMsg.id);
    });

    it('forwards the replaced operation to the service', async () => {
      const execAgent = vi
        .spyOn(AiAgentService.prototype, 'execAgent')
        .mockResolvedValue({ operationId: 'op-new', success: true } as any);
      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.execAgent({
        agentId: testAgentId,
        prompt: 'send now',
        replacesOperationId: 'op-old',
      });

      expect(execAgent).toHaveBeenCalledWith(
        expect.objectContaining({ interactiveStart: true, replacesOperationId: 'op-old' }),
      );
      execAgent.mockRestore();
    });
  });

  describe('issueGatewayUserToken', () => {
    it('returns the selected Go gateway with the user ticket and never falls back to legacy', async () => {
      const config = {
        INTERNAL_RPC_PORT: '3313',
        INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
        JWKS_KEY: 'configured',
        AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
        AGENT_RUNTIME_GATEWAY_URL: 'https://gateway.example.test/',
        AGENT_RUNTIME_SERVICE_TOKEN: 'w'.repeat(32),
        AGENT_RUNTIME_WORKER_URL: 'https://worker.example.test/',
      };
      try {
        for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
        const caller = aiAgentRouter.createCaller(createTestContext());
        await expect(caller.issueGatewayUserToken({ engine: 'go-v1' })).resolves.toEqual({
          engine: 'go-v1',
          gatewayUrl: 'https://gateway.example.test',
          token: expect.any(String),
        });
        vi.stubEnv('AGENT_RUNTIME_GATEWAY_URL', '');
        await expect(caller.issueGatewayUserToken({ engine: 'go-v1' })).rejects.toMatchObject({
          code: 'PRECONDITION_FAILED',
        });
        expect(mockSignUserJWT).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    // Protocol v2: one Gateway WebSocket per user. The token is bound to the
    // caller's identity only — no topic / running-operation precondition like
    // `refreshGatewayToken`, because the hub authorizes each `subscribe`
    // against the op's registered owner instead.
    it('signs a per-user token for the caller without any operation context', async () => {
      mockSignUserJWT.mockResolvedValue('user-hub-jwt');
      const caller = aiAgentRouter.createCaller(createTestContext());

      await expect(caller.issueGatewayUserToken()).resolves.toEqual({ token: 'user-hub-jwt' });
      expect(mockSignUserJWT).toHaveBeenCalledTimes(1);
      expect(mockSignUserJWT).toHaveBeenCalledWith(userId);
    });
  });

  describe('refreshGatewayToken in a workspace', () => {
    let workspaceId: string;
    let teammateId: string;

    beforeEach(async () => {
      teammateId = await createTestUser(serverDB);
      const [workspace] = await serverDB
        .insert(workspaces)
        .values({ name: 'Team', primaryOwnerId: userId, slug: `ws-gw-${userId}` })
        .returning();
      workspaceId = workspace.id;
      mockSignUserJWT.mockResolvedValue('gateway-jwt');
    });

    afterEach(async () => {
      await cleanupTestUser(serverDB, teammateId);
    });

    /** A workspace topic whose live run was started by `starterId`. */
    const seedRunningTopic = async (starterId: string) => {
      const operationId = `op-${starterId}`;
      const [topic] = await serverDB
        .insert(topics)
        .values({
          metadata: {
            runningOperation: {
              assistantMessageId: 'msg-1',
              operationId,
              startedAt: new Date().toISOString(),
            },
          },
          title: 'Running',
          userId: starterId,
          workspaceId,
        })
        .returning();
      await serverDB.insert(agentOperations).values({
        id: operationId,
        status: 'running',
        topicId: topic.id,
        userId: starterId,
        workspaceId,
      });
      return topic.id;
    };

    it('answers NOT_FOUND without an error log when the topic has no running operation', async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({ title: 'Idle', userId, workspaceId })
        .returning();
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });

      const error = await caller.refreshGatewayToken({ topicId: topic.id }).catch((e) => e);

      expect(error).toMatchObject({ code: 'NOT_FOUND' });
      expect(error.cause).toMatchObject({ [SILENT_TRPC_ERROR_LOG_KEY]: true });
      expect(mockSignUserJWT).not.toHaveBeenCalled();
    });

    it('tells a window that reloads that the model keeps the run waiting', async () => {
      const topicId = await seedRunningTopic(userId);
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });
      const wait = { at: 2, elapsedMs: 120_000, since: 1, state: 'first_chunk' as const };
      const get = vi.spyOn(redisService.modelWait, 'get').mockResolvedValueOnce(wait);

      await expect(caller.refreshGatewayToken({ topicId })).resolves.toEqual({
        modelWait: wait,
        token: 'gateway-jwt',
      });
      expect(get).toHaveBeenCalledWith(`op-${userId}`);
      get.mockResolvedValueOnce(null);
      await expect(caller.refreshGatewayToken({ topicId })).resolves.toEqual({
        modelWait: null,
        token: 'gateway-jwt',
      });
      // It is not known.
      get.mockResolvedValueOnce(undefined);
      await expect(caller.refreshGatewayToken({ topicId })).resolves.toEqual({
        token: 'gateway-jwt',
      });
    });

    it("refuses a teammate's live run instead of signing a token the gateway rejects", async () => {
      const topicId = await seedRunningTopic(teammateId);
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });

      await expect(caller.refreshGatewayToken({ topicId })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(mockSignUserJWT).not.toHaveBeenCalled();
    });

    it('has nothing to watch of a Go turn once the engine is gone', async () => {
      const topicId = await seedRunningTopic(userId);
      await serverDB
        .update(topics)
        .set({
          metadata: {
            harness: 'go-v1',
            runningOperation: {
              assistantMessageId: 'msg-1',
              engine: 'go-v1',
              operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
              startedAt: new Date().toISOString(),
            },
          },
        })
        .where(eq(topics.id, topicId));
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });

      await expect(caller.refreshGatewayToken({ topicId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      expect(mockSignUserJWT).not.toHaveBeenCalled();
    });

    // It would only read "auth failed" from the gateway, and take the run for dead.
    it("refuses a teammate's Go turn to a client that knows no tickets", async () => {
      deployGo();
      const operationId = 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef0123456789abcdef';
      const topicId = await seedRunningTopic(teammateId);
      const [agent] = await serverDB
        .insert(agents)
        .values({ title: 'Shared', userId: teammateId, visibility: 'public', workspaceId })
        .returning();
      await serverDB
        .update(agentOperations)
        .set({ agentId: agent.id, id: operationId, metadata: { turn: { generation: 1 } } as never })
        .where(eq(agentOperations.topicId, topicId));
      await serverDB
        .update(topics)
        .set({
          metadata: {
            harness: 'go-v1',
            runningOperation: {
              assistantMessageId: 'msg-1',
              engine: 'go-v1',
              operationId,
              startedAt: new Date().toISOString(),
            },
          },
        })
        .where(eq(topics.id, topicId));
      const context = { ...createTestContext(), workspaceId };
      try {
        await expect(
          aiAgentRouter.createCaller(context).refreshGatewayToken({ topicId }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          aiAgentRouter
            .createCaller({ ...context, clientCapabilities: ['go-v1'] })
            .refreshGatewayToken({ topicId }),
        ).resolves.toMatchObject({ engine: 'go-v1', operationId, scope: 'workspace' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('does not issue a main ticket when the client requests a missing Go thread', async () => {
      const topicId = await seedRunningTopic(userId);
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });
      await expect(
        caller.refreshGatewayToken({ topicId, thread: { threadId: 'gone', operationId: 'old' } }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(mockSignUserJWT).not.toHaveBeenCalled();
    });

    it('still signs for the member who started the run', async () => {
      const topicId = await seedRunningTopic(userId);
      const caller = aiAgentRouter.createCaller({ ...createTestContext(), workspaceId });

      await expect(caller.refreshGatewayToken({ topicId })).resolves.toEqual({
        token: 'gateway-jwt',
      });
      expect(mockSignUserJWT).toHaveBeenCalledWith(userId);
    });
  });

  describe('execAgent workspace use guard', () => {
    let workspaceId: string;
    let wsAgentId: string;

    beforeEach(async () => {
      const [workspace] = await serverDB
        .insert(workspaces)
        .values({ name: 'Test Workspace', primaryOwnerId: userId, slug: `ws-${userId}` })
        .returning();
      workspaceId = workspace.id;

      const [wsAgent] = await serverDB
        .insert(agents)
        .values({
          model: 'gpt-4o-mini',
          provider: 'openai',
          slug: 'ws-helper',
          title: 'Workspace Agent',
          userId,
          visibility: 'public',
          workspaceId,
        })
        .returning();
      wsAgentId = wsAgent.id;
      vi.mocked(getResourceMeta).mockResolvedValue({
        userId,
        visibility: 'public',
        workspaceId,
      });
    });

    const wsCtx = () => ({ ...createTestContext(), workspaceId });

    it('runs the use guard on the agent resolved from a slug-only call', async () => {
      vi.mocked(assertCanPerformResourceAction).mockRejectedValueOnce(
        new TRPCError({ code: 'FORBIDDEN', message: 'denied' }),
      );

      const caller = aiAgentRouter.createCaller(wsCtx());

      await expect(caller.execAgent({ prompt: 'hi', slug: 'ws-helper' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });

      expect(assertCanPerformResourceAction).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'use',
          resourceId: wsAgentId,
          resourceType: 'agent',
          userId,
          workspaceId,
        }),
      );
    });

    it('rejects an agent run that appends to a view-only topic', async () => {
      const [topic] = await serverDB
        .insert(topics)
        .values({
          agentId: wsAgentId,
          title: 'View-only topic',
          userId,
          workspaceId,
        })
        .returning();
      vi.mocked(assertCanPerformResourceAction)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN', message: 'denied' }));

      const caller = aiAgentRouter.createCaller(wsCtx());

      await expect(
        caller.execAgent({
          agentId: wsAgentId,
          appContext: { topicId: topic.id },
          prompt: 'hi',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      expect(assertCanPerformResourceAction).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          action: 'use',
          resourceId: wsAgentId,
          resourceType: 'agent',
          userId,
          workspaceId,
        }),
      );
    });

    it('lets an unresolvable slug fall through without running the guard', async () => {
      const caller = aiAgentRouter.createCaller(wsCtx());

      await expect(caller.execAgent({ prompt: 'hi', slug: 'missing-slug' })).rejects.toThrow();

      expect(assertCanPerformResourceAction).not.toHaveBeenCalled();
    });

    it('does not run the guard in personal mode', async () => {
      const caller = aiAgentRouter.createCaller(createTestContext());

      await caller.execAgent({ agentId: testAgentId, prompt: 'hi' });

      expect(assertCanPerformResourceAction).not.toHaveBeenCalled();
    });
  });

  describe('heteroIngest/heteroFinish ownership guard', () => {
    // Build a context that drives heteroOperationAuth to the desired kind:
    // - omit `purpose` → a normal user OIDC token → kind 'user' (ownership-gated)
    // - `purpose: 'hetero-operation'` → the server-minted token → kind 'operation'
    const heteroCtx = (opts: { purpose?: string; sub?: string } = {}) => {
      const sub = opts.sub ?? userId;
      return {
        jwtPayload: { userId: sub },
        oidcAuth: { sub, ...(opts.purpose ? { purpose: opts.purpose } : {}) },
        userId: sub,
      };
    };

    // A schema-valid event so the request passes input validation and reaches
    // the ownership guard (the guard throws before any event is processed).
    const sampleEvent = {
      data: {},
      operationId: 'op-x',
      stepIndex: 0,
      timestamp: 1,
      type: 'stream_chunk' as const,
    };

    it('rejects an owner token targeting a topic it does not own', async () => {
      const caller = aiAgentRouter.createCaller(heteroCtx() as any);

      await expect(
        caller.heteroIngest({
          agentType: 'claude-code',
          events: [sampleEvent],
          operationId: 'op-x',
          topicId: 'topic-not-owned',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('rejects an owner token on heteroFinish for a topic it does not own', async () => {
      const caller = aiAgentRouter.createCaller(heteroCtx() as any);

      await expect(
        caller.heteroFinish({
          agentType: 'claude-code',
          operationId: 'op-x',
          result: 'success',
          topicId: 'topic-not-owned',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    // The operation-token path (kind 'operation', whose sub may be a workspaceId
    // that never matches topics.userId) is intentionally exempt from this guard;
    // that kind assignment is covered by heteroOperationAuth.test.ts.
  });
});
