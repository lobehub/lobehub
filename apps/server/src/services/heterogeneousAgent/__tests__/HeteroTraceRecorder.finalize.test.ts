import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ExecutionSnapshot, ISnapshotStore } from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type HeteroTraceLog, HeteroTraceRecorder } from '../HeteroTraceRecorder';

const createStore = () => {
  const partials = new Map<string, Partial<ExecutionSnapshot>>();
  const saved = new Map<string, ExecutionSnapshot>();
  const store = {
    get: async () => null,
    getLatest: async () => null,
    list: async () => [],
    listPartials: async () => [...partials.keys()],
    loadPartial: vi.fn(
      async (operationId: string) => structuredClone(partials.get(operationId)) ?? null,
    ),
    removePartial: vi.fn(async (operationId: string) => {
      partials.delete(operationId);
    }),
    save: vi.fn(async (snapshot: ExecutionSnapshot) => {
      saved.set(snapshot.operationId, snapshot);
    }),
    savePartial: vi.fn(async (operationId: string, partial: Partial<ExecutionSnapshot>) => {
      partials.set(operationId, structuredClone(partial));
    }),
  } satisfies ISnapshotStore;
  return { partials, saved, store };
};

const createLog = () => {
  const entries = new Map<string, AgentStreamEvent[]>();
  const traceLog = {
    append: vi.fn(async (operationId: string, events: readonly AgentStreamEvent[]) => {
      entries.set(operationId, [...(entries.get(operationId) ?? []), ...structuredClone(events)]);
    }),
    read: vi.fn(async (operationId: string, _options?: { patient?: boolean }) =>
      structuredClone(entries.get(operationId) ?? []),
    ),
    remove: vi.fn(async (operationId: string) => {
      entries.delete(operationId);
    }),
  } satisfies HeteroTraceLog;
  return { entries, traceLog };
};

const start = (timestamp: number): AgentStreamEvent => ({
  data: { model: 'claude-opus-4-8', provider: 'claude-code' },
  operationId: 'op-1',
  stepIndex: 0,
  timestamp,
  type: 'stream_start',
});

const text = (timestamp: number, content: string): AgentStreamEvent => ({
  data: { chunkType: 'text', content },
  operationId: 'op-1',
  stepIndex: 0,
  timestamp,
  type: 'stream_chunk',
});

const usage = (timestamp: number): AgentStreamEvent => ({
  data: { costUsd: 0.5, phase: 'result_usage', usage: { totalTokens: 42 } },
  operationId: 'op-1',
  stepIndex: 1,
  timestamp,
  type: 'step_complete',
});

const refuseLog = (traceLog: ReturnType<typeof createLog>) =>
  traceLog.traceLog.append.mockRejectedValue(new Error('Redis is unavailable'));

