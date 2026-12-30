// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as MessageModelModule from '@/database/models/message';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import type * as ScheduleModule from '@/server/utils/scheduleAfterResponse';

import { HeterogeneousAgentService } from '..';

const { findMessage, scheduled } = vi.hoisted(() => ({
  findMessage: vi.fn(),
  scheduled: [] as Array<() => unknown>,
}));
vi.mock('@/database/models/message', async (importOriginal) => {
  const mod = await importOriginal<typeof MessageModelModule>();
  return {
    ...mod,
    MessageModel: class extends mod.MessageModel {
      findById = findMessage;
    },
  };
});
vi.mock('@/server/utils/scheduleAfterResponse', async (importOriginal) => ({
  ...(await importOriginal<typeof ScheduleModule>()),
  afterUnscoped: (work: () => unknown) => {
    scheduled.push(work);
  },
}));

const event = (type: AgentStreamEvent['type'], stepIndex: number, data = {}): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex,
  timestamp: 1_700_000_000_000 + stepIndex,
  type,
});

const batch = [
  event('stream_start', 0, { newStep: true }),
  event('stream_chunk', 0, { chunkType: 'text', content: 'a' }),
  event('agent_runtime_end', 1, { reason: 'success' }),
  event('step_complete', 1),
];

const createService = (
  manager: Record<string, unknown>,
  ingest: () => Promise<unknown> = async () => undefined,
) => {
  const persistenceHandler = {
    filterUnpublishedEvents: vi.fn((_operationId: string, events: AgentStreamEvent[]) => events),
    finish: vi.fn(async () => undefined),
    ingest: vi.fn(ingest),
    markEventPublished: vi.fn<(_operationId: string, event: AgentStreamEvent) => void>(),
    publishData: vi.fn((_operationId: string, e: AgentStreamEvent) => ({ ...e.data, wire: true })),
  };
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {} })),
      touchRunning: vi.fn(async () => true),
    } as any,
    persistenceHandler: persistenceHandler as any,
    snapshotStore: null,
    streamEventManager: manager as any,
    topicModel: {
      settleRunningOperation: vi.fn(async () => ({ status: 'settled' })),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });
  const ingestBatch = (events = batch) =>
    service.heteroIngest({ agentType: 'claude-code', events, operationId: 'op-1', topicId: 't-1' });
  return { ingestBatch, persistenceHandler, service };
};

describe('heteroIngest publishing', () => {
  beforeEach(() => {
    scheduled.length = 0;
  });

  it('publishes the batch in one call, in order, and latches events only afterwards', async () => {
    const publishStreamEvents = vi.fn(async () => ['1-0', '1-1', '1-2']);
    const publishStreamEvent = vi.fn();
    const { ingestBatch, persistenceHandler } = createService({
      publishStreamEvent,
      publishStreamEvents,
    });
    const order: string[] = [];
    publishStreamEvents.mockImplementation(async () => {
      order.push('stored');
      return ['1-0', '1-1', '1-2'];
    });
    persistenceHandler.markEventPublished.mockImplementation((_op: string, e: AgentStreamEvent) => {
      order.push(`latched ${e.type}`);
    });

    await ingestBatch();

    // The clean end is never published, so it is latched up front; the rest only
    // after the whole batch was stored.
    expect(order).toEqual([
      'latched agent_runtime_end',
      'stored',
      'latched stream_start',
      'latched stream_chunk',
      'latched step_complete',
    ]);

    expect(publishStreamEvent).not.toHaveBeenCalled();
    // A producer's clean end stays off the stream; the other three go together.
    expect(publishStreamEvents).toHaveBeenCalledWith(
      'op-1',
      [
        { data: { newStep: true, wire: true }, stepIndex: 0, type: 'stream_start' },
        {
          data: { chunkType: 'text', content: 'a', wire: true },
          stepIndex: 0,
          type: 'stream_chunk',
        },
        { data: { wire: true }, stepIndex: 1, type: 'step_complete' },
      ],
      expect.any(Function),
    );
    expect(persistenceHandler.markEventPublished).toHaveBeenCalledTimes(4);
  });

  it('latches nothing when the batch fails, so a retry republishes it whole', async () => {
    const publishStreamEvents = vi.fn(async () => {
      throw new Error('redis down');
    });
    const { ingestBatch, persistenceHandler } = createService({ publishStreamEvents });

    await expect(ingestBatch()).rejects.toThrow('redis down');

    // Only the clean runtime end, which is never published, is latched.
    expect(persistenceHandler.markEventPublished).toHaveBeenCalledTimes(1);
    expect(persistenceHandler.markEventPublished).toHaveBeenCalledWith(
      'op-1',
      expect.objectContaining({ type: 'agent_runtime_end' }),
    );
  });

  it('latches only the events reported stored, so a retry republishes just the rest', async () => {
    const publishStreamEvents = vi.fn(
      async (_op: string, _events: unknown[], onStored?: (index: number) => void) => {
        onStored?.(0);
        onStored?.(2);
        throw new Error('XADD of event 1 failed');
      },
    );
    const { ingestBatch, persistenceHandler } = createService({ publishStreamEvents });

    await expect(ingestBatch()).rejects.toThrow('XADD of event 1 failed');

    const latched = persistenceHandler.markEventPublished.mock.calls.map(([, e]) => e.type);
    expect(latched).toEqual(['agent_runtime_end', 'stream_start', 'step_complete']);
  });

  it('falls back to one event at a time for a manager without a batch path', async () => {
    const publishStreamEvent = vi.fn(async () => 'id');
    const { ingestBatch } = createService({ publishStreamEvent });

    await ingestBatch();

    expect(publishStreamEvent).toHaveBeenCalledTimes(3);
  });
});

