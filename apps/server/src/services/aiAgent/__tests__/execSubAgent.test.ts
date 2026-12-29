import type { ExecAgentResult, ExecSubAgentParams } from '@lobechat/types';
import { ThreadStatus, ThreadType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hookDispatcher } from '@/server/services/agentRuntime/hooks';

import { AiAgentService } from '../index';
import { DEFAULT_SUB_AGENT_MAX_STEPS } from '../subAgentStepBudget';

// Mock trusted client to avoid server-side env access
vi.mock('@/libs/trusted-client', () => ({
  generateTrustedClientToken: vi.fn().mockReturnValue(undefined),
  getTrustedClientTokenForSession: vi.fn().mockResolvedValue(undefined),
  isTrustedClientEnabled: vi.fn().mockReturnValue(false),
}));

// Mock ThreadModel
const mockThreadModel = {
  attachRunOperation: vi.fn(),
  claimForRun: vi.fn(),
  create: vi.fn(),
  findById: vi.fn(),
  update: vi.fn(),
};

const mockOperationFindById = vi.fn();
const mockFindMessagePlugin = vi.fn();
const mockQueueSubAgentSteer = vi.fn();

vi.mock('../steerQueue/subAgent', () => ({
  queueSubAgentSteer: (...args: unknown[]) => mockQueueSubAgentSteer(...args),
}));

vi.mock('@/database/models/thread', () => ({
  ThreadModel: vi.fn().mockImplementation(function () {
    return mockThreadModel;
  }),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return {
      findById: mockOperationFindById,
    };
  }),
}));

// Mock other models
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn(),
      queryAgents: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return {
      create: vi.fn().mockResolvedValue({ id: 'msg-1' }),
      findMessagePlugin: mockFindMessagePlugin,
      getLatestNonToolMessageId: vi.fn().mockResolvedValue(undefined),
      getLatestSpineMessageId: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockResolvedValue({}),
    };
  }),
}));

vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn().mockImplementation(function () {
    return {
      query: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return {
      releaseTaskCallbackReservation: vi.fn().mockResolvedValue(undefined),
      tryReserveTaskCallback: vi.fn().mockResolvedValue(true),
      create: vi.fn().mockResolvedValue({ id: 'topic-1' }),
      findById: vi.fn().mockResolvedValue(null),
    };
  }),
}));

// Mock AgentService
vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn().mockImplementation(function () {
    return {
      getAgentConfig: vi.fn().mockResolvedValue({
        chatConfig: {},
        id: 'agent-1',
        model: 'gpt-4',
        plugins: [],
        provider: 'openai',
      }),
    };
  }),
}));

const mockScheduleSubAgentTimeout = vi.fn();

// Mock AgentRuntimeService
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: vi.fn().mockImplementation(function () {
    return {
      createOperation: vi.fn().mockResolvedValue({
        autoStarted: true,
        messageId: 'queue-msg-1',
        operationId: 'op-123',
        success: true,
      }),
      scheduleSubAgentTimeout: mockScheduleSubAgentTimeout,
    };
  }),
}));

