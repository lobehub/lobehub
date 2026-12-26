// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import { HeterogeneousAgentService } from '..';

const backfill = vi.hoisted(() => vi.fn(async () => true));

const finishAgentRunMeter = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/business/server/agent-run/runMeter', () => ({
  finishAgentRunMeter,
  signalAgentRunMeter: vi.fn(async () => {}),
}));
vi.mock('@/database/models/agentOperationTotals', () => ({
  AgentOperationTotalsModel: vi.fn().mockImplementation(function () {
    return { backfill };
  }),
}));

const OPERATION_ID = 'op_1_agt_a1_tpc_t1_x';

const PARTIAL = {
  heteroSessionUsage: { totalCost: 0.02, totalTokens: 300 },
  model: 'claude-opus-4-8',
  provider: 'claude-code',
  startedAt: 1000,
  steps: [
    {
      completedAt: 19_000,
      stepIndex: 0,
      stepType: 'call_tool',
      startedAt: 1000,
      toolsCalling: [{ apiName: 'build_part', id: 'toolu_01', identifier: 'caller' }],
      totalTokens: 200,
    },
    {
      completedAt: 23_000,
      stepIndex: 1,
      stepType: 'call_llm',
      startedAt: 20_000,
      totalTokens: 100,
    },
  ],
};

const setup = ({
  rowStatus = 'done',
  settle = { assistantMessageId: 'asst-1', status: 'settled' } as Record<string, unknown>,
} = {}) => {
  const store = {
    loadPartial: vi.fn(async () => structuredClone(PARTIAL)),
    removePartial: vi.fn(async () => undefined),
    save: vi.fn(async () => undefined),
  };
  vi.spyOn(CompletionLifecycle.prototype, 'registerFileWorks').mockResolvedValue(undefined);
  const dispatchHooks = vi
    .spyOn(CompletionLifecycle.prototype, 'dispatchHooks')
    .mockResolvedValue(undefined);
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {}, status: rowStatus })),
      settleRunning: vi.fn(async () => true),
    } as any,
    persistenceHandler: { finish: vi.fn(async () => undefined) } as any,
    snapshotStore: store as any,
    streamEventManager: { publishStreamEvent: vi.fn(async () => 'ok') } as any,
    traceLog: null,
    topicModel: {
      settleRunningOperation: vi.fn(async () => settle),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
    workspaceId: 'ws-1',
  });
  const finish = (result: 'cancelled' | 'error' | 'success') =>
    service.heteroFinish({
      agentType: 'claude-code',
      operationId: OPERATION_ID,
      result,
      topicId: 't1',
    });
  return { dispatchHooks, finish, store };
};

const fullTotals = expect.objectContaining({
  firstTurnMs: 18_000,
  llmCalls: 2,
  stepCount: 2,
  toolCalls: 1,
  totalCost: 0.02,
  totalTokens: 300,
  traceS3Key: expect.stringContaining(OPERATION_ID),
});

describe('HeterogeneousAgentService.heteroFinish — operation totals', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('writes the snapshot and totals on a cancel, keeping the sources for the final finish', async () => {
    const { dispatchHooks, finish, store } = setup({ rowStatus: 'running' });

    await finish('cancelled');

    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.removePartial).not.toHaveBeenCalled();
    expect(backfill).toHaveBeenCalledWith(OPERATION_ID, fullTotals);
    expect(dispatchHooks).not.toHaveBeenCalled();
  });

  it('fills in the totals of a run stopped after it finished, keeping it interrupted', async () => {
    const { finish } = setup({ rowStatus: 'interrupted' });

    await finish('success');

    expect(backfill).toHaveBeenCalledWith(OPERATION_ID, fullTotals, {
      cancelledAfterFinish: true,
    });
  });

  it('adds only the first turn to a run its completion settled', async () => {
    const { finish } = setup({ rowStatus: 'done' });

    await finish('success');

    expect(backfill).toHaveBeenCalledWith(
      OPERATION_ID,
      { firstTurnMs: 18_000 },
      { cancelledAfterFinish: false },
    );
  });

  it('writes the trace and ends the run time of a finish that lost its topic to a newer run', async () => {
    const { finish, store } = setup({
      rowStatus: 'running',
      settle: { activeOperationId: 'op-newer', status: 'conflict' },
    });

    await finish('success');

    expect(store.save).toHaveBeenCalledTimes(1);
    expect(backfill).toHaveBeenCalledWith(OPERATION_ID, fullTotals);
    expect(finishAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: OPERATION_ID, reason: 'done' }),
    );
  });
});