describe('heteroIngest gateway push drain', () => {
  // No step begins or calls a tool here, so the drain is the only work a batch can schedule.
  const midStep = batch.slice(1);

  beforeEach(() => {
    scheduled.length = 0;
  });

  // Regression: pushes still in flight when the response went out were lost
  // when the serverless instance froze right after it.
  it('hands the push drain to the host after the ack instead of awaiting it', async () => {
    let finishDrain!: () => void;
    const drainPushes = vi.fn(() => new Promise<void>((resolve) => (finishDrain = resolve)));
    const { ingestBatch } = createService({
      drainPushes,
      publishStreamEvent: vi.fn(async () => 'id'),
    });

    const ack = await ingestBatch(midStep);

    expect(ack.accepted).toBe(true);
    expect(drainPushes).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(1);

    const drain = Promise.resolve(scheduled[0]());
    expect(drainPushes).toHaveBeenCalledWith('op-1');
    finishDrain();
    await drain;
  });

  it('schedules no drain when nothing was published or the manager has none', async () => {
    const withoutDrain = createService({ publishStreamEvent: vi.fn(async () => 'id') });
    await withoutDrain.ingestBatch(midStep);

    const nothingNew = createService({ drainPushes: vi.fn(), publishStreamEvent: vi.fn() });
    nothingNew.persistenceHandler.filterUnpublishedEvents.mockReturnValue([]);
    await nothingNew.ingestBatch(midStep);

    expect(scheduled).toHaveLength(0);
  });
});

describe('heteroIngest resync request', () => {
  it('reports the channels whose splice could not be applied, and only then', async () => {
    const manager = { publishStreamEvent: vi.fn(async () => 'id') };
    const gapped = createService(manager, async () => ({ resyncSnapshots: ['text'] }));
    await expect(gapped.ingestBatch()).resolves.toMatchObject({
      accepted: true,
      resyncSnapshots: ['text'],
    });

    const clean = createService(manager, async () => ({ resyncSnapshots: [] }));
    const ack = await clean.ingestBatch();
    expect(ack).not.toHaveProperty('resyncSnapshots');
    expect(ack.capabilities).toContain('text-splice');
  });
});

describe('heteroFinish without a readable trace', () => {
  // Regression: with no totals (log unreadable, no partial) the operation lost
  // its model and provider and the verify gate, which bails without them, was skipped.
  it('backfills model and provider from the assistant message', async () => {
    findMessage.mockResolvedValue({
      content: 'done',
      model: 'claude-opus-4-8',
      provider: 'claude-code',
    } as any);
    const completeOperation = vi
      .spyOn(CompletionLifecycle.prototype, 'completeOperation')
      .mockResolvedValue(undefined);
    const { service } = createService({ publishStreamEvent: vi.fn(async () => 'id') });

    await service.heteroFinish({
      agentType: 'claude-code',
      assistantMessageId: 'asst-1',
      operationId: 'op-1',
      result: 'success',
      topicId: 't-1',
    });

    expect(completeOperation).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4-8', provider: 'claude-code' }),
      'done',
    );
    completeOperation.mockRestore();
  });
});
