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
  partial = PARTIAL as Record<string, unknown>,
  settle = { assistantMessageId: 'asst-1', status: 'settled' },
  traceLog = null,
  uploadError,
}: {
  partial?: Record<string, unknown>;
  settle?: Record<string, unknown>;
  traceLog?: any;
  uploadError?: Error;
} = {}) => {
  const order: string[] = [];
  let releaseUpload!: () => void;
  const store = {
    loadPartial: vi.fn(async () => structuredClone(partial)),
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
    // The partial path, as on a deployment without Redis, unless a log is given.
    traceLog,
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
    // The partial goes only after the operation is settled, off the request.
    await vi.waitFor(() => expect(order).toContain('partial removed'));

    expect(order).toEqual([
      'upload started',
      'works',
      'end',
      'upload done',
      'complete',
      'partial removed',
    ]);
  });

  // Regression: the partial was deleted as soon as the snapshot was uploaded, so
  // when `completeOperation` then failed, the retry of the finish found nothing
  // to roll up and wrote the operation without model, provider, cost and usage.
  it('keeps the partial when completing the operation fails, so a retry still has totals', async () => {
    const { dispatchHooks, finish, order, releaseUpload, store } = setup();
    dispatchHooks.mockRejectedValueOnce(new Error('db down'));

    const first = finish('success');
    const settled = first.catch((e) => e);
    await vi.waitFor(() => expect(order).toContain('upload started'));
    releaseUpload();
    expect(((await settled) as Error).message).toBe('db down');
    await flush();
    expect(store.removePartial).not.toHaveBeenCalled();

    // The retry rebuilds the totals from the partial that is still there.
    const retry = finish('success');
    await vi.waitFor(() => expect(store.save).toHaveBeenCalledTimes(2));
    releaseUpload();
    await retry;
    const [, state] = dispatchHooks.mock.calls[1];
    expect(state).toMatchObject({ cost: { total: 0.02 }, model: 'claude-opus-4-8' });
    await vi.waitFor(() => expect(store.removePartial).toHaveBeenCalledTimes(1));
  });

  // Regression: with the Redis log unreadable the finalize fell back to the
  // partial and recorded the run as 0 steps / $0 instead of unknown.
  it('records unknown usage, not zeros, when the log is unreadable and the partial has no steps', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const traceLog = {
      append: vi.fn(),
      read: vi.fn(async () => {
        throw new Error('Command timed out');
      }),
      remove: vi.fn(async () => undefined),
    };
    const { dispatchHooks, finish, releaseUpload, store } = setup({
      partial: { model: 'claude-opus-4-8', provider: 'claude-code', startedAt: 1 },
      traceLog,
    });

    const done = finish('success');
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());
    releaseUpload();
    await done;

    const [, state] = dispatchHooks.mock.calls[0];
    expect(state).toMatchObject({
      cost: { total: null },
      model: 'claude-opus-4-8',
      stepCount: null,
    });
    expect(state.usage.llm.tokens.total).toBeNull();
    // The partial goes once the snapshot is stored; the unreadable log is the
    // only full copy of the run, so it is kept (it expires by TTL).
    await vi.waitFor(() => expect(store.removePartial).toHaveBeenCalledTimes(1));
    expect(traceLog.remove).not.toHaveBeenCalled();
  });

  it('keeps the run totals on the operation when the upload fails', async () => {
    const { dispatchHooks, finish } = setup({ uploadError: new Error('R2 down') });

    await finish('success');

    const [, state] = dispatchHooks.mock.calls[0];
    expect(state).toMatchObject({ cost: { total: 0.02 }, model: 'claude-opus-4-8' });
    expect(state.usage.llm.tokens.total).toBe(300);
  });

  // Regression: the cleanup was scheduled whatever the upload returned, deleting
  // the partial and the Redis log, the only copies left of a trace R2 refused.
  it('keeps the partial and the log when the snapshot upload failed', async () => {
    const traceLog = {
      append: vi.fn(),
      read: vi.fn(async () => []),
      remove: vi.fn(async () => undefined),
    };
    const { finish, store } = setup({ traceLog, uploadError: new Error('R2 down') });

    await finish('success');
    await flush();
    await flush();

    expect(store.removePartial).not.toHaveBeenCalled();
    expect(traceLog.remove).not.toHaveBeenCalled();
  });

  it('removes the partial after the operation completes when the upload succeeded', async () => {
    const { finish, order, releaseUpload, store } = setup();

    const done = finish('success');
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());
    releaseUpload();
    await done;

    await vi.waitFor(() => expect(store.removePartial).toHaveBeenCalledTimes(1));
    expect(order.indexOf('complete')).toBeLessThan(order.indexOf('partial removed'));
  });

  it('writes the trace on a cancelled finish but keeps its sources for the terminal finish', async () => {
    const { finish, releaseUpload, store } = setup();

    const done = finish('cancelled');
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());
    releaseUpload();
    await done;

    expect(store.removePartial).not.toHaveBeenCalled();
  });

  it('writes the snapshot of a finish another operation superseded, for its own row', async () => {
    const { finish, releaseUpload, store } = setup({
      settle: { activeOperationId: 'op-newer', status: 'conflict' },
    });

    const done = finish('success');
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled());
    releaseUpload();
    await done;

    expect(store.removePartial).toHaveBeenCalledTimes(1);
  });
});
