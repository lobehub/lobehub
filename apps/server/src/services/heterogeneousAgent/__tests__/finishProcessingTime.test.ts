// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import { HeterogeneousAgentService } from '..';

const STARTED_AT = new Date('2026-12-15T10:00:00Z');

const setup = (operation: Record<string, unknown>) => {
  vi.spyOn(CompletionLifecycle.prototype, 'registerFileWorks').mockResolvedValue(undefined as any);
  const dispatchHooks = vi
    .spyOn(CompletionLifecycle.prototype, 'dispatchHooks')
    .mockResolvedValue(undefined);
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => operation),
      settleRunning: vi.fn(async () => undefined),
    } as any,
    persistenceHandler: { finish: vi.fn(async () => undefined) } as any,
    snapshotStore: {
      loadPartial: vi.fn(async () => null),
      removePartial: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
    } as any,
    streamEventManager: { publishStreamEvent: vi.fn(async () => 'ok') } as any,
    traceLog: null,
    topicModel: {
      settleRunningOperation: vi.fn(async () => ({
        assistantMessageId: 'asst-1',
        status: 'settled',
      })),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });

  const finish = () =>
    service.heteroFinish({
      agentType: 'claude-code',
      operationId: 'op_1_agt_a1_tpc_t1_x',
      result: 'success',
      topicId: 'tpc-1',
    });

  return { dispatchHooks, finish };
};

describe('HeterogeneousAgentService.heteroFinish — processing time', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Regression: the completion state carried no start time, so every Claude Code / Codex run was
  // written with `processing_time_ms = null` and its deliveries showed no working time.
  it('completes the operation from when its row says the run started', async () => {
    const { dispatchHooks, finish } = setup({ metadata: {}, startedAt: STARTED_AT });

    await finish();

    await vi.waitFor(() => expect(dispatchHooks).toHaveBeenCalled());
    const [, state, reason] = dispatchHooks.mock.calls[0];
    expect(reason).toBe('done');
    expect(new Date(state.createdAt).getTime()).toBe(STARTED_AT.getTime());
  });

  it('falls back to when the row was created when the run never recorded a start', async () => {
    const { dispatchHooks, finish } = setup({ createdAt: STARTED_AT, metadata: {}, startedAt: null });

    await finish();

    await vi.waitFor(() => expect(dispatchHooks).toHaveBeenCalled());
    expect(new Date(dispatchHooks.mock.calls[0][1].createdAt).getTime()).toBe(STARTED_AT.getTime());
  });
});
