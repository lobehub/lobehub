// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface AgentSignalRedisTestGlobal {
  __agentSignalRedisClient?: typeof mockRedis | null;
}

const mockRedis = {
  del: vi.fn(),
  expire: vi.fn(),
  hgetall: vi.fn(),
  hset: vi.fn(),
  set: vi.fn(),
};

const stubUiMessagesSnapshot = (service: unknown) => {
  (
    service as { messageServiceInstance?: { queryMessages: ReturnType<typeof vi.fn> } }
  ).messageServiceInstance = {
    queryMessages: vi.fn().mockResolvedValue([]),
  };
};

/**
 * `executeStep` refuses to run when the durable terminal check fails. These
 * tests exercise the step loop with an empty database stand-in, so give the
 * operation row the non-terminal status a live run would have.
 */
const stubRunningDurableOperation = (service: unknown) => {
  vi.spyOn(
    (service as { agentOperationModel: { findById: (...args: any[]) => any } }).agentOperationModel,
    'findById',
  ).mockResolvedValue({ status: 'running' } as any);
};

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'http://localhost:3010' } }));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return {
      create: vi.fn(),
      query: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
    };
  }),
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));
vi.mock('@/server/modules/AgentRuntime', () => ({
  AgentRuntimeCoordinator: vi.fn().mockImplementation(function () {
    return {
      createAgentOperation: vi.fn(),
      getOperationMetadata: vi.fn(),
      isInterrupted: vi.fn().mockResolvedValue(false),
      hasQueuedMessages: vi.fn().mockResolvedValue(false),
      loadAgentState: vi.fn(),
      isStopped: vi.fn().mockResolvedValue(false),
      loadAgentStatus: vi.fn().mockResolvedValue(null),
      releaseStepLock: vi.fn().mockResolvedValue(undefined),
      saveAgentState: vi.fn(),
      saveStepResult: vi.fn(),
      tryClaimStep: vi.fn().mockResolvedValue(true),
      refreshStepLock: vi.fn().mockResolvedValue(true),
    };
  }),
  createStreamEventManager: vi.fn(function () {
    return {
      cleanupOperation: vi.fn(),
      publishAgentRuntimeEnd: vi.fn(),
      publishAgentRuntimeInit: vi.fn(),
      publishStreamEvent: vi.fn(),
    };
  }),
}));
vi.mock('@/server/modules/AgentRuntime/RuntimeExecutors', () => ({
  createRuntimeExecutors: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/server/services/mcp', () => ({ mcpService: {} }));
vi.mock('@/server/services/queue', () => ({
  QueueService: vi.fn().mockImplementation(function () {
    return {
      getImpl: vi.fn(function () {
        return {};
      }),
      scheduleMessage: vi.fn(),
    };
  }),
}));
vi.mock('@/server/services/queue/impls', () => ({
  LocalQueueServiceImpl: class {},
  isQueueAgentRuntimeEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../agentSignal/featureGate', () => ({
  isAgentSignalEnabledForUser: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/server/services/toolExecution', () => ({
  ToolExecutionService: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@/server/services/toolExecution/builtin', () => ({
  BuiltinToolsExecutor: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('@lobechat/builtin-tools/dynamicInterventionAudits', () => ({
  dynamicInterventionAudits: [],
}));

describe('AgentRuntimeService Agent Signal hook integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as AgentSignalRedisTestGlobal).__agentSignalRedisClient = undefined;
  });

  it.each([undefined, 'visitor-1'])(
    'emits step signals only for owner turns (isolated visitor: %s)',
    { timeout: 60_000 },
    async (isolatedVisitorUserId) => {
      (globalThis as AgentSignalRedisTestGlobal).__agentSignalRedisClient = mockRedis;
      mockRedis.set.mockResolvedValue('OK');
      mockRedis.del.mockResolvedValue(1);
      mockRedis.hgetall.mockResolvedValue({});
      mockRedis.hset.mockResolvedValue(1);
      mockRedis.expire.mockResolvedValue(1);

      const { AgentRuntimeService } = await import('../AgentRuntimeService');
      const service = new AgentRuntimeService({} as any, 'user-1', { queueService: null });
      stubUiMessagesSnapshot(service);
      stubRunningDurableOperation(service);
      const coordinator = (service as any).coordinator;
      const principal = { actor: { isolatedVisitorUserId } };

      vi.spyOn(coordinator, 'loadAgentState').mockResolvedValue({
        principal,
        createdAt: new Date().toISOString(),
        lastModified: new Date().toISOString(),
        messages: [{ content: 'hello', role: 'user' }],
        origin: {
          agentId: 'agent-1',
          topicId: 'topic-1',
          userId: 'user-1',
        },
        operationId: 'op-1',
        status: 'running',
        stepCount: 0,
        usage: { llm: { tokens: { total: 10 } }, tools: { totalCalls: 0 } },
      });

      vi.spyOn(service as any, 'createAgentRuntime').mockReturnValue({
        runtime: {
          step: vi.fn().mockResolvedValue({
            events: [{ result: { content: 'done' }, type: 'llm_result' }],
            newState: {
              principal,
              createdAt: new Date().toISOString(),
              origin: {
                agentId: 'agent-1',
                topicId: 'topic-1',
                userId: 'user-1',
              },
              messages: [
                { content: 'hello', role: 'user' },
                { content: 'done', role: 'assistant' },
              ],
              status: 'done',
              stepCount: 1,
              usage: { llm: { apiCalls: 1, tokens: { total: 10 } }, tools: { totalCalls: 0 } },
            },
            nextContext: undefined,
          }),
        },
      });

      await service.executeStep({
        context: { phase: 'user_input' } as any,
        operationId: 'op-1',
        stepIndex: 0,
      });

      if (isolatedVisitorUserId) {
        expect(mockRedis.set).not.toHaveBeenCalled();
        expect(mockRedis.hset).not.toHaveBeenCalled();
        return;
      }
      expect(mockRedis.set).toHaveBeenCalledWith(
        expect.stringContaining('runtime.before_step'),
        '1',
        'EX',
        300,
        'NX',
      );
      expect(mockRedis.set).toHaveBeenCalledWith(
        expect.stringContaining('runtime.after_step'),
        '1',
        'EX',
        300,
        'NX',
      );
      expect(mockRedis.hset).toHaveBeenCalledWith('agent-signal:window:topic:topic-1', {
        eventCount: '1',
        lastEventAt: expect.any(String),
        lastEventId: expect.stringContaining('runtime.before_step'),
      });
    },
  );

  /**
   * @example
   * await service.executeStep({ context, operationId: 'op-1', stepIndex: 0 });
   * expect(savedSnapshot.steps[0].events.some((event) => event.type === 'agent_signal.source')).toBe(true);
   */
  it('records agent signal trace events into snapshot steps', { timeout: 10_000 }, async () => {
    (globalThis as AgentSignalRedisTestGlobal).__agentSignalRedisClient = mockRedis;
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.del.mockResolvedValue(1);
    mockRedis.hgetall.mockResolvedValue({});
    mockRedis.hset.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);

    let partialSnapshot: any = null;
    let savedSnapshot: any = null;
    const snapshotStore = {
      loadPartial: vi.fn(async () => partialSnapshot),
      removePartial: vi.fn(async () => {
        partialSnapshot = null;
      }),
      save: vi.fn(async (snapshot) => {
        savedSnapshot = snapshot;
      }),
      savePartial: vi.fn(async (_operationId, partial) => {
        partialSnapshot = partial;
      }),
    };

    const { AgentRuntimeService } = await import('../AgentRuntimeService');
    const service = new AgentRuntimeService({} as any, 'user-1', {
      queueService: null,
      snapshotStore: snapshotStore as any,
    });
    stubUiMessagesSnapshot(service);
    stubRunningDurableOperation(service);
    const coordinator = (service as any).coordinator;

    vi.spyOn(coordinator, 'loadAgentState').mockResolvedValue({
      createdAt: new Date().toISOString(),
      lastModified: new Date().toISOString(),
      messages: [{ content: 'hello', role: 'user' }],
      origin: {
        agentId: 'agent-1',
        topicId: 'topic-1',
        userId: 'user-1',
      },
      operationId: 'op-1',
      status: 'running',
      stepCount: 0,
      usage: { llm: { tokens: { total: 10 } }, tools: { totalCalls: 0 } },
    });

    vi.spyOn(service as any, 'createAgentRuntime').mockReturnValue({
      runtime: {
        step: vi.fn().mockResolvedValue({
          events: [{ result: { content: 'done' }, type: 'llm_result' }],
          newState: {
            createdAt: new Date().toISOString(),
            origin: {
              agentId: 'agent-1',
              topicId: 'topic-1',
              userId: 'user-1',
            },
            messages: [
              { content: 'hello', role: 'user' },
              { content: 'done', role: 'assistant' },
            ],
            status: 'done',
            stepCount: 1,
            usage: { llm: { apiCalls: 1, tokens: { total: 10 } }, tools: { totalCalls: 0 } },
          },
          nextContext: undefined,
        }),
      },
    });

    await service.executeStep({
      context: { phase: 'user_input' } as any,
      operationId: 'op-1',
      stepIndex: 0,
    });

    expect(savedSnapshot).toBeDefined();
    expect(savedSnapshot.steps).toHaveLength(1);
    expect(savedSnapshot.steps[0].events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'agent_signal.source' }),
        expect.objectContaining({
          data: expect.objectContaining({ sourceId: 'op-1:complete:done' }),
          type: 'agent_signal.source',
        }),
      ]),
    );
  });

  /**
   * @example
   * await service.executeStep({ context, operationId: 'op-1', stepIndex: 0 });
   * expect(savedSnapshot.steps[0].events.some((event) => event.type === 'agent_signal.result')).toBe(true);
   */
  it('keeps completion signal events even when completion hooks fail afterward', async () => {
    (globalThis as AgentSignalRedisTestGlobal).__agentSignalRedisClient = mockRedis;
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.del.mockResolvedValue(1);
    mockRedis.hgetall.mockResolvedValue({});
    mockRedis.hset.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);

    let partialSnapshot: any = null;
    let savedSnapshot: any = null;
    const snapshotStore = {
      loadPartial: vi.fn(async () => partialSnapshot),
      removePartial: vi.fn(async () => {
        partialSnapshot = null;
      }),
      save: vi.fn(async (snapshot) => {
        savedSnapshot = snapshot;
      }),
      savePartial: vi.fn(async (_operationId, partial) => {
        partialSnapshot = partial;
      }),
    };

    const { hookDispatcher } = await import('../hooks');
    const dispatchSpy = vi
      .spyOn(hookDispatcher, 'dispatch')
      .mockRejectedValueOnce(new Error('hook boom'));

    const { AgentRuntimeService } = await import('../AgentRuntimeService');
    const service = new AgentRuntimeService({} as any, 'user-1', {
      queueService: null,
      snapshotStore: snapshotStore as any,
    });
    stubUiMessagesSnapshot(service);
    stubRunningDurableOperation(service);
    const coordinator = (service as any).coordinator;

    vi.spyOn(coordinator, 'loadAgentState').mockResolvedValue({
      createdAt: new Date().toISOString(),
      lastModified: new Date().toISOString(),
      messages: [{ content: 'hello', role: 'user' }],
      host: {
        hooks: ['serialized-hook'],
      },
      origin: {
        agentId: 'agent-1',
        topicId: 'topic-1',
        userId: 'user-1',
      },
      operationId: 'op-1',
      status: 'running',
      stepCount: 0,
      usage: { llm: { tokens: { total: 10 } }, tools: { totalCalls: 0 } },
    });

    vi.spyOn(service as any, 'createAgentRuntime').mockReturnValue({
      runtime: {
        step: vi.fn().mockResolvedValue({
          events: [{ result: { content: 'done' }, type: 'llm_result' }],
          newState: {
            createdAt: new Date().toISOString(),
            host: {
              hooks: ['serialized-hook'],
            },
            origin: {
              agentId: 'agent-1',
              topicId: 'topic-1',
              userId: 'user-1',
            },
            messages: [
              { content: 'hello', role: 'user' },
              { content: 'done', role: 'assistant' },
            ],
            status: 'done',
            stepCount: 1,
            usage: { llm: { apiCalls: 1, tokens: { total: 10 } }, tools: { totalCalls: 0 } },
          },
          nextContext: undefined,
        }),
      },
    });

    await service.executeStep({
      context: { phase: 'user_input' } as any,
      operationId: 'op-1',
      stepIndex: 0,
    });

    expect(dispatchSpy).toHaveBeenCalled();
    expect(savedSnapshot.steps[0].events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({ sourceId: 'op-1:complete:done' }),
          type: 'agent_signal.source',
        }),
      ]),
    );
  });
});
