// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import { HeterogeneousAgentService } from '..';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A partial as `heteroIngest` leaves it: one model turn and the session usage. */
const PARTIAL = {
  heteroSessionUsage: { totalCost: 0.02, totalTokens: 300 },
  model: 'claude-opus-4-8',
  provider: 'claude-code',
  startedAt: 1,
  steps: [{ stepIndex: 0, stepType: 'call_llm', totalTokens: 300 }],
};

/**
 * `heteroFinish` with a real trace recorder over an in-memory store whose
 * snapshot upload stays in flight until `releaseUpload()` (or fails with
 * `uploadError`). Lifecycle writes are stubbed; `order` records what ran.
 */
const setup = ({
  settle = { assistantMessageId: 'asst-1', status: 'settled' },
  uploadError,
}: { settle?: Record<string, unknown>; uploadError?: Error } = {}) => {
  const order: string[] = [];
  let releaseUpload!: () => void;
  const store = {
    loadPartial: vi.fn(async () => structuredClone(PARTIAL)),
    removePartial: vi.fn(async () => {
      order.push('partial removed');
    }),
    save: vi.fn(() => {
      order.push('upload started');
      if (uploadError) return Promise.reject(uploadError);
      return new Promise<void>((resolve) => {
        releaseUpload = () => {
          order.push('upload done');
          resolve();
        };
      });
    }),
  };
  vi.spyOn(CompletionLifecycle.prototype, 'registerFileWorks').mockImplementation(
    async (_operationId, state) => {
      order.push('works');
      state.metadata._fileWorksRegistered = true;
    },
  );
  const dispatchHooks = vi
    .spyOn(CompletionLifecycle.prototype, 'dispatchHooks')
    .mockImplementation(async () => {
      order.push('complete');
    });
  const publishStreamEvent = vi.fn(async (_operationId: string, event: { type: string }) => {
    if (event.type === 'agent_runtime_end') order.push('end');
    return 'ok';
  });
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {} })),
      settleRunning: vi.fn(async () => undefined),
    } as any,
    persistenceHandler: { finish: vi.fn(async () => undefined) } as any,
    snapshotStore: store as any,
    streamEventManager: { publishStreamEvent } as any,
    // The partial path, as on a deployment without Redis.
    traceLog: null,
    topicModel: {
      settleRunningOperation: vi.fn(async () => settle),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });

  const finish = (result: 'cancelled' | 'error' | 'success') =>
    service.heteroFinish({
      agentType: 'claude-code',
      operationId: 'op_1_agt_a1_tpc_t1_x',
      result,
      topicId: 'tpc-1',
    });

  return { dispatchHooks, finish, order, releaseUpload: () => releaseUpload(), store };
};

describe('HeterogeneousAgentService.heteroFinish — trace snapshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The upload and the partial's deletion were two R2 round trips (~1 s) in
  // front of `agent_runtime_end`, so a finished run kept showing as running.
  it('ends the run without waiting for the snapshot upload', async () => {
    const { finish, order, releaseUpload } = setup();

    const done = finish('success');
    await vi.waitFor(() => expect(order).toContain('end'));

    expect(order).toEqual(['upload started', 'works', 'end']);

    releaseUpload();
    await done;
  });

  it('completes the operation only once the snapshot it points at is written', async () => {
    const { finish, order, releaseUpload } = setup();

    const done = finish('success');
    await vi.waitFor(() => expect(order).toContain('end'));
    await flush();
    expect(order).not.toContain('complete');

    releaseUpload();
    await done;

    expect(order).toEqual([
      'upload started',
      'works',
      'end',
      'upload done',
      'partial removed',
      'complete',
    ]);
  });

  it('keeps the run totals on the operation when the upload fails', async () => {
    const { dispatchHooks, finish } = setup({ uploadError: new Error('R2 down') });

    await finish('success');

    const [, state] = dispatchHooks.mock.calls[0] as [string, any];
    expect(state).toMatchObject({ cost: { total: 0.02 }, model: 'claude-opus-4-8' });
    expect(state.usage.llm.tokens.total).toBe(300);
  });

  it('leaves the trace alone on a cancelled finish', async () => {
    const { finish, store } = setup();

    await finish('cancelled');

    expect(store.loadPartial).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('does not write the snapshot for a finish another operation superseded', async () => {
    const { finish, store } = setup({
      settle: { activeOperationId: 'op-newer', status: 'conflict' },
    });

    await finish('success');

    expect(store.save).not.toHaveBeenCalled();
    expect(store.removePartial).not.toHaveBeenCalled();
  });
});
