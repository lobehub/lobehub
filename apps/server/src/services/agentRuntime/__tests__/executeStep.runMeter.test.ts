// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntimeService } from '../AgentRuntimeService';
import { stubRunningDurableOperation } from '../AgentRuntimeService/__tests__/testUtils';

const meter = vi.hoisted(() => ({
  finishAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  signalAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  startAgentRunMeter: vi.fn(async (_params: unknown) => {}),
}));
vi.mock('@/business/server/agent-run/runMeter', () => meter);

// Mock all heavy dependencies to isolate executeStep logic
vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'http://localhost:3010' } }));
vi.mock('@/database/models/message', () => ({
  MessageModel: vi.fn().mockImplementation(function () {
    return { query: vi.fn().mockResolvedValue([]) };
  }),
}));
vi.mock('@/server/modules/AgentRuntime', () => ({
  AgentRuntimeCoordinator: vi.fn().mockImplementation(function () {
    return {
      loadAgentState: vi.fn(),
      isStopped: vi.fn().mockResolvedValue(false),
      loadAgentStatus: vi.fn().mockResolvedValue(null),
      saveAgentState: vi.fn(),
      saveStepResult: vi.fn(),
      createAgentOperation: vi.fn(),
      getOperationMetadata: vi.fn(),
      isInterrupted: vi.fn().mockResolvedValue(false),
      hasQueuedMessages: vi.fn().mockResolvedValue(false),
      tryClaimStep: vi.fn().mockResolvedValue(true),
      releaseStepLock: vi.fn().mockResolvedValue(undefined),
      refreshStepLock: vi.fn().mockResolvedValue(true),
    };
  }),
  createStreamEventManager: vi.fn(function () {
    return {
      publishStreamEvent: vi.fn(),
      publishAgentRuntimeEnd: vi.fn(),
      publishAgentRuntimeInit: vi.fn(),
      cleanupOperation: vi.fn(),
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
  LocalQueueServiceImpl: class {
    setExecutionCallback() {}
  },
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

beforeEach(() => {
  stubRunningDurableOperation();
});

describe('AgentRuntimeService.executeStep - run meter', () => {
  const setup = (state: Record<string, unknown>, newState?: Record<string, unknown>) => {
    const service = new AgentRuntimeService({} as any, 'user-1', { queueService: null });
    const base = { lastModified: new Date().toISOString(), messages: [], operationId: 'op-meter' };
    (service as any).coordinator.loadAgentState = vi.fn().mockResolvedValue({ ...base, ...state });
    vi.spyOn((service as any).completionLifecycle, 'emitSignalEvents').mockResolvedValue([]);
    vi.spyOn((service as any).completionLifecycle, 'persistCompletion').mockResolvedValue({});
    vi.spyOn(service as any, 'createAgentRuntime').mockResolvedValue({
      runtime: {
        step: vi.fn().mockResolvedValue({ events: [], newState: { ...base, ...newState } }),
      },
    });
    return service;
  };
  const signals = () =>
    meter.signalAgentRunMeter.mock.calls.map(([params]) => (params as { state?: string }).state);

  beforeEach(() => {
    meter.signalAgentRunMeter.mockClear();
  });

  it.each([
    ['a parked run', { status: 'waiting_for_async_tool', stepCount: 3 }],
    ['a step that already ran', { status: 'running', stepCount: 10 }],
  ])('does not report work when a step is redelivered to %s', async (_name, state) => {
    await setup(state).executeStep({ operationId: 'op-meter', stepIndex: 2 });

    expect(signals()).not.toContain('working');
  });

  it('reports no more work once the step parks the run', async () => {
    vi.useFakeTimers({ toFake: ['clearInterval', 'setInterval'] });
    try {
      const parked = setup(
        { status: 'running', stepCount: 2 },
        { status: 'waiting_for_async_tool', stepCount: 3 },
      );
      await parked.executeStep({ operationId: 'op-meter', stepIndex: 2 });
      vi.advanceTimersByTime(10 * 60_000);

      expect(signals()).toEqual(['working', 'delegating']);
    } finally {
      vi.useRealTimers();
    }
  });
});
