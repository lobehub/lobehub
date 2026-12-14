// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { HeterogeneousAgentService } from '..';
import { findLiveSteer } from '../liveSteer';

const event = (type: AgentStreamEvent['type'], stepIndex: number, data = {}): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex,
  timestamp: 1_700_000_000_000 + stepIndex,
  type,
});

const createService = (mergeMetadata = vi.fn(async () => true)) => {
  const service = new HeterogeneousAgentService({} as any, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {} })),
      mergeMetadata,
      touchRunning: vi.fn(async () => true),
    } as any,
    persistenceHandler: {
      filterUnpublishedEvents: vi.fn((_operationId: string, events: AgentStreamEvent[]) => events),
      finish: vi.fn(async () => undefined),
      ingest: vi.fn(async () => undefined),
      markEventPublished: vi.fn(),
      publishData: vi.fn((_operationId: string, e: AgentStreamEvent) => e.data),
    } as any,
    snapshotStore: null,
    streamEventManager: { publishStreamEvents: vi.fn(async () => []) } as any,
    topicModel: {
      settleRunningOperation: vi.fn(async () => ({ status: 'settled' })),
      updateMetadata: vi.fn(async () => undefined),
    } as any,
  });
  const ingest = (events: AgentStreamEvent[]) =>
    service.heteroIngest({ agentType: 'opencode', events, operationId: 'op-1', topicId: 't-1' });
  return { ingest, mergeMetadata };
};

describe('findLiveSteer', () => {
  it('reads the mark on the main stream_start', () => {
    expect(findLiveSteer([event('stream_start', 0, { liveSteer: false })])).toBe(false);
    expect(findLiveSteer([event('stream_start', 0, { liveSteer: true })])).toBe(true);
  });

  it('says nothing for a batch without the mark, or one only a subagent carries', () => {
    expect(findLiveSteer([event('stream_start', 0, { newStep: true })])).toBeUndefined();
    expect(
      findLiveSteer([event('stream_start', 0, { liveSteer: false, subagent: { id: 'sub' } })]),
    ).toBeUndefined();
    expect(findLiveSteer([event('stream_chunk', 0, { liveSteer: false })])).toBeUndefined();
  });
});

describe('heteroIngest live steer', () => {
  it('keeps a run that takes no input mid-run on its operation', async () => {
    const { ingest, mergeMetadata } = createService();

    await ingest([event('stream_start', 0, { liveSteer: false, newStep: true })]);

    expect(mergeMetadata).toHaveBeenCalledWith('op-1', { liveSteer: false });
  });

  it('writes nothing for a batch that does not say', async () => {
    const { ingest, mergeMetadata } = createService();

    await ingest([event('stream_start', 0, { newStep: true })]);

    expect(mergeMetadata).not.toHaveBeenCalled();
  });

  it('still ingests the batch when the write fails', async () => {
    const { ingest } = createService(
      vi.fn(async () => {
        throw new Error('db down');
      }),
    );

    await expect(
      ingest([event('stream_start', 0, { liveSteer: false, newStep: true })]),
    ).resolves.toMatchObject({ accepted: true });
  });
});
