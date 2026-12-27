// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import { redisService } from '@/server/services/redis';

import { HeterogeneousAgentService } from '..';
import { HeteroTraceRecorder } from '../HeteroTraceRecorder';

const event = (
  type: AgentStreamEvent['type'],
  data: Record<string, unknown>,
): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: 1_700_000_000_000,
  type,
});

const createService = () =>
  new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {} })),
      touchRunning: vi.fn(async () => true),
    } as any,
    persistenceHandler: {
      filterUnpublishedEvents: vi.fn((_op: string, events: AgentStreamEvent[]) => events),
      finish: vi.fn(async () => undefined),
      ingest: vi.fn(async () => undefined),
      markEventPublished: vi.fn(),
      publishData: vi.fn((_op: string, e: AgentStreamEvent) => e.data),
    } as any,
    snapshotStore: null,
    streamEventManager: {
      publishStreamEvent: vi.fn(async () => 'ok'),
      publishStreamEvents: vi.fn(async (_op: string, events: unknown[]) => events.map(() => '1-0')),
    } as any,
    topicModel: {
      settleRunningOperation: vi.fn(async () => ({ status: 'settled' })),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('HeterogeneousAgentService caller tools', () => {
  it('records a caller tool request as pending for GET /runs', async () => {
    const add = vi.spyOn(redisService.heteroCallerTools, 'add').mockResolvedValue(undefined);
    vi.spyOn(HeteroTraceRecorder.prototype, 'appendBatch').mockResolvedValue(undefined);

    await createService().heteroIngest({
      agentType: 'claude-code',
      events: [
        event('caller_tool_request', {
          arguments: '{"op":"extrude"}',
          name: 'cad_step',
          toolCallId: 'call-1',
        }),
      ],
      operationId: 'op-1',
      topicId: 't-1',
    });

    expect(add).toHaveBeenCalledWith('op-1', {
      arguments: '{"op":"extrude"}',
      createdAt: 1_700_000_000_000,
      id: 'call-1',
      name: 'cad_step',
    });
  });

  it('fails the batch when the request cannot be recorded, so the device sends it again', async () => {
    vi.spyOn(redisService.heteroCallerTools, 'add').mockRejectedValue(
      new Error('Command timed out'),
    );
    vi.spyOn(HeteroTraceRecorder.prototype, 'appendBatch').mockResolvedValue(undefined);
    const service = createService();
    const persistence = (service as any).persistenceHandler;

    await expect(
      service.heteroIngest({
        agentType: 'claude-code',
        events: [
          event('caller_tool_request', { arguments: '{}', name: 'cad_step', toolCallId: 'c' }),
        ],
        operationId: 'op-1',
        topicId: 't-1',
      }),
    ).rejects.toThrow('Command timed out');
    expect(persistence?.ingest).not.toHaveBeenCalled();
  });

  it('drops a call the producer gave up on', async () => {
    const take = vi.spyOn(redisService.heteroCallerTools, 'take').mockResolvedValue(['call-1']);
    vi.spyOn(HeteroTraceRecorder.prototype, 'appendBatch').mockResolvedValue(undefined);

    await createService().heteroIngest({
      agentType: 'claude-code',
      events: [
        event('caller_tool_response', {
          cancelReason: 'timeout',
          cancelled: true,
          toolCallId: 'call-1',
        }),
      ],
      operationId: 'op-1',
      topicId: 't-1',
    });

    expect(take).toHaveBeenCalledWith('op-1', ['call-1']);
  });

  it('clears the pending calls when the run finishes', async () => {
    const clear = vi.spyOn(redisService.heteroCallerTools, 'clear').mockResolvedValue(undefined);
    vi.spyOn(HeteroTraceRecorder.prototype, 'prepareFinalize').mockResolvedValue(null);
    vi.spyOn(CompletionLifecycle.prototype, 'registerFileWorks').mockResolvedValue(undefined);
    vi.spyOn(CompletionLifecycle.prototype, 'dispatchHooks').mockResolvedValue(undefined);

    await createService().heteroFinish({
      agentType: 'claude-code',
      operationId: 'op-1',
      result: 'success',
      topicId: 't-1',
    });

    expect(clear).toHaveBeenCalledWith('op-1');
  });
});
