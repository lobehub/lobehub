import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ExecutionSnapshot, ISnapshotStore } from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type HeteroTraceLog, HeteroTraceRecorder } from '../HeteroTraceRecorder';

/** In-memory snapshot store that counts the partial round trips. */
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
    read: vi.fn(async (operationId: string) => structuredClone(entries.get(operationId) ?? [])),
    remove: vi.fn(async (operationId: string) => {
      entries.delete(operationId);
    }),
  } satisfies HeteroTraceLog;
  return { entries, traceLog };
};

const text = (stepIndex: number, timestamp: number, content: string): AgentStreamEvent => ({
  data: { chunkType: 'text', content },
  operationId: 'op-1',
  stepIndex,
  timestamp,
  type: 'stream_chunk',
});

const sessionUsage = (timestamp: number): AgentStreamEvent => ({
  data: { costUsd: 0.01, phase: 'result_usage', usage: { totalTokens: 42 } },
  operationId: 'op-1',
  stepIndex: 1,
  timestamp,
  type: 'step_complete',
});

describe('HeteroTraceRecorder with a trace log', () => {
  let storage: ReturnType<typeof createStore>;
  let traceLog: ReturnType<typeof createLog>;
  let recorder: HeteroTraceRecorder;

  beforeEach(() => {
    storage = createStore();
    traceLog = createLog();
    recorder = new HeteroTraceRecorder(storage.store, traceLog.traceLog);
  });

  it('appends each batch to the log without touching the partial', async () => {
    // Regression: every batch read and rewrote the run's partial in object
    // storage before its ack, ~1 s per batch on R2.
    await recorder.appendBatch('op-1', [text(0, 100, 'a')]);
    await recorder.appendBatch('op-1', [text(0, 110, 'b')]);

    expect(traceLog.traceLog.append).toHaveBeenCalledTimes(2);
    expect(storage.store.loadPartial).not.toHaveBeenCalled();
    expect(storage.store.savePartial).not.toHaveBeenCalled();
  });

  it('finalizes from the log, drops redelivered events, and deletes the log', async () => {
    const first = [text(0, 100, 'Hello '), text(0, 105, 'there')];
    await recorder.appendBatch('op-1', first);
    // The CLI redelivers a batch whose ack it lost, together with newer events.
    await recorder.appendBatch('op-1', [...first, text(1, 200, 'done'), sessionUsage(210)]);

    const totals = await recorder.finalize('op-1', { completionReason: 'done' });

    expect(totals).toMatchObject({ stepCount: 2, totalTokens: 42 });
    expect(storage.saved.get('op-1')?.steps.map((step) => step.content)).toEqual([
      'Hello there',
      'done',
    ]);
    expect(traceLog.entries.has('op-1')).toBe(false);
    // No partial was ever written, so there is none to delete.
    expect(storage.store.removePartial).not.toHaveBeenCalled();
  });

  it('folds a partial left from before the log ahead of the logged batches', async () => {
    // A run that was live across the deployment recorded its first batches
    // in the partial.
    const before = new HeteroTraceRecorder(storage.store);
    await before.appendBatch('op-1', [text(0, 100, 'a')]);
    await recorder.appendBatch('op-1', [text(0, 110, 'b'), sessionUsage(120)]);

    const totals = await recorder.finalize('op-1', { completionReason: 'done' });

    expect(totals?.totalTokens).toBe(42);
    expect(storage.saved.get('op-1')?.steps[0].content).toBe('ab');
    expect(storage.partials.has('op-1')).toBe(false);
    expect(traceLog.entries.has('op-1')).toBe(false);
  });

  it('keeps a batch the log refused in the partial and still finalizes all of it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await recorder.appendBatch('op-1', [text(0, 100, 'a')]);
    traceLog.traceLog.append.mockRejectedValueOnce(new Error('Redis is unavailable'));
    await recorder.appendBatch('op-1', [text(1, 200, 'b')]);

    // Kept raw, not folded: its place in the run is only known against the log.
    expect(
      (storage.partials.get('op-1') as { heteroFallbackEvents?: AgentStreamEvent[] })
        .heteroFallbackEvents,
    ).toHaveLength(1);
    expect(storage.partials.get('op-1')?.steps).toBeUndefined();

    await recorder.finalize('op-1', { completionReason: 'done' });
    const snapshot = storage.saved.get('op-1');
    expect(snapshot?.steps.map((step) => step.content)).toEqual(['a', 'b']);
    // The run started with the logged batch.
    expect(snapshot?.startedAt).toBe(100);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('log append failed'),
      'op-1',
      'Redis is unavailable',
    );
    warn.mockRestore();
  });

  describe('answers streamed as snapshots', () => {
    const snapshot = (
      timestamp: number,
      content: string,
      extra: Record<string, unknown> = { snapshotMode: 'replace' },
    ): AgentStreamEvent => ({
      data: { chunkType: 'text', content, ...extra },
      operationId: 'op-1',
      stepIndex: 0,
      timestamp,
      type: 'stream_chunk',
    });
    const start = (timestamp: number): AgentStreamEvent => ({
      data: {},
      operationId: 'op-1',
      stepIndex: 0,
      timestamp,
      type: 'stream_start',
    });
    const splice = (timestamp: number, content: string, snapshotOffset: number) =>
      snapshot(timestamp, content, { snapshotMode: 'splice', snapshotOffset, snapshotSeq: 9 });
    const finalText = async () => {
      await recorder.finalize('op-1', { completionReason: 'done' });
      return storage.saved.get('op-1')?.steps.map((step) => step.content);
    };

    it('folds splice snapshots once, including a redelivered one', async () => {
      const second = splice(120, 'world', 6);
      await recorder.appendBatch('op-1', [start(100), snapshot(110, 'Hello ')]);
      await recorder.appendBatch('op-1', [second]);
      // A retry after a lost ack, with a different timestamp so the key dedupe
      // does not hide it: the offset alone must make it a no-op.
      await recorder.appendBatch('op-1', [{ ...second, timestamp: 121 }, splice(130, 'world!', 6)]);

      expect(await finalText()).toEqual(['Hello world!']);
    });

    it('treats a splice beyond the folded text as a gap: not appended, length unchanged', async () => {
      await recorder.appendBatch('op-1', [start(100), snapshot(110, 'ab')]);
      // Offset 5 > length 2: the same rule as the reducer's `spliceHasGap`.
      await recorder.appendBatch('op-1', [splice(120, 'XYZ', 5)]);
      await recorder.appendBatch('op-1', [splice(130, 'c', 2)]);

      expect(await finalText()).toEqual(['abc']);
    });

    it('does not repeat text when a batch the log refused sits inside a message', async () => {
      // Regression: the partial was folded before the log, and the log's
      // stream_start restarted the snapshot length the partial had built up,
      // so the message's earlier snapshots were appended a second time.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await recorder.appendBatch('op-1', [start(100), snapshot(110, 'ab')]);
      traceLog.traceLog.append.mockRejectedValueOnce(new Error('Redis is unavailable'));
      await recorder.appendBatch('op-1', [splice(120, 'c', 2)]);
      await recorder.appendBatch('op-1', [splice(130, 'd', 3)]);

      expect(await finalText()).toEqual(['abcd']);
      warn.mockRestore();
    });

    it('keeps the whole-snapshot case right when the log refuses a batch mid-message', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await recorder.appendBatch('op-1', [start(100), snapshot(110, 'ab')]);
      traceLog.traceLog.append.mockRejectedValueOnce(new Error('Redis is unavailable'));
      await recorder.appendBatch('op-1', [snapshot(120, 'abc')]);
      await recorder.appendBatch('op-1', [snapshot(130, 'abcd')]);

      expect(await finalText()).toEqual(['abcd']);
      warn.mockRestore();
    });
  });

  it('publishes nothing when the log cannot be read', async () => {
    // Finalizing from the partial alone would publish a truncated trace and
    // bill the run from it.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await recorder.appendBatch('op-1', [text(0, 100, 'a'), sessionUsage(110)]);
    // Both attempts fail, and there is no partial to fall back on.
    traceLog.traceLog.read.mockRejectedValue(new Error('Redis is unavailable'));

    expect(await recorder.finalize('op-1', { completionReason: 'done' })).toBeNull();
    expect(storage.store.save).not.toHaveBeenCalled();
    expect(traceLog.entries.has('op-1')).toBe(true);
    warn.mockRestore();
  });

  it('reports a written snapshot as committed even when deleting the log fails', async () => {
    await recorder.appendBatch('op-1', [text(0, 100, 'a')]);
    traceLog.traceLog.remove.mockRejectedValueOnce(new Error('Redis is unavailable'));

    const prepared = await recorder.prepareFinalize('op-1', { completionReason: 'done' });

    expect(await prepared?.commit()).toBe(true);
    expect(storage.saved.has('op-1')).toBe(true);
  });

  it('returns null from finalize when nothing was recorded', async () => {
    expect(await recorder.finalize('never-seen', { completionReason: 'done' })).toBeNull();
  });
});
