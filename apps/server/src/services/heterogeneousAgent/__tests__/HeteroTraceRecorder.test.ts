import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type {
  ExecutionSnapshot,
  ISnapshotStore,
  PartialSaveOptions,
  PartialSaveResult,
} from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it } from 'vitest';

import { HeteroTraceRecorder } from '../HeteroTraceRecorder';

/** Minimal in-memory snapshot store for folding assertions. */
class FakeSnapshotStore implements ISnapshotStore {
  partials = new Map<string, Partial<ExecutionSnapshot>>();
  saved = new Map<string, ExecutionSnapshot>();

  async loadPartial(operationId: string) {
    const p = this.partials.get(operationId);
    // return a deep clone so the recorder mutating the loaded object doesn't
    // accidentally short-circuit the persist round-trip we want to exercise.
    return p ? (JSON.parse(JSON.stringify(p)) as Partial<ExecutionSnapshot>) : null;
  }
  async savePartial(
    operationId: string,
    partial: Partial<ExecutionSnapshot>,
    _options?: PartialSaveOptions,
  ): Promise<PartialSaveResult | void> {
    this.partials.set(operationId, partial);
  }
  async removePartial(operationId: string) {
    this.partials.delete(operationId);
  }
  async save(snapshot: ExecutionSnapshot) {
    this.saved.set(snapshot.operationId, snapshot);
  }
  async get() {
    return null;
  }
  async getLatest() {
    return null;
  }
  async list() {
    return [];
  }
  async listPartials() {
    return [...this.partials.keys()];
  }
}

/**
 * Mirrors the S3 store: every write returns a token and a write that names a
 * stale one is refused. Only such a store lets the recorder keep a copy.
 */
class FencingSnapshotStore extends FakeSnapshotStore {
  tokens = new Map<string, string>();
  reads = 0;
  writes = 0;

  async loadPartial(operationId: string) {
    this.reads += 1;
    return super.loadPartial(operationId);
  }

  async savePartial(
    operationId: string,
    partial: Partial<ExecutionSnapshot>,
    options?: PartialSaveOptions,
  ): Promise<PartialSaveResult> {
    this.writes += 1;
    const current = this.tokens.get(operationId);
    if (options?.expected && options.expected !== current) return { conflict: true };

    await super.savePartial(operationId, partial);
    const token = `t${this.writes}`;
    this.tokens.set(operationId, token);
    return { token };
  }

  /** Another instance writing the same partial. */
  writeElsewhere(operationId: string, partial: Partial<ExecutionSnapshot>) {
    this.partials.set(operationId, partial);
    this.tokens.set(operationId, `other-${this.writes}`);
  }
}

const ev = (
  type: AgentStreamEvent['type'],
  stepIndex: number,
  timestamp: number,
  data: Record<string, unknown>,
): AgentStreamEvent => ({ data, operationId: 'op-1', stepIndex, timestamp, type });