describe('HeteroTraceRecorder finalize', () => {
  let storage: ReturnType<typeof createStore>;
  let traceLog: ReturnType<typeof createLog>;
  let recorder: HeteroTraceRecorder;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    storage = createStore();
    traceLog = createLog();
    recorder = new HeteroTraceRecorder(storage.store, traceLog.traceLog);
  });

  describe('reading the log', () => {
    it('uses the patient read and retries once, so one slow read does not lose the totals', async () => {
      await recorder.appendBatch('op-1', [start(100), text(110, 'a'), usage(120)]);
      traceLog.traceLog.read.mockRejectedValueOnce(new Error('Command timed out'));

      const totals = await recorder.finalize('op-1', { completionReason: 'done' });

      expect(totals).toMatchObject({ model: 'claude-opus-4-8', totalCost: 0.5, totalTokens: 42 });
      expect(totals?.truncated).toBeUndefined();
      expect(traceLog.traceLog.read).toHaveBeenCalledTimes(2);
      expect(traceLog.traceLog.read).toHaveBeenCalledWith('op-1', { patient: true });
    });

    it('publishes what the partial holds, marked truncated, when the log stays unreadable', async () => {
      // Redis was down for the batches that carried the model and the usage, so
      // they sit raw in the partial; the earlier ones are in the log we cannot read.
      await recorder.appendBatch('op-1', [text(100, 'a')]);
      refuseLog(traceLog);
      await recorder.appendBatch('op-1', [start(90), usage(120)]);
      traceLog.traceLog.read.mockRejectedValue(new Error('Command timed out'));

      const prepared = await recorder.prepareFinalize('op-1', { completionReason: 'done' });

      // Usage is unknown, not zero: model and provider stay, the roll-up is null.
      expect(prepared?.totals).toMatchObject({
        llmCalls: null,
        model: 'claude-opus-4-8',
        provider: 'claude-code',
        stepCount: null,
        toolCalls: null,
        totalCost: null,
        totalInputTokens: null,
        totalOutputTokens: null,
        totalTokens: null,
        truncated: true,
      });
      expect(await prepared?.upload()).toBe(true);
      expect(storage.saved.get('op-1')).toMatchObject({ heteroTruncated: true });
      expect(traceLog.traceLog.read).toHaveBeenCalledTimes(2);

      // Regression: the unreadable log is the only full copy of the run, so
      // cleanup must leave it to its TTL instead of deleting it.
      await prepared?.cleanup();
      expect(storage.store.removePartial).toHaveBeenCalledWith('op-1');
      expect(traceLog.traceLog.remove).not.toHaveBeenCalled();
      expect(traceLog.entries.has('op-1')).toBe(true);
    });

    it('reports a null roll-up, not zeros, for an unreadable log and a partial without steps', async () => {
      await recorder.appendBatch('op-1', [start(100), text(110, 'a')]);
      traceLog.traceLog.read.mockRejectedValue(new Error('Command timed out'));
      // Nothing of the run is in the partial: it only exists for the lookup.
      storage.partials.set('op-1', {});

      const totals = await recorder.finalize('op-1', { completionReason: 'done' });

      expect(totals).toMatchObject({
        llmCalls: null,
        stepCount: null,
        toolCalls: null,
        totalCost: null,
        totalTokens: null,
        truncated: true,
      });
    });
  });

  describe('an unreadable partial', () => {
    /** A store that, like S3, tells a failed read (rejects) from a missing partial (null). */
    const strict = () => {
      const loadPartialStrict = vi.fn(async (operationId: string) =>
        structuredClone(storage.partials.get(operationId) ?? null),
      );
      return Object.assign(storage.store, { loadPartialStrict });
    };

    it('publishes the log as truncated and keeps the log for recovery', async () => {
      // Regression: a transient read error was an empty partial, so the events
      // the log refused were silently missing from a snapshot not flagged truncated.
      const store = strict();
      recorder = new HeteroTraceRecorder(store, traceLog.traceLog);
      await recorder.appendBatch('op-1', [start(100), text(110, 'a'), usage(120)]);
      store.loadPartialStrict.mockRejectedValue(new Error('R2 read timed out'));

      const prepared = await recorder.prepareFinalize('op-1', { completionReason: 'done' });

      expect(prepared?.totals).toMatchObject({ totalTokens: null, truncated: true });
      expect(await prepared?.commit()).toBe(true);
      expect(storage.saved.get('op-1')).toMatchObject({ heteroTruncated: true });
      expect(traceLog.traceLog.remove).not.toHaveBeenCalled();
    });

    it('does not overwrite the partial when appending after a failed read', async () => {
      const store = strict();
      recorder = new HeteroTraceRecorder(store, traceLog.traceLog);
      traceLog.traceLog.append.mockRejectedValue(new Error('Redis is unavailable'));
      await recorder.appendBatch('op-1', [text(100, 'a')]);
      const held = structuredClone(storage.partials.get('op-1'));
      expect(held).toBeDefined();
      store.savePartial.mockClear();

      // Another instance appends; its cache is cold and the read fails.
      const other = new HeteroTraceRecorder(store, traceLog.traceLog);
      store.loadPartialStrict.mockRejectedValue(new Error('R2 read timed out'));
      await other.appendBatch('op-1', [text(110, 'b')]);

      expect(store.savePartial).not.toHaveBeenCalled();
      expect(storage.partials.get('op-1')).toEqual(held);
    });
  });

  describe('upload and cleanup', () => {
    it('keeps the log and partial until cleanup runs, so a finish retry still has totals', async () => {
      await recorder.appendBatch('op-1', [start(100), text(110, 'a'), usage(120)]);

      const first = await recorder.prepareFinalize('op-1', { completionReason: 'done' });
      expect(await first?.upload()).toBe(true);
      // completeOperation failed here: no cleanup. The retry rebuilds the roll-up.
      const retry = await recorder.prepareFinalize('op-1', { completionReason: 'done' });
      expect(retry?.totals).toMatchObject({ model: 'claude-opus-4-8', totalTokens: 42 });

      expect(traceLog.traceLog.remove).not.toHaveBeenCalled();
      await retry?.upload();
      await retry?.cleanup();
      expect(traceLog.traceLog.remove).toHaveBeenCalledWith('op-1');
    });

    it('commit is upload then cleanup, and skips cleanup when the upload fails', async () => {
      await recorder.appendBatch('op-1', [text(100, 'a')]);
      storage.store.save.mockRejectedValueOnce(new Error('R2 down'));

      const prepared = await recorder.prepareFinalize('op-1', { completionReason: 'done' });

      expect(await prepared?.commit()).toBe(false);
      expect(traceLog.traceLog.remove).not.toHaveBeenCalled();
    });
  });

  describe('the raw fallback list while Redis keeps failing', () => {
    const chunk = (i: number, size = 1000): AgentStreamEvent =>
      text(1000 + i, `${i}:`.padEnd(size, 'x'));
    const fallbackOf = (partial?: Partial<ExecutionSnapshot>) =>
      (partial as { heteroFallbackEvents?: AgentStreamEvent[] } | undefined)?.heteroFallbackEvents;

    it('stops growing past its cap, keeps the small boundary events, and flags the trace', async () => {
      refuseLog(traceLog);
      const warn = vi.spyOn(console, 'warn');
      await recorder.appendBatch('op-1', [start(900)]);
      // ~3 MB of text in 100 KB batches.
      for (let batch = 0; batch < 30; batch += 1) {
        await recorder.appendBatch(
          'op-1',
          Array.from({ length: 100 }, (_, i) => chunk(batch * 100 + i)),
        );
      }
      await recorder.appendBatch('op-1', [usage(9000)]);

      const held = fallbackOf(storage.partials.get('op-1'))!;
      expect(JSON.stringify(held).length).toBeLessThan(2.2 * 1024 * 1024);
      expect(held.some((e) => e.type === 'stream_start')).toBe(true);
      expect(held.at(-1)?.type).toBe('step_complete');
      expect((storage.partials.get('op-1') as { heteroTruncated?: boolean }).heteroTruncated).toBe(
        true,
      );
      // Warned once, not once per dropped batch.
      expect(
        warn.mock.calls.filter(([message]) => String(message).includes('hit its cap')),
      ).toHaveLength(1);

      traceLog.traceLog.read.mockResolvedValue([]);
      const totals = await recorder.finalize('op-1', { completionReason: 'done' });
      expect(totals).toMatchObject({ model: 'claude-opus-4-8', totalTokens: 42, truncated: true });
    });

    it('does not truncate a list under the cap', async () => {
      refuseLog(traceLog);
      await recorder.appendBatch('op-1', [start(900), chunk(1), usage(1200)]);

      expect(fallbackOf(storage.partials.get('op-1'))).toHaveLength(3);
      expect(
        (storage.partials.get('op-1') as { heteroTruncated?: boolean }).heteroTruncated,
      ).toBeUndefined();
    });
  });
});
