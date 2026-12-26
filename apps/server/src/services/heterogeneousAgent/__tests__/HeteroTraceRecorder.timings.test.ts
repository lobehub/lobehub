import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ExecutionSnapshot, ISnapshotStore } from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type HeteroTraceLog, HeteroTraceRecorder } from '../HeteroTraceRecorder';

const createRecorder = () => {
  const saved = new Map<string, ExecutionSnapshot>();
  const store = {
    get: async () => null,
    getLatest: async () => null,
    list: async () => [],
    listPartials: async () => [],
    loadPartial: vi.fn(async () => null),
    removePartial: vi.fn(async () => undefined),
    save: vi.fn(async (snapshot: ExecutionSnapshot) => {
      saved.set(snapshot.operationId, snapshot);
    }),
    savePartial: vi.fn(async () => undefined),
  } satisfies ISnapshotStore;
  const entries: AgentStreamEvent[] = [];
  const traceLog = {
    append: vi.fn(async (_operationId: string, events: readonly AgentStreamEvent[]) => {
      entries.push(...structuredClone(events));
    }),
    read: vi.fn(async () => structuredClone(entries)),
    remove: vi.fn(async () => undefined),
  } satisfies HeteroTraceLog;
  return { recorder: new HeteroTraceRecorder(store, traceLog), saved };
};

const event = (
  stepIndex: number,
  timestamp: number,
  type: AgentStreamEvent['type'],
  data: Record<string, unknown> = {},
): AgentStreamEvent => ({ data, operationId: 'op-1', stepIndex, timestamp, type });

const firstTurn = [
  event(0, 1000, 'stream_start', { model: 'claude-opus-4-8', provider: 'claude-code' }),
  event(0, 1500, 'stream_chunk', {
    chunkType: 'tools_calling',
    toolsCalling: [{ apiName: 'build_part', id: 'toolu_01', identifier: 'caller' }],
  }),
  event(0, 19_000, 'tool_end', { isSuccess: true, result: 'ok', toolCallId: 'toolu_01' }),
];
const secondTurn = [event(1, 20_000, 'stream_start'), event(1, 23_000, 'stream_end')];

describe('HeteroTraceRecorder — turn timings', () => {
  let setup: ReturnType<typeof createRecorder>;

  beforeEach(() => {
    setup = createRecorder();
  });

  it('reports how long the first model turn and its tools took', async () => {
    await setup.recorder.appendBatch('op-1', [...firstTurn, ...secondTurn]);

    const totals = await setup.recorder.finalize('op-1', { completionReason: 'done' });

    expect(totals?.firstTurnMs).toBe(18_000);
  });

  it('leaves the end of the run out of the first turn', async () => {
    await setup.recorder.appendBatch('op-1', [
      ...firstTurn,
      ...secondTurn,
      event(0, 120_000, 'agent_runtime_end', { reason: 'success' }),
    ]);

    const totals = await setup.recorder.finalize('op-1', { completionReason: 'done' });

    expect(totals?.firstTurnMs).toBe(18_000);
    expect(setup.saved.get('op-1')?.steps[0].completedAt).toBe(19_000);
  });

  it('keeps the id of every tool call in the snapshot', async () => {
    await setup.recorder.appendBatch('op-1', firstTurn);

    await setup.recorder.finalize('op-1', { completionReason: 'done' });

    expect(setup.saved.get('op-1')?.steps[0].toolsCalling?.[0]).toMatchObject({
      apiName: 'build_part',
      id: 'toolu_01',
    });
  });

  it('adds the times a caller reported for its tool results to the snapshot, outside any step', async () => {
    await setup.recorder.appendBatch('op-1', firstTurn);
    await setup.recorder.recordCallerToolTimings('op-1', [
      {
        callId: 'toolu_01',
        clientReceivedAt: '2026-12-17T00:00:02.000Z',
        computeFinishedAt: '2026-12-17T00:00:17.000Z',
        computeStartedAt: '2026-12-17T00:00:03.000Z',
        submittedAt: '2026-12-17T00:00:18.000Z',
      },
    ]);
    await setup.recorder.appendBatch('op-1', secondTurn);

    const totals = await setup.recorder.finalize('op-1', { completionReason: 'done' });

    const snapshot = setup.saved.get('op-1')!;
    expect(snapshot.clientToolTimings).toEqual([
      {
        callId: 'toolu_01',
        clientReceivedAt: '2026-12-17T00:00:02.000Z',
        computeFinishedAt: '2026-12-17T00:00:17.000Z',
        computeStartedAt: '2026-12-17T00:00:03.000Z',
        submittedAt: '2026-12-17T00:00:18.000Z',
      },
    ]);
    expect(snapshot.steps.map((step) => step.stepIndex)).toEqual([0, 1]);
    expect(snapshot.startedAt).toBe(1000);
    expect(totals?.stepCount).toBe(2);
  });
});