describe('HeteroTraceRecorder', () => {
  let store: FakeSnapshotStore;
  let recorder: HeteroTraceRecorder;

  beforeEach(() => {
    store = new FakeSnapshotStore();
    recorder = new HeteroTraceRecorder(store);
  });

  it('is disabled and no-ops when the store is null', async () => {
    const disabled = new HeteroTraceRecorder(null);
    expect(disabled.enabled).toBe(false);
    await disabled.appendBatch('op-1', [
      ev('stream_chunk', 0, 1, { chunkType: 'text', content: 'x' }),
    ]);
    expect(await disabled.finalize('op-1', { completionReason: 'done' })).toBeNull();
  });

  it('does not turn the MCP startup wait into a model step', async () => {
    await recorder.appendBatch('op-1', [
      ev('step_complete', 0, 100, { phase: 'mcp_startup', servers: [], state: 'waiting' }),
      ev('step_complete', 0, 5000, {
        outcome: 'settled',
        phase: 'mcp_startup',
        servers: [],
        state: 'done',
      }),
    ]);

    const totals = await recorder.finalize('op-1', { completionReason: 'error' });
    expect(totals?.stepCount ?? 0).toBe(0);
    expect(store.saved.get('op-1')?.steps ?? []).toHaveLength(0);
  });

  it('folds events into per-stepIndex steps and finalizes an ExecutionSnapshot', async () => {
    // Batch 1: header + step 0 text + a tool call
    await recorder.appendBatch('op-1', [
      ev('stream_start', 0, 100, {
        assistantMessage: { id: 'm' },
        model: 'sonnet',
        provider: 'anthropic',
      }),
      ev('stream_chunk', 0, 110, { chunkType: 'text', content: 'Hello ' }),
      ev('stream_chunk', 0, 120, { chunkType: 'reasoning', reasoning: 'think' }),
      ev('stream_chunk', 0, 130, {
        chunkType: 'tools_calling',
        toolsCalling: [{ apiName: 'Bash', arguments: '{"cmd":"ls"}', identifier: 'claude-code' }],
      }),
    ]);
    // Batch 2: step 0 tool_end + usage, then a pure-text step 1 (accumulates across batches)
    await recorder.appendBatch('op-1', [
      ev('tool_end', 0, 140, {
        isSuccess: true,
        toolCalling: { apiName: 'Bash', identifier: 'claude-code' },
      }),
      ev('step_complete', 0, 150, {
        phase: 'turn_metadata',
        usage: { credits: 0.6, totalInputTokens: 10, totalOutputTokens: 5, totalTokens: 15 },
      }),
      ev('stream_chunk', 1, 200, { chunkType: 'text', content: 'done' }),
      ev('step_complete', 1, 205, {
        phase: 'turn_metadata',
        usage: { credits: 0.4, totalTokens: 8 },
      }),
      // Final result_usage carries the authoritative SESSION total (25) — which
      // is deliberately NOT the sum of the per-turn steps (15 + 8 = 23), proving
      // finalize prefers it and does not double-count.
      ev('step_complete', 1, 210, {
        costUsd: 0.002,
        phase: 'result_usage',
        usage: { credits: 1, totalInputTokens: 12, totalOutputTokens: 13, totalTokens: 25 },
      }),
    ]);

    const totals = await recorder.finalize('op-1', {
      agentId: 'agent-1',
      completionReason: 'done',
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(totals).toMatchObject({
      // both steps are model turns; step 0 just went on to call a tool
      llmCalls: 2,
      // resolved from stream_start, so heteroFinish can backfill the op row
      model: 'sonnet',
      provider: 'anthropic',
      stepCount: 2,
      toolCalls: 1,
      totalInputTokens: 12,
      totalOutputTokens: 13,
      totalTokens: 25, // session total, not the 23 step sum
    });
    expect(totals!.totalCost).toBeCloseTo(0.002);
    expect(totals!.traceS3Key).toBe('agent-traces/agent-1/topic-1/op-1.json.zst');

    const snap = store.saved.get('op-1')!;
    expect(snap).toBeDefined();
    expect(snap).toMatchObject({
      agentId: 'agent-1',
      completionReason: 'done',
      model: 'sonnet',
      operationId: 'op-1',
      provider: 'anthropic',
      topicId: 'topic-1',
      totalSteps: 2,
      totalTokens: 25, // session total
      traceId: 'op-1',
      userId: 'user-1',
    });
    expect(snap.totalCost).toBeCloseTo(0.002);
    // credits fold like tokens: session total wins over the per-step sum (1.0)
    expect(snap.totalCredits).toBeCloseTo(1);

    const [step0, step1] = snap.steps;
    expect(step0.stepIndex).toBe(0);
    expect(step0.stepType).toBe('call_tool'); // had a tool call
    expect(step0.content).toBe('Hello ');
    expect(step0.reasoning).toBe('think');
    expect(step0.toolsCalling).toEqual([
      { apiName: 'Bash', arguments: '{"cmd":"ls"}', identifier: 'claude-code' },
    ]);
    expect(step0.toolsResult?.[0]).toMatchObject({ apiName: 'Bash', isSuccess: true });
    expect(step0.inputTokens).toBe(10);
    expect(step0.outputTokens).toBe(5);
    expect(step0.totalTokens).toBe(15);
    expect(step0.executionTimeMs).toBe(50); // 150 - 100

    expect(step1.stepIndex).toBe(1);
    expect(step1.stepType).toBe('call_llm'); // pure text
    expect(step1.content).toBe('done');
    expect(step1.totalTokens).toBe(8); // its own turn_metadata, NOT the session total
    expect(step1.totalCost).toBe(0); // result_usage cost is a session total, not folded per-step
    expect(step1.credits).toBeCloseTo(0.4); // per-turn credits, NOT the session total

    // context-engine is never populated for hetero steps
    expect(step0.contextEngine).toBeUndefined();
    expect(step1.contextEngine).toBeUndefined();

    // partial cleaned up after finalize
    expect(store.partials.has('op-1')).toBe(false);
  });

  describe('cross-request partial reuse', () => {
    const chunk = (op: string, step: number, ts: number, text: string): AgentStreamEvent => ({
      data: { chunkType: 'text', content: text },
      operationId: op,
      stepIndex: step,
      timestamp: ts,
      type: 'stream_chunk',
    });

    it('reads the partial once and appends later batches from the copy it kept', async () => {
      const fencing = new FencingSnapshotStore();
      const rec = new HeteroTraceRecorder(fencing);

      await rec.appendBatch('op-reuse', [chunk('op-reuse', 0, 100, 'a')]);
      await rec.appendBatch('op-reuse', [chunk('op-reuse', 0, 110, 'b')]);
      await rec.appendBatch('op-reuse', [chunk('op-reuse', 0, 120, 'c')]);

      // One read for the first batch; the rest append to the copy in memory.
      expect(fencing.reads).toBe(1);
      expect(fencing.writes).toBe(3);
      expect(fencing.partials.get('op-reuse')?.steps?.[0].content).toBe('abc');
    });

    it('re-reads and folds into the newer copy when another instance wrote meanwhile', async () => {
      const fencing = new FencingSnapshotStore();
      const rec = new HeteroTraceRecorder(fencing);

      await rec.appendBatch('op-conflict', [chunk('op-conflict', 0, 100, 'a')]);

      // A batch of the same run handled elsewhere lands first.
      fencing.writeElsewhere('op-conflict', {
        startedAt: 100,
        steps: [{ content: 'aZ', startedAt: 100, stepIndex: 0 } as never],
      });

      await rec.appendBatch('op-conflict', [chunk('op-conflict', 0, 120, 'c')]);

      // Our stale copy was refused, so the other instance's 'Z' survives.
      expect(fencing.partials.get('op-conflict')?.steps?.[0].content).toBe('aZc');
    });

    it('finalizes from the stored partial, not from the copy it happens to hold', async () => {
      const fencing = new FencingSnapshotStore();
      const rec = new HeteroTraceRecorder(fencing);

      await rec.appendBatch('op-final', [chunk('op-final', 0, 100, 'a')]);

      // `heteroFinish` can land here while later batches were recorded
      // elsewhere. Finalizing from the copy would drop them and then delete the
      // partial that had them.
      fencing.writeElsewhere('op-final', {
        startedAt: 100,
        steps: [{ content: 'a-then-elsewhere', startedAt: 100, stepIndex: 0 } as never],
      });

      await rec.finalize('op-final', { completionReason: 'done' });

      expect(fencing.saved.get('op-final')?.steps[0].content).toBe('a-then-elsewhere');
    });

    it('keeps re-reading for a store that cannot fence a write', async () => {
      await recorder.appendBatch('op-plain', [
        ev('stream_chunk', 0, 100, { chunkType: 'text', content: 'a' }),
      ]);
      await recorder.appendBatch('op-plain', [
        ev('stream_chunk', 0, 110, { chunkType: 'text', content: 'b' }),
      ]);

      expect(store.partials.get('op-plain')?.steps?.[0].content).toBe('ab');
    });
  });

  it('keeps an answer streamed as growing snapshots once', async () => {
    // Regression: each request carries the message's whole text so far, and
    // the trace appended every one of them ("HelHello worHello world").
    const snapshot = (step: number, ts: number, content: string, extra = {}) =>
      ev('stream_chunk', step, ts, {
        chunkType: 'text',
        content,
        snapshotMode: 'replace',
        ...extra,
      });

    await recorder.appendBatch('op-1', [ev('stream_start', 0, 100, {}), snapshot(0, 110, 'Hel')]);
    await recorder.appendBatch('op-1', [
      snapshot(0, 120, 'Hello wor'),
      ev('stream_chunk', 0, 125, { chunkType: 'text', content: ' [sub]', subagent: {} }),
    ]);
    await recorder.appendBatch('op-1', [
      snapshot(0, 130, 'Hello world'),
      ev('stream_end', 0, 140, {}),
      ev('stream_start', 1, 150, {}),
      snapshot(1, 160, 'Next'),
    ]);

    expect(store.partials.get('op-1')?.steps?.map((step) => step.content)).toEqual([
      'Hello wor [sub]ld',
      'Next',
    ]);
  });

  it('folds a batch delivered twice only once', async () => {
    // `heteroIngest` records a batch before it knows whether persisting it
    // succeeds, so the CLI's redelivery after a failure reaches the recorder.
    const batch = [
      ev('stream_chunk', 0, 100, { chunkType: 'text', content: 'a' }),
      ev('tool_end', 0, 110, { isSuccess: true, toolCallId: 'tc-1' }),
    ];

    await recorder.appendBatch('op-1', batch);
    await recorder.appendBatch('op-1', batch);
    await recorder.appendBatch('op-1', [
      ev('stream_chunk', 1, 120, { chunkType: 'text', content: 'b' }),
    ]);

    const steps = store.partials.get('op-1')?.steps;
    expect(steps?.map((step) => step.content)).toEqual(['a', 'b']);
    expect(steps?.[0].toolsResult).toHaveLength(1);
  });

  it('folds a redelivered batch only once when it comes back with newer events', async () => {
    // Regression: a batch whose retries ran out stays at the head of the CLI's
    // queue, and its next attempt cuts it together with the events queued
    // behind it, so the redelivery is not the same slice.
    const failed = [
      ev('stream_chunk', 0, 100, { chunkType: 'text', content: 'a' }),
      ev('tool_end', 0, 110, { isSuccess: true, toolCallId: 'tc-1' }),
    ];

    await recorder.appendBatch('op-1', failed);
    await recorder.appendBatch('op-1', [
      ...failed,
      ev('stream_chunk', 0, 120, { chunkType: 'text', content: 'b' }),
    ]);

    const steps = store.partials.get('op-1')?.steps;
    expect(steps?.map((step) => step.content)).toEqual(['ab']);
    expect(steps?.[0].toolsResult).toHaveLength(1);
  });

  it('returns null from finalize when no partial was accumulated', async () => {
    expect(await recorder.finalize('never-seen', { completionReason: 'done' })).toBeNull();
  });
});
