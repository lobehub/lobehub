/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentRuntimeService } from '..';
import { SubAgentBridgeUndeliverableError } from '../subAgentBridgeError';
import { setUpService } from './testUtils';

vi.mock('@lobechat/model-runtime', (...args) =>
  import('./testUtils').then((m) =>
    (m.lobechatModelRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

const { ssrfSafeFetch: mockSsrfSafeFetch } = vi.hoisted(() => ({ ssrfSafeFetch: vi.fn() }));

vi.mock('@lobechat/ssrf-safe-fetch', () => ({ ssrfSafeFetch: mockSsrfSafeFetch }));

// Mock trusted client to avoid server-side env access
vi.mock('@/libs/trusted-client', (...args) =>
  import('./testUtils').then((m) => (m.libsTrustedClientModule as (...a: any[]) => any)(...args)),
);

// Mock database and models
vi.mock('@/server/services/file', (...args) =>
  import('./testUtils').then((m) => (m.serverServicesFileModule as (...a: any[]) => any)(...args)),
);

vi.mock('@/database/models/message', (...args) =>
  import('./testUtils').then((m) =>
    (m.databaseModelsMessageModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/database/models/agent', (...args) =>
  import('./testUtils').then((m) => (m.databaseModelsAgentModule as (...a: any[]) => any)(...args)),
);

vi.mock('@/database/models/plugin', (...args) =>
  import('./testUtils').then((m) =>
    (m.databaseModelsPluginModule as (...a: any[]) => any)(...args),
  ),
);

// Mock ModelRuntime to avoid server-side env access
vi.mock('@/server/modules/ModelRuntime', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesModelRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

// Mock search service to avoid server-side env access
vi.mock('@/server/services/search', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverServicesSearchModule as (...a: any[]) => any)(...args),
  ),
);

// Mock factory and redis dependencies to break env import chains,
// so the barrel can be imported with real AgentRuntimeCoordinator + InMemory backends
vi.mock('@/server/modules/AgentRuntime/factory', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeFactoryModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/server/modules/AgentRuntime/redis', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeRedisModule as (...a: any[]) => any)(...args),
  ),
);

// Use real AgentRuntimeCoordinator with InMemory backends; only mock unrelated exports
vi.mock('@/server/modules/AgentRuntime', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

// Spread the real module and override only `AgentRuntime` (to stub `.step()`).
// Keeps the real status predicates + package-hosted executors (e.g. `finish`),
// so this mock survives future executor migrations without edits.
vi.mock('@lobechat/agent-runtime', (...args) =>
  import('./testUtils').then((m) =>
    (m.lobechatAgentRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/server/services/queue', (...args) =>
  import('./testUtils').then((m) => (m.serverServicesQueueModule as (...a: any[]) => any)(...args)),
);

// Mock Mecha module
vi.mock('@/server/modules/Mecha', (...args) =>
  import('./testUtils').then((m) => (m.serverModulesMechaModule as (...a: any[]) => any)(...args)),
);

// Mock model-bank
vi.mock('model-bank', (...args) =>
  import('./testUtils').then((m) => (m.modelBankModule as (...a: any[]) => any)(...args)),
);

/**
 * A `callSubAgent` child used to ignore its `timeout` and run until its step
 * cap — hours — while the user waited. At its deadline it now wraps up with a
 * summary, as at its step limit; these cover the result the parent gets for
 * that summary and the watchdog that stops a child that never wrote one.
 */
describe('AgentRuntimeService sub-agent timeout', () => {
  let service: AgentRuntimeService;
  let mockCoordinator: any;
  let mockQueueService: any;
  let updateToolMessage: ReturnType<typeof vi.fn>;

  const timeoutParams = {
    operationId: 'child-op-1',
    parentOperationId: 'parent-op-1',
    threadId: 'thread-1',
    timeoutMs: 30 * 60 * 1000,
    toolMessageId: 'tool-msg-1',
  };

  beforeEach(() => {
    ({ service, mockCoordinator, mockQueueService } = setUpService(
      AgentRuntimeService,
      'test-user-id',
    ));
    vi.spyOn((service as any).agentOperationModel, 'findById').mockResolvedValue({
      metadata: { _hooks: [] },
    });
    updateToolMessage = vi.fn().mockResolvedValue({ success: true });
    (service as any).messageModel.updateToolMessage = updateToolMessage;
    (service as any).messageModel.findMessagePlugin = vi
      .fn()
      .mockResolvedValue({ apiName: 'callSubAgent', identifier: 'lobe-agent' });
    (service as any).messageModel.query = vi.fn().mockResolvedValue([
      { content: 'Research the topic', id: 'u1', role: 'user' },
      { content: 'Found three sources so far.', id: 'a1', role: 'assistant' },
    ]);
    vi.spyOn(service, 'tryResumeParentFromAsyncTool').mockResolvedValue(true);
  });

  describe('watchdog', () => {
    it('schedules a delayed /run delivery keyed on the child, after the wrap-up grace', async () => {
      const schedule = vi.spyOn(mockQueueService, 'scheduleMessage').mockResolvedValue('m1');

      await service.scheduleSubAgentTimeout(timeoutParams);

      expect(schedule).toHaveBeenCalledWith(
        expect.objectContaining({
          // 30-minute deadline + 3 minutes to write the summary.
          delay: 33 * 60 * 1000,
          operationId: 'child-op-1',
          payload: { subAgentTimeout: timeoutParams },
          stepIndex: 0,
        }),
      );
    });

    it('no-ops when the child already finished', async () => {
      mockCoordinator.loadAgentStatus.mockResolvedValue('done');
      const interruptSpy = vi.spyOn(service, 'interruptOperation');
      const bridgeSpy = vi.spyOn(service, 'completeSubAgentBridge');

      const result = await service.executeStep({
        operationId: 'child-op-1',
        stepIndex: 0,
        subAgentTimeout: timeoutParams,
      } as any);

      expect(result).toMatchObject({ nextStepScheduled: false, success: true });
      expect(interruptSpy).not.toHaveBeenCalled();
      expect(bridgeSpy).not.toHaveBeenCalled();
      expect(mockCoordinator.loadAgentState).not.toHaveBeenCalled();
    });

    it('interrupts a running child and reports the timeout to its parent', async () => {
      mockCoordinator.loadAgentStatus.mockResolvedValue('running');
      mockCoordinator.loadAgentState.mockResolvedValue({ status: 'running' });
      const interruptSpy = vi.spyOn(service, 'interruptOperation').mockResolvedValue(true);
      const bridgeSpy = vi.spyOn(service, 'completeSubAgentBridge');

      const result = await service.executeStep({
        operationId: 'child-op-1',
        stepIndex: 0,
        subAgentTimeout: timeoutParams,
      } as any);

      expect(interruptSpy).toHaveBeenCalledWith('child-op-1', { deferParkSettle: true });
      expect(bridgeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          errorMessage: 'Sub-agent timed out after 30 minutes',
          operationId: 'child-op-1',
          parentOperationId: 'parent-op-1',
          reason: 'timeout',
          threadId: 'thread-1',
          toolMessageId: 'tool-msg-1',
        }),
      );
      expect(result.nextStepScheduled).toBe(true);
    });

    describe('child parked on its own async tool', () => {
      let dispatchHooks: ReturnType<typeof vi.spyOn>;
      const timeOut = () =>
        service.executeStep({
          operationId: 'child-op-1',
          stepIndex: 0,
          subAgentTimeout: timeoutParams,
        } as any);

      beforeEach(() => {
        mockCoordinator.loadAgentStatus.mockResolvedValue('waiting_for_async_tool');
        mockCoordinator.loadAgentState.mockResolvedValue({ status: 'waiting_for_async_tool' });
        vi.spyOn((service as any).agentOperationModel, 'settleAsyncToolWait').mockResolvedValue(
          true,
        );
        dispatchHooks = vi
          .spyOn((service as any).completionLifecycle, 'dispatchHooks')
          .mockResolvedValue(undefined);
      });

      it('reports the timeout before the child ends as interrupted', async () => {
        const bridgeSpy = vi.spyOn(service, 'completeSubAgentBridge').mockResolvedValue(true);

        await timeOut();

        expect(dispatchHooks).toHaveBeenCalledExactlyOnceWith(
          'child-op-1',
          expect.objectContaining({ status: 'interrupted' }),
          'interrupted',
          { meterLost: true },
        );
        expect(bridgeSpy.mock.invocationCallOrder[0]).toBeLessThan(
          dispatchHooks.mock.invocationCallOrder[0],
        );
      });

      it('still ends the child when the report fails', async () => {
        // The retried watchdog finds an interrupted child and does nothing, so
        // this is the only chance to end it.
        vi.spyOn(service, 'completeSubAgentBridge').mockRejectedValue(new Error('db down'));

        await timeOut().catch(() => undefined);

        expect(dispatchHooks).toHaveBeenCalledTimes(1);
      });
    });

    it('acks the watchdog when the parent placeholder is gone', async () => {
      mockCoordinator.loadAgentStatus.mockResolvedValue('running');
      mockCoordinator.loadAgentState.mockResolvedValue({ status: 'running' });
      vi.spyOn(service, 'interruptOperation').mockResolvedValue(true);
      vi.spyOn(service, 'completeSubAgentBridge').mockRejectedValue(
        new SubAgentBridgeUndeliverableError('placeholder_gone', {
          parentOperationId: 'parent-op-1',
          toolMessageId: 'tool-msg-1',
        }),
      );

      const result = await service.executeStep({
        operationId: 'child-op-1',
        stepIndex: 0,
        subAgentTimeout: timeoutParams,
      } as any);

      expect(result).toMatchObject({ nextStepScheduled: false, success: true });
    });
  });

  describe('summary written at the deadline', () => {
    const summaryState = {
      forceFinish: true,
      forceFinishReason: 'time_limit',
      maxSteps: 100,
      messages: [
        { content: 'Research the topic', role: 'user' },
        { content: 'Done: A and B. Remaining: C. Next: check C.', role: 'assistant' },
      ],
      status: 'done',
      timeLimit: { deadline: '2026-11-30T10:30:00.000Z', timeoutMs: 30 * 60 * 1000 },
    };
    const bridgeSummary = () =>
      service.completeSubAgentBridge({
        finalState: summaryState as any,
        operationId: 'child-op-1',
        parentOperationId: 'parent-op-1',
        reason: 'done',
        threadId: 'thread-1',
        toolMessageId: 'tool-msg-1',
      });

    it('hands a waiting parent the summary, marked as cut short by the time limit', async () => {
      await bridgeSummary();

      expect(updateToolMessage).toHaveBeenCalledWith(
        'tool-msg-1',
        expect.objectContaining({
          content:
            'Done: A and B. Remaining: C. Next: check C.' +
            '\n\nNote: the sub-agent stopped at its time limit (30 minutes) before finishing, so the answer above may be incomplete. To finish the remaining work, call callSubAgent again with this subAgentId.' +
            '\n\n<sub_agent id="thread-1" />',
          pluginError: null,
          pluginState: expect.objectContaining({ status: 'completed', timedOut: true }),
        }),
      );
      expect(service.tryResumeParentFromAsyncTool).toHaveBeenCalled();
    });

    it('delivers the marked summary to a background parent', async () => {
      (service as any).messageModel.findMessagePlugin = vi.fn(async () => ({
        apiName: 'callSubAgent',
        identifier: 'lobe-agent',
        state: { background: true, status: 'pending' },
      }));
      (service as any).messageModel.findById = vi
        .fn()
        .mockResolvedValue({ id: 'tool-msg-1', topicId: 'topic-1' });
      (service as any).messageModel.releaseCancelSuppressedDelivery = vi.fn().mockResolvedValue([]);
      (service as any).delegate.deliverBackgroundSubAgentResults = vi
        .fn()
        .mockResolvedValue(undefined);

      await bridgeSummary();

      const [, update] = updateToolMessage.mock.calls[0];
      expect(update.pluginState).toMatchObject({ status: 'completed', timedOut: true });
      expect(update.pluginState.result).toBe(
        'Done: A and B. Remaining: C. Next: check C.\n\nNote: the sub-agent stopped at its time limit (30 minutes) before finishing, so the answer above may be incomplete.',
      );
    });
  });

  describe('timeout result when no summary came', () => {
    const bridgeTimeout = () =>
      service.completeSubAgentBridge({
        errorMessage: 'Sub-agent timed out after 30 minutes',
        finalState: { status: 'running' } as any,
        operationId: 'child-op-1',
        parentOperationId: 'parent-op-1',
        reason: 'timeout',
        threadId: 'thread-1',
        toolMessageId: 'tool-msg-1',
      });

    it('tells a waiting parent it timed out, with its last progress and its id', async () => {
      await bridgeTimeout();

      expect(updateToolMessage).toHaveBeenCalledWith(
        'tool-msg-1',
        expect.objectContaining({
          content:
            'Sub-agent timed out after 30 minutes and was stopped before it finished. Anything it already did is kept in its thread.' +
            '\n\nIts last reply before the timeout:\n\nFound three sources so far.' +
            '\n\n<sub_agent id="thread-1" />',
          onlyIfEmpty: true,
          pluginError: { message: 'Sub-agent timed out after 30 minutes' },
          pluginState: expect.objectContaining({ status: 'error', timedOut: true }),
        }),
      );
      expect(service.tryResumeParentFromAsyncTool).toHaveBeenCalledWith(
        { parentOperationId: 'parent-op-1' },
        { knownFulfilledMessageId: 'tool-msg-1', scheduleVerifyOnHold: true },
      );
    });

    describe('background sub-agent', () => {
      let deliver: ReturnType<typeof vi.fn>;
      let pluginState: Record<string, unknown>;

      beforeEach(() => {
        pluginState = { background: true, status: 'pending' };
        (service as any).messageModel.findMessagePlugin = vi.fn(async () => ({
          apiName: 'callSubAgent',
          identifier: 'lobe-agent',
          state: pluginState,
        }));
        (service as any).messageModel.findById = vi
          .fn()
          .mockResolvedValue({ id: 'tool-msg-1', topicId: 'topic-1' });
        (service as any).messageModel.releaseCancelSuppressedDelivery = vi
          .fn()
          .mockResolvedValue([]);
        deliver = vi.fn().mockResolvedValue(undefined);
        (service as any).delegate.deliverBackgroundSubAgentResults = deliver;
      });

      it('stores the timeout as its result and delivers it', async () => {
        await bridgeTimeout();

        const [, update] = updateToolMessage.mock.calls[0];
        expect(update.content).toBeUndefined();
        expect(update.pluginState).toMatchObject({ status: 'error', timedOut: true });
        expect(update.pluginState.result).toContain('timed out after 30 minutes');
        expect(update.pluginState.result).toContain('Found three sources so far.');
        expect(deliver).toHaveBeenCalledWith({ topicId: 'topic-1' });
      });

      it('keeps the timeout result when the interrupted child completes afterwards', async () => {
        pluginState = { ...pluginState, result: 'timed out', status: 'error', timedOut: true };

        await service.completeSubAgentBridge({
          operationId: 'child-op-1',
          parentOperationId: 'parent-op-1',
          reason: 'interrupted',
          threadId: 'thread-1',
          toolMessageId: 'tool-msg-1',
        });

        expect(updateToolMessage).not.toHaveBeenCalled();
        expect(deliver).not.toHaveBeenCalled();
      });
    });
  });
});