// Mock MarketService
vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn().mockImplementation(function () {
    return {
      getLobehubSkillManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

// Mock ComposioService
vi.mock('@/server/services/composio', () => ({
  ComposioService: vi.fn().mockImplementation(function () {
    return {
      getComposioManifests: vi.fn().mockResolvedValue([]),
    };
  }),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

const mockStreamManager = {
  closeLlmRelayChannel: vi.fn(),
  openLlmRelayChannel: vi.fn(),
  sendLlmExecute: vi.fn(),
};

vi.mock('@/server/modules/AgentRuntime/factory', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStreamEventManager: () => mockStreamManager,
}));

const createSuccessfulExecAgentResult = (): ExecAgentResult => ({
  agentId: 'agent-1',
  assistantMessageId: 'assistant-msg-1',
  autoStarted: true,
  createdAt: new Date().toISOString(),
  message: 'Agent operation created successfully',
  messageId: 'queue-msg-1',
  operationId: 'op-123',
  status: 'created',
  success: true,
  timestamp: new Date().toISOString(),
  topicId: 'topic-1',
  userMessageId: 'user-msg-1',
});

const createFailedExecAgentResult = (error: string): ExecAgentResult => ({
  agentId: 'agent-1',
  assistantMessageId: 'assistant-msg-1',
  autoStarted: false,
  createdAt: new Date().toISOString(),
  error,
  message: 'Agent operation failed to start',
  operationId: 'op-123',
  status: 'error',
  success: false,
  timestamp: new Date().toISOString(),
  topicId: 'topic-1',
  userMessageId: 'user-msg-1',
});

const createSubAgentParams = (): ExecSubAgentParams => ({
  agentId: 'agent-1',
  groupId: 'group-1',
  instruction: 'Test instruction',
  parentMessageId: 'parent-msg-1',
  topicId: 'topic-1',
});

describe('AiAgentService.execSubAgent', () => {
  let service: AiAgentService;
  const mockDb = {} as any;
  const userId = 'test-user-id';

  beforeEach(() => {
    vi.clearAllMocks();

    // Reset mock implementations
    mockThreadModel.create.mockResolvedValue({
      id: 'thread-123',
      type: ThreadType.Isolation,
      status: ThreadStatus.Active,
      topicId: 'topic-1',
      agentId: 'agent-1',
      groupId: 'group-1',
      sourceMessageId: 'parent-msg-1',
    });
    mockThreadModel.update.mockResolvedValue({});
    mockOperationFindById.mockResolvedValue({ trigger: 'cli' });

    service = new AiAgentService(mockDb, userId);
  });

  describe('successful isolated execution', () => {
    it('should create Thread with correct parameters', async () => {
      // Mock execAgent to return success
      vi.spyOn(service, 'execAgent').mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execSubAgent(createSubAgentParams());

      expect(mockThreadModel.create).toHaveBeenCalledWith({
        agentId: 'agent-1',
        groupId: 'group-1',
        sourceMessageId: 'parent-msg-1',
        topicId: 'topic-1',
        type: ThreadType.Isolation,
      });
    });

    it('should update Thread status to processing with startedAt', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execSubAgent(createSubAgentParams());

      expect(mockThreadModel.update).toHaveBeenCalledWith('thread-123', {
        metadata: { startedAt: expect.any(String) },
        status: ThreadStatus.Processing,
      });
    });

    it('should call execAgent with threadId in appContext and stepCallbacks', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execSubAgent(createSubAgentParams());

      expect(execAgentSpy).toHaveBeenCalledWith({
        agentId: 'agent-1',
        appContext: {
          groupId: 'group-1',
          // Guest on the parent's topic — must not claim its running mark.
          isolationThread: true,
          isSubAgent: false,
          threadId: 'thread-123',
          topicId: 'topic-1',
        },
        autoStart: true,
        hooks: expect.arrayContaining([
          expect.objectContaining({ id: 'thread-metadata-update', type: 'afterStep' }),
          expect.objectContaining({ id: 'thread-completion', type: 'onComplete' }),
        ]),
        maxSteps: DEFAULT_SUB_AGENT_MAX_STEPS,
        prompt: 'Test instruction',
        userInterventionConfig: {
          approvalMode: 'headless',
        },
      });
    });

    it('should run deferred lobe-agent children through execVirtualSubAgent', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        instruction: 'Nested research task',
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      });

      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          appContext: expect.objectContaining({
            isolationThread: true,
            isSubAgent: true,
            threadId: 'thread-123',
            topicId: 'topic-1',
          }),
          hooks: expect.arrayContaining([
            expect.objectContaining({ id: 'sub-agent-bridge', type: 'onComplete' }),
          ]),
          parentOperationId: 'parent-op-1',
          trigger: 'cli',
        }),
      );
    });

    it('[R2] forwards the parent device of a callSubAgent child to execAgent', async () => {
      const PARENT_DEVICE = '838d6e154b6dbf342b9410cf58857a9d';
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        deviceId: PARENT_DEVICE,
        instruction: 'run hostname',
        localDeviceId: PARENT_DEVICE,
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      } as any);

      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: PARENT_DEVICE, localDeviceId: PARENT_DEVICE }),
      );
    });

    it.each(['execSubAgent', 'execVirtualSubAgent'] as const)(
      '%s runs the child for the IM sender of its parent',
      async (entry) => {
        const sender = { applicationId: 'app-1', isOwner: false, platform: 'discord' } as any;
        const execAgentSpy = vi
          .spyOn(service, 'execAgent')
          .mockResolvedValue({ operationId: 'op-child', success: true } as any);

        await service[entry]({
          agentId: 'agent-1',
          botContext: sender,
          instruction: 'run hostname',
          parentMessageId: 'tool-msg-1',
          parentOperationId: 'parent-op-1',
          topicId: 'topic-1',
        });

        expect(execAgentSpy).toHaveBeenCalledWith(expect.objectContaining({ botContext: sender }));
      },
    );

    it('runs a sub-agent with the source app of its parent run', async () => {
      mockOperationFindById.mockResolvedValue({ metadata: { client: 'lobot' }, trigger: 'chat' });
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        instruction: 'research',
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      } as any);

      expect(execAgentSpy).toHaveBeenCalledWith(expect.objectContaining({ client: 'lobot' }));
    });

    it('leaves the source unset when the parent run recorded none', async () => {
      mockOperationFindById.mockResolvedValue({ metadata: { client: 'bogus' }, trigger: 'chat' });
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        instruction: 'research',
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      } as any);

      expect(execAgentSpy).toHaveBeenCalledWith(expect.objectContaining({ client: undefined }));
    });

    it('keeps a callSubAgent child inside its eval attempt', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);
      const context = { sessionDate: '2026-07-24', timezone: 'America/New_York' };
      const runtime = {
        caseId: 'case-7',
        memory: { fixtureHash: 'hash', scopeId: 'scope-1' },
        toolForwarding: { twitter: { endpoint: 'http://mock/twitter' } },
      };

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        eval: { context, maxSteps: 20, preserveThinkingOverride: null, runtime },
        instruction: 'collect the posts',
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      } as any);

      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          appContext: expect.objectContaining({ suppressSignal: true }),
          evalContext: context,
          evalRuntime: runtime,
          maxSteps: 20,
          preserveThinkingOverride: null,
        }),
      );
    });

    // lobehub#17284: an unbounded child ran thousands of steps while its parent
    // waited, so a sub-agent always carries a step budget.
    it('caps a sub-agent run at the default step budget', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execVirtualSubAgent({
        agentId: 'agent-1',
        instruction: 'research the topic',
        parentMessageId: 'tool-msg-1',
        parentOperationId: 'parent-op-1',
        topicId: 'topic-1',
      } as any);

      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({ maxSteps: DEFAULT_SUB_AGENT_MAX_STEPS }),
      );
    });

    it('should store operationId and startedAt in Thread metadata', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execSubAgent(createSubAgentParams());

      // Second update call should be storing operationId and startedAt in metadata
      expect(mockThreadModel.attachRunOperation).toHaveBeenCalledWith('thread-123', {
        operationId: 'op-123',
        startedAt: expect.any(String),
      });
    });

    it('should return correct result on success', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(createSuccessfulExecAgentResult());

      const result = await service.execSubAgent(createSubAgentParams());

      expect(result).toEqual({
        assistantMessageId: 'assistant-msg-1',
        error: undefined,
        operationId: 'op-123',
        success: true,
        threadId: 'thread-123',
      });
    });
  });

  describe('execAgent failure handling', () => {
    it('should update Thread status to failed when execAgent fails', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(
        createFailedExecAgentResult('Agent execution failed'),
      );

      await service.execSubAgent(createSubAgentParams());

      // Should update Thread status to failed with metadata
      expect(mockThreadModel.update).toHaveBeenCalledWith('thread-123', {
        metadata: expect.objectContaining({
          completedAt: expect.any(String),
          duration: expect.any(Number),
          error: 'Agent execution failed',
          operationId: 'op-123',
          startedAt: expect.any(String),
        }),
        status: ThreadStatus.Failed,
      });
    });

    it('should store error info with duration in Thread metadata when execAgent fails', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(
        createFailedExecAgentResult('QStash service unavailable'),
      );

      await service.execSubAgent(createSubAgentParams());

      // Last update call should contain error info, completedAt, startedAt, and duration
      const lastUpdateCall = mockThreadModel.update.mock.calls.find(
        (call) => call[1].status === ThreadStatus.Failed,
      );
      expect(lastUpdateCall).toBeDefined();
      expect(lastUpdateCall![1].metadata).toMatchObject({
        completedAt: expect.any(String),
        duration: expect.any(Number),
        error: 'QStash service unavailable',
        operationId: 'op-123',
        startedAt: expect.any(String),
      });
    });

    it('should return result with error info when execAgent fails', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(
        createFailedExecAgentResult('Agent execution failed'),
      );

      const result = await service.execSubAgent(createSubAgentParams());

      expect(result).toEqual({
        assistantMessageId: 'assistant-msg-1',
        error: 'Agent execution failed',
        operationId: 'op-123',
        success: false,
        threadId: 'thread-123',
      });
    });
  });

  describe('Thread creation failure', () => {
    it('should throw error when Thread creation fails', async () => {
      mockThreadModel.create.mockResolvedValue(null);

      await expect(service.execSubAgent(createSubAgentParams())).rejects.toThrow(
        'Failed to create thread for agent execution',
      );
    });

    it('should throw error when Thread creation throws', async () => {
      mockThreadModel.create.mockRejectedValue(new Error('Database connection failed'));

      await expect(service.execSubAgent(createSubAgentParams())).rejects.toThrow(
        'Database connection failed',
      );
    });
  });

  describe('thread completion hook registration', () => {
    it('registers a callable onComplete hook for the child thread', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execSubAgent(createSubAgentParams());

      // Get the onComplete hook handler
      const callArgs = execAgentSpy.mock.calls[0][0];
      const onCompleteHook = callArgs.hooks?.find((h: any) => h.id === 'thread-completion');

      expect(onCompleteHook).toBeDefined();
      expect(onCompleteHook!.handler).toBeInstanceOf(Function);
    });
  });

  describe('continuing an earlier callSubAgent thread', () => {
    const execAgentResult = {
      agentId: 'agent-1',
      assistantMessageId: 'assistant-msg-2',
      autoStarted: true,
      createdAt: new Date().toISOString(),
      message: 'Agent operation created successfully',
      messageId: 'queue-msg-2',
      operationId: 'op-new',
      status: 'created',
      success: true,
      timestamp: new Date().toISOString(),
      topicId: 'topic-1',
      userMessageId: 'user-msg-2',
    };

    const followUp = {
      agentId: 'agent-1',
      instruction: 'Hand over what you found so far',
      parentMessageId: 'tool-msg-2',
      parentOperationId: 'parent-op-2',
      threadId: 'thread-old',
      topicId: 'topic-1',
    };

    beforeEach(() => {
      mockThreadModel.findById.mockResolvedValue({
        agentId: 'agent-1',
        id: 'thread-old',
        metadata: { operationId: 'op-old' },
        sourceMessageId: 'tool-msg-1',
        status: ThreadStatus.Failed,
        topicId: 'topic-1',
        type: ThreadType.Isolation,
      });
      mockThreadModel.claimForRun.mockResolvedValue(true);
      mockFindMessagePlugin.mockResolvedValue({
        apiName: 'callSubAgent',
        identifier: 'lobe-agent',
      });
      mockOperationFindById.mockImplementation(async (id: string) =>
        id === 'op-old' ? { status: 'error' } : { trigger: 'cli' },
      );
    });

    it('runs the new instruction on the same thread and reports to the new placeholder', async () => {
      const execAgentSpy = vi.spyOn(service, 'execAgent').mockResolvedValue(execAgentResult);

      const result = await service.execVirtualSubAgent(followUp);

      expect(mockThreadModel.create).not.toHaveBeenCalled();
      expect(mockThreadModel.claimForRun).toHaveBeenCalledWith(
        'thread-old',
        { operationId: 'op-old', status: ThreadStatus.Failed },
        { runUsageBaseline: {}, startedAt: expect.any(String) },
      );
      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          appContext: expect.objectContaining({
            isSubAgent: true,
            subAgentProgress: { parentOperationId: 'parent-op-2', toolMessageId: 'tool-msg-2' },
            threadId: 'thread-old',
          }),
          hooks: expect.arrayContaining([
            expect.objectContaining({
              id: 'sub-agent-bridge',
              webhook: expect.objectContaining({
                body: {
                  parentOperationId: 'parent-op-2',
                  threadId: 'thread-old',
                  toolMessageId: 'tool-msg-2',
                },
              }),
            }),
          ]),
          parentOperationId: 'parent-op-2',
          prompt: 'Hand over what you found so far',
        }),
      );
      expect(result).toMatchObject({
        operationId: 'op-new',
        success: true,
        threadId: 'thread-old',
      });
    });

    it('allows a stale processing thread whose run was abandoned', async () => {
      mockThreadModel.findById.mockResolvedValue({
        agentId: 'agent-1',
        id: 'thread-old',
        metadata: { operationId: 'op-old' },
        sourceMessageId: 'tool-msg-1',
        status: ThreadStatus.Processing,
        topicId: 'topic-1',
        type: ThreadType.Isolation,
      });
      mockOperationFindById.mockImplementation(async (id: string) =>
        id === 'op-old' ? { status: 'abandoned' } : { trigger: 'cli' },
      );
      vi.spyOn(service, 'execAgent').mockResolvedValue(execAgentResult);

      await expect(service.execVirtualSubAgent(followUp)).resolves.toMatchObject({
        success: true,
      });
    });

    describe('while its previous run is still going', () => {
      beforeEach(() => {
        mockThreadModel.findById.mockResolvedValue({
          agentId: 'agent-1',
          id: 'thread-old',
          metadata: { operationId: 'op-old' },
          sourceMessageId: 'tool-msg-1',
          status: ThreadStatus.Processing,
          topicId: 'topic-1',
          type: ThreadType.Isolation,
        });
        mockOperationFindById.mockImplementation(async (id: string) =>
          id === 'op-old' ? { status: 'running' } : { trigger: 'cli' },
        );
        mockQueueSubAgentSteer.mockResolvedValue({ queued: true });
      });

      it('queues the instruction for the running sub-agent instead of refusing it', async () => {
        const execAgentSpy = vi.spyOn(service, 'execAgent');

        const result = await service.execVirtualSubAgent(followUp);

        expect(mockQueueSubAgentSteer).toHaveBeenCalledWith(
          { db: mockDb, userId, workspaceId: undefined },
          {
            agentId: 'agent-1',
            groupId: undefined,
            instruction: 'Hand over what you found so far',
            operationId: 'op-old',
            threadId: 'thread-old',
            topicId: 'topic-1',
          },
        );
        // No second run on the thread: the running one takes the instruction.
        expect(mockThreadModel.claimForRun).not.toHaveBeenCalled();
        expect(execAgentSpy).not.toHaveBeenCalled();
        expect(result).toEqual({
          assistantMessageId: '',
          operationId: 'op-old',
          steered: true,
          success: true,
          threadId: 'thread-old',
        });
      });

      it('refuses an instruction for a sub-agent another member’s turn is running', async () => {
        mockOperationFindById.mockImplementation(async (id: string) =>
          id === 'op-old' ? { status: 'running', userId: 'another-member' } : { trigger: 'cli' },
        );
        const execAgentSpy = vi.spyOn(service, 'execAgent');

        const result = await service.execVirtualSubAgent(followUp);

        // It reads its queue as that member, so a steer from this turn would never arrive.
        expect(mockQueueSubAgentSteer).not.toHaveBeenCalled();
        expect(mockThreadModel.claimForRun).not.toHaveBeenCalled();
        expect(execAgentSpy).not.toHaveBeenCalled();
        expect(result.success).toBe(false);
        expect(result.error).toContain('is running for another member');
      });

      it('steers a sub-agent its own member’s earlier turn is running', async () => {
        mockOperationFindById.mockImplementation(async (id: string) =>
          id === 'op-old' ? { status: 'running', userId } : { trigger: 'cli' },
        );

        const result = await service.execVirtualSubAgent(followUp);

        expect(mockQueueSubAgentSteer).toHaveBeenCalled();
        expect(result).toMatchObject({ steered: true, success: true });
      });

      it('starts a new run when the sub-agent finished while the instruction was queued', async () => {
        mockQueueSubAgentSteer.mockResolvedValue({ queued: false, reason: 'ended' });
        let reads = 0;
        mockOperationFindById.mockImplementation(async (id: string) => {
          if (id !== 'op-old') return { trigger: 'cli' };
          reads += 1;
          return { status: reads === 1 ? 'running' : 'done' };
        });
        const execAgentSpy = vi.spyOn(service, 'execAgent').mockResolvedValue(execAgentResult);

        const result = await service.execVirtualSubAgent(followUp);

        expect(mockThreadModel.claimForRun).toHaveBeenCalled();
        expect(execAgentSpy).toHaveBeenCalledWith(
          expect.objectContaining({ prompt: 'Hand over what you found so far' }),
        );
        expect(result).toMatchObject({ operationId: 'op-new', success: true });
        expect(result.steered).toBeUndefined();
      });

      it('steers the run that won the thread when another follow-up claimed it first', async () => {
        mockThreadModel.findById.mockResolvedValueOnce({
          agentId: 'agent-1',
          id: 'thread-old',
          metadata: { operationId: 'op-done' },
          sourceMessageId: 'tool-msg-1',
          status: ThreadStatus.Completed,
          topicId: 'topic-1',
          type: ThreadType.Isolation,
        });
        mockOperationFindById.mockImplementation(async (id: string) =>
          id === 'op-done' ? { status: 'done' } : { status: 'running' },
        );
        mockThreadModel.claimForRun.mockResolvedValue(false);

        const result = await service.execVirtualSubAgent(followUp);

        expect(mockQueueSubAgentSteer).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ operationId: 'op-old' }),
        );
        expect(result).toMatchObject({ steered: true, success: true });
      });

      it('closes the call-agent hook pair for a steer', async () => {
        const dispatch = vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined as any);

        await service.execVirtualSubAgent(followUp);

        const events = dispatch.mock.calls.map(([, event]) => event);
        expect(events).toEqual(['beforeCallAgent', 'afterCallAgent']);
        expect(dispatch).toHaveBeenLastCalledWith(
          'parent-op-2',
          'afterCallAgent',
          expect.objectContaining({
            subOperationId: 'op-old',
            success: true,
            threadId: 'thread-old',
          }),
        );
        dispatch.mockRestore();
      });

      it('tells the parent not to resend when the steer may already be queued', async () => {
        mockQueueSubAgentSteer.mockResolvedValue({ queued: false, reason: 'unknown' });

        const result = await service.execVirtualSubAgent(followUp);

        expect(result.success).toBe(false);
        expect(result.error).toContain('Do not send it again yet');
      });

      it('explains a full queue to the parent', async () => {
        mockQueueSubAgentSteer.mockResolvedValue({ queued: false, reason: 'full' });

        const result = await service.execVirtualSubAgent(followUp);

        expect(result.success).toBe(false);
        expect(result.error).toContain('too many instructions waiting');
      });
    });

    it.each([
      [
        'another follow-up keeps winning the thread',
        () => mockThreadModel.claimForRun.mockResolvedValue(false),
        'busy with another instruction',
      ],
      [
        'its run has not recorded an operation yet',
        () =>
          mockThreadModel.findById.mockResolvedValue({
            agentId: 'agent-1',
            id: 'thread-old',
            metadata: {},
            sourceMessageId: 'tool-msg-1',
            status: ThreadStatus.Processing,
            topicId: 'topic-1',
            type: ThreadType.Isolation,
          }),
        'still starting',
      ],
      [
        'it belongs to another topic',
        () =>
          mockThreadModel.findById.mockResolvedValue({
            agentId: 'agent-1',
            id: 'thread-old',
            sourceMessageId: 'tool-msg-1',
            status: ThreadStatus.Failed,
            topicId: 'topic-other',
            type: ThreadType.Isolation,
          }),
        'not found',
      ],
      [
        'it was not started by callSubAgent',
        () =>
          mockFindMessagePlugin.mockResolvedValue({
            apiName: 'callAgent',
            identifier: 'lobe-agent-management',
          }),
        'not a sub-agent',
      ],
    ])('refuses to start when %s', async (_case, arrange, error) => {
      arrange();
      const execAgentSpy = vi.spyOn(service, 'execAgent');

      const result = await service.execVirtualSubAgent(followUp);

      expect(execAgentSpy).not.toHaveBeenCalled();
      expect(result.success).toBe(false);
      expect(result.error).toContain(error);
    });

    // Models that can't omit the key invent ids like "new" or "exchange-rate-target";
    // the error has to say how to start a fresh one instead.
    it('tells the model how to start a new sub-agent when the id is unknown', async () => {
      mockThreadModel.findById.mockResolvedValue(null);

      const result = await service.execVirtualSubAgent({ ...followUp, threadId: 'new' });

      expect(result.success).toBe(false);
      expect(result.error).toContain('leave it empty to start a new sub-agent');
    });

    it('adds the new run usage to the totals of earlier runs', async () => {
      mockThreadModel.findById.mockResolvedValue({
        agentId: 'agent-1',
        id: 'thread-old',
        metadata: {
          operationId: 'op-old',
          totalCost: 0.5,
          totalMessages: 6,
          totalTokens: 1000,
          totalToolCalls: 3,
        },
        sourceMessageId: 'tool-msg-1',
        status: ThreadStatus.Failed,
        topicId: 'topic-1',
        type: ThreadType.Isolation,
      });
      const execAgentSpy = vi.spyOn(service, 'execAgent').mockResolvedValue(execAgentResult);

      await service.execVirtualSubAgent(followUp);

      const carried = { totalCost: 0.5, totalMessages: 6, totalTokens: 1000, totalToolCalls: 3 };
      expect(mockThreadModel.claimForRun).toHaveBeenCalledWith(
        'thread-old',
        expect.anything(),
        expect.objectContaining(carried),
      );
      expect(mockThreadModel.attachRunOperation).toHaveBeenCalledWith(
        'thread-old',
        expect.objectContaining({ ...carried, operationId: 'op-new' }),
      );

      const completion = execAgentSpy.mock.calls[0][0].hooks?.find(
        (h) => h.id === 'thread-completion',
      );
      await completion!.handler!({
        finalState: {
          cost: { total: 0.25 },
          messages: [{ content: 'part 4', role: 'assistant' }],
          operationId: 'op-new',
          usage: { llm: { tokens: { total: 400 } }, tools: { totalCalls: 2 } },
        },
        operationId: 'op-new',
        reason: 'done',
      } as any);

      expect(mockThreadModel.update).toHaveBeenLastCalledWith('thread-old', {
        metadata: expect.objectContaining({
          totalCost: 0.75,
          totalTokens: 1400,
          totalToolCalls: 5,
        }),
        status: ThreadStatus.Completed,
      });
    });

    it('marks the claimed thread failed when the run cannot be created', async () => {
      vi.spyOn(service, 'execAgent').mockRejectedValue(new Error('db down'));

      await expect(service.execVirtualSubAgent(followUp)).rejects.toThrow('db down');
      expect(mockThreadModel.update).toHaveBeenCalledWith(
        'thread-old',
        expect.objectContaining({ status: ThreadStatus.Failed }),
      );
    });
  });

  describe('a sub-agent the tab dispatches itself (direct @mention)', () => {
    // Bound to the personal scope the service runs in (`personal-<random>`).
    const channel = 'llmcall:test-user-id:personal-3f2a9c1d8e7b4a60';
    const executor = {
      capabilities: ['llm_relay@1'],
      clientId: 'tab-1',
      providers: ['ollama'],
    };
    const params = {
      agentId: 'agent-1',
      instruction: 'Summarize',
      // The tab's own, client-local operation: no server run to inherit from.
      parentMessageId: 'parent-msg-1',
      parentOperationId: 'client-local-op',
      topicId: 'topic-1',
    };

    beforeEach(() => {
      mockStreamManager.openLlmRelayChannel.mockResolvedValue(undefined);
      mockStreamManager.closeLlmRelayChannel.mockResolvedValue(undefined);
    });

    it('does not link the child to a parent operation the server has no run for', async () => {
      // The gateway only authorizes a child whose recorded parent is a live
      // server run, so linking the tab's local id makes the child UNAUTHORIZED.
      mockOperationFindById.mockResolvedValue(null);
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execSubAgent(params);

      expect(mockOperationFindById).toHaveBeenCalledWith('client-local-op');
      expect(execAgentSpy.mock.calls[0][0].parentOperationId).toBeUndefined();
      // Only the chat UI dispatches a sub-agent from a tab-local operation.
      expect(execAgentSpy.mock.calls[0][0].trigger).toBe('chat');
    });

    it('returns the child operation id and gateway ticket to the tab', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue({
        assistantMessageId: 'msg-child',
        operationId: 'op-child',
        success: true,
        token: 'child-ticket',
      } as any);

      const result = await service.execSubAgent(params);

      expect(result).toMatchObject({ operationId: 'op-child', token: 'child-ticket' });
    });

    it('relays the child on the channel the tab stands by on', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execSubAgent(params, { llmRelay: { channel, executor } });

      expect(mockStreamManager.openLlmRelayChannel).toHaveBeenCalledWith(channel, userId);
      expect(execAgentSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          llmExecutor: { ...executor, channelOperationId: channel },
        }),
      );
    });

    it('ignores a channel that is not the caller own', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execSubAgent(params, {
        llmRelay: { channel: 'llmcall:someone-else:nonce-12345678', executor },
      });

      expect(mockStreamManager.openLlmRelayChannel).not.toHaveBeenCalled();
      expect(execAgentSpy.mock.calls[0][0]).not.toHaveProperty('llmExecutor');
    });

    it('ignores a channel bound to no workspace or another one', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      // A request's one-shot channel (no scope), and the user's channel of another workspace.
      for (const other of [
        'llmcall:test-user-id:3f2a9c1d-8e7b-4a60-9c1d-8e7b4a603f2a',
        'llmcall:test-user-id:ws_other12345-3f2a9c1d8e7b4a60',
      ]) {
        await service.execSubAgent(params, { llmRelay: { channel: other, executor } });
      }

      expect(mockStreamManager.openLlmRelayChannel).not.toHaveBeenCalled();
      for (const [call] of execAgentSpy.mock.calls) expect(call).not.toHaveProperty('llmExecutor');
    });

    it('accepts a channel bound to the workspace the request runs in', async () => {
      const wsService = new AiAgentService(mockDb, userId, { workspaceId: 'ws_a1b2c3d4e5f6' });
      const execAgentSpy = vi
        .spyOn(wsService, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);
      const wsChannel = 'llmcall:test-user-id:ws_a1b2c3d4e5f6-3f2a9c1d8e7b4a60';

      await wsService.execSubAgent(params, { llmRelay: { channel, executor } });
      expect(execAgentSpy.mock.calls[0][0]).not.toHaveProperty('llmExecutor');

      await wsService.execSubAgent(params, { llmRelay: { channel: wsChannel, executor } });
      expect(execAgentSpy.mock.calls[1][0]).toMatchObject({
        llmExecutor: { ...executor, channelOperationId: wsChannel },
      });
    });

    it('runs the child without an executor when the gateway does not open the channel', async () => {
      mockStreamManager.openLlmRelayChannel.mockRejectedValue(new Error('gateway down'));
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue({ operationId: 'op-child', success: true } as any);

      await service.execSubAgent(params, { llmRelay: { channel, executor } });

      expect(execAgentSpy.mock.calls[0][0]).not.toHaveProperty('llmExecutor');
    });

    it('ends only the caller own channel once the tab releases it', async () => {
      expect(await service.releaseSubAgentLlmRelay(channel)).toEqual({ success: true });
      expect(mockStreamManager.closeLlmRelayChannel).toHaveBeenCalledWith(channel);

      mockStreamManager.closeLlmRelayChannel.mockClear();
      expect(await service.releaseSubAgentLlmRelay('llmcall:someone-else:nonce-12345678')).toEqual({
        success: false,
      });
      expect(mockStreamManager.closeLlmRelayChannel).not.toHaveBeenCalled();
    });
  });

  // Only isolated group members used to arm a deadline, so a callSubAgent child
  // ignored its `timeout` and ran for hours while the user waited.
  describe('callSubAgent timeout', () => {
    const virtualParams = {
      agentId: 'agent-1',
      instruction: 'Research the topic',
      parentMessageId: 'tool-msg-1',
      parentOperationId: 'parent-op-1',
      topicId: 'topic-1',
    };

    it('arms the deadline of a started child with its timeout', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execVirtualSubAgent({ ...virtualParams, timeout: 60_000 });

      // The child itself wraps up with a summary at the deadline.
      expect(execAgentSpy).toHaveBeenCalledWith(expect.objectContaining({ timeLimitMs: 60_000 }));

      expect(mockScheduleSubAgentTimeout).toHaveBeenCalledWith({
        operationId: 'op-123',
        parentOperationId: 'parent-op-1',
        threadId: 'thread-123',
        timeoutMs: 60_000,
        toolMessageId: 'tool-msg-1',
      });
    });

    it('arms the deadline of a background child too', async () => {
      vi.spyOn(service, 'execAgent').mockResolvedValue(createSuccessfulExecAgentResult());

      await service.execVirtualSubAgent({ ...virtualParams, background: true, timeout: 60_000 });

      expect(mockScheduleSubAgentTimeout).toHaveBeenCalledWith(
        expect.objectContaining({ operationId: 'op-123', timeoutMs: 60_000 }),
      );
    });

    it('arms nothing without a timeout or when the child did not start', async () => {
      const execAgentSpy = vi
        .spyOn(service, 'execAgent')
        .mockResolvedValue(createSuccessfulExecAgentResult());
      await service.execVirtualSubAgent(virtualParams);

      execAgentSpy.mockResolvedValue(createFailedExecAgentResult('no budget'));
      await service.execVirtualSubAgent({ ...virtualParams, timeout: 60_000 });

      expect(mockScheduleSubAgentTimeout).not.toHaveBeenCalled();
    });

    it('keeps the running child deadline when the instruction only steers it', async () => {
      mockThreadModel.findById.mockResolvedValue({
        agentId: 'agent-1',
        id: 'thread-old',
        metadata: { operationId: 'op-old' },
        sourceMessageId: 'tool-msg-0',
        status: ThreadStatus.Processing,
        topicId: 'topic-1',
        type: ThreadType.Isolation,
      });
      mockFindMessagePlugin.mockResolvedValue({
        apiName: 'callSubAgent',
        identifier: 'lobe-agent',
      });
      mockOperationFindById.mockImplementation(async (id: string) =>
        id === 'op-old' ? { status: 'running' } : { trigger: 'cli' },
      );
      mockQueueSubAgentSteer.mockResolvedValue({ queued: true });

      const result = await service.execVirtualSubAgent({
        ...virtualParams,
        threadId: 'thread-old',
        timeout: 60_000,
      });

      expect(result).toMatchObject({ steered: true });
      expect(mockScheduleSubAgentTimeout).not.toHaveBeenCalled();
    });
  });
});
