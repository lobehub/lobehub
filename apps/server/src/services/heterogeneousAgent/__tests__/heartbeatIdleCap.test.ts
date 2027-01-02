// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type IStreamEventManager } from '@/server/modules/AgentRuntime/types';
import { redisService } from '@/server/services/redis';

import type { HeterogeneousPersistenceHandler } from '..';
import { HeterogeneousAgentService } from '..';
import { HETERO_HEARTBEAT_MAX_IDLE_MS } from '../runMeterSignal';

const runMeter = vi.hoisted(() => ({
  finishAgentRunMeter: vi.fn(async () => {}),
  signalAgentRunMeter: vi.fn(async () => {}),
}));
vi.mock('@/business/server/agent-run/runMeter', () => runMeter);

const makeEvent = (
  type: AgentStreamEvent['type'],
  stepIndex = 1,
  data: Record<string, unknown> = {},
): AgentStreamEvent => ({
  data,
  operationId: 'op-idle',
  stepIndex,
  timestamp: Date.now(),
  type,
});

const heartbeat = () => makeEvent('step_complete', 1, { phase: 'operation_heartbeat' });

const createService = () => {
  const published: AgentStreamEvent[] = [];
  const streamEventManager = {
    publishStreamEvent: vi.fn(async (_opId: string, event: AgentStreamEvent) => {
      published.push(event);
      return 'evt-1';
    }),
  } as unknown as IStreamEventManager;
  const persistenceHandler = {
    filterUnpublishedEvents: vi.fn((_opId: string, events: AgentStreamEvent[]) => events),
    finish: vi.fn(async () => {}),
    ingest: vi.fn(async () => {}),
    markEventPublished: vi.fn(),
    publishData: vi.fn((_opId: string, event: AgentStreamEvent) => event.data),
  } as unknown as HeterogeneousPersistenceHandler;
  const agentOperationModel = {
    findById: vi.fn(async () => null),
    recordHeteroIngestRejection: vi.fn(async () => true),
    settleRunning: vi.fn(async () => true),
    touchRunning: vi.fn(async () => true),
  };
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    persistenceHandler,
    streamEventManager,
  });
  (service as any).agentOperationModel = agentOperationModel;
  (service as any).traceRecorder = {
    appendBatch: vi.fn(async () => {}),
    finalize: vi.fn(async () => {}),
  };
  return { agentOperationModel, published, service };
};

describe('HeterogeneousAgentService.heteroIngest — server-side heartbeat idle cap', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('drops pure heartbeat batches after 30 minutes without real agent activity', async () => {
    const store = new Map<string, { lastRealEventAt: number; waiting: boolean }>();
    vi.spyOn(redisService.heteroActivity, 'recordActivity').mockImplementation(
      async (opId, entry) => {
        store.set(opId, { lastRealEventAt: entry.at, waiting: entry.waiting });
      },
    );
    vi.spyOn(redisService.heteroActivity, 'get').mockImplementation(
      async (opId) => store.get(opId) ?? null,
    );

    const { agentOperationModel, service } = createService();

    // Real activity starts the idle clock.
    await service.heteroIngest({
      agentType: 'codex',
      events: [makeEvent('stream_start', 1)],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });
    expect(agentOperationModel.touchRunning).toHaveBeenCalledTimes(1);

    // Heartbeat at +29m is still accepted and renews lease + meter.
    vi.advanceTimersByTime(HETERO_HEARTBEAT_MAX_IDLE_MS - 60_000);
    await service.heteroIngest({
      agentType: 'codex',
      events: [heartbeat()],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });
    expect(agentOperationModel.touchRunning).toHaveBeenCalledTimes(2);
    expect(runMeter.signalAgentRunMeter).toHaveBeenCalledTimes(2);

    // Heartbeat at +30m is ignored: lease and meter are NOT renewed, allowing
    // inactivity_watchdog to reap the hung process and cap billed hours.
    vi.advanceTimersByTime(60_000);
    const ignored = await service.heteroIngest({
      agentType: 'codex',
      events: [heartbeat()],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });
    expect(ignored).toEqual({ accepted: true });
    expect(agentOperationModel.touchRunning).toHaveBeenCalledTimes(2);
    expect(runMeter.signalAgentRunMeter).toHaveBeenCalledTimes(2);

    // If real output resumes later, the idle window resets.
    vi.advanceTimersByTime(60_000);
    await service.heteroIngest({
      agentType: 'codex',
      events: [makeEvent('stream_chunk', 2)],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });
    expect(agentOperationModel.touchRunning).toHaveBeenCalledTimes(3);
  });

  it('keeps accepting heartbeats past 30 minutes while waiting on an intervention', async () => {
    const store = new Map<string, { lastRealEventAt: number; waiting: boolean }>();
    vi.spyOn(redisService.heteroActivity, 'recordActivity').mockImplementation(
      async (opId, entry) => {
        store.set(opId, { lastRealEventAt: entry.at, waiting: entry.waiting });
      },
    );
    vi.spyOn(redisService.heteroActivity, 'get').mockImplementation(
      async (opId) => store.get(opId) ?? null,
    );

    const { agentOperationModel, service } = createService();

    await service.heteroIngest({
      agentType: 'claude-code',
      events: [makeEvent('agent_intervention_request', 1)],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });

    vi.advanceTimersByTime(HETERO_HEARTBEAT_MAX_IDLE_MS + 10 * 60_000);
    await service.heteroIngest({
      agentType: 'claude-code',
      events: [heartbeat()],
      operationId: 'op-idle',
      topicId: 'tpc-1',
    });

    expect(agentOperationModel.touchRunning).toHaveBeenCalledTimes(2);
    expect(runMeter.signalAgentRunMeter).toHaveBeenCalledTimes(2);
  });
});
