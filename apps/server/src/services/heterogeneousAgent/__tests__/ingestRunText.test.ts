// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ScheduleModule from '@/server/utils/scheduleAfterResponse';

import { HeterogeneousAgentService } from '..';

const { mirror, scheduled } = vi.hoisted(() => ({
  mirror: vi.fn(async () => undefined),
  scheduled: [] as Array<() => unknown>,
}));
vi.mock('@/business/server/channel/runTextMirror', () => ({ mirrorRunTextToChannel: mirror }));
vi.mock('@/server/utils/scheduleAfterResponse', async (importOriginal) => ({
  ...(await importOriginal<typeof ScheduleModule>()),
  afterUnscoped: (work: () => unknown) => {
    scheduled.push(work);
  },
}));

const db = {} as any;
const event = (type: AgentStreamEvent['type'], data = {}): AgentStreamEvent => ({
  data,
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: 1_700_000_000_000,
  type,
});

const ingest = async (events: AgentStreamEvent[], unpublished = events) => {
  const service = new HeterogeneousAgentService(db, 'user-1', {
    agentOperationModel: {
      findById: vi.fn(async () => ({ metadata: {} })),
      touchRunning: vi.fn(async () => true),
    } as any,
    persistenceHandler: {
      filterUnpublishedEvents: () => unpublished,
      ingest: vi.fn(async () => undefined),
      markEventPublished: vi.fn(),
      publishData: (_operationId: string, { data }: AgentStreamEvent) => data,
    } as any,
    snapshotStore: null,
    streamEventManager: { publishStreamEvents: vi.fn(async () => []) } as any,
    topicModel: {} as any,
  });
  await service.heteroIngest({
    agentType: 'claude-code',
    events,
    operationId: 'op-1',
    topicId: 't-1',
  });
};

describe('heteroIngest run text', () => {
  beforeEach(() => {
    mirror.mockClear();
    scheduled.length = 0;
  });

  it.each([
    ['a tool call', event('stream_chunk', { chunkType: 'tools_calling' })],
    ['the next step', event('stream_start', { newStep: true })],
  ])('reports what was said before %s, after the response', async (_, end) => {
    await ingest([event('stream_chunk', { chunkType: 'text', content: 'Looking' }), end]);

    expect(mirror).not.toHaveBeenCalled();
    await Promise.all(scheduled.map((work) => work()));
    expect(mirror).toHaveBeenCalledTimes(1);
    expect(mirror).toHaveBeenCalledWith(db, { operationId: 'op-1', topicId: 't-1' });
  });

  it.each([
    ['words still being written', event('stream_chunk', { chunkType: 'text', content: 'Look' })],
    ['the start of the run', event('stream_start')],
    [
      'a sub-agent’s tool call',
      event('stream_chunk', {
        chunkType: 'tools_calling',
        subagent: { parentToolCallId: 'call-1' },
      }),
    ],
  ])('stays quiet for %s', async (_, only) => {
    await ingest([only]);

    expect(scheduled).toEqual([]);
  });

  it('stays quiet for a redelivered batch', async () => {
    await ingest([event('stream_chunk', { chunkType: 'tools_calling' })], []);

    expect(scheduled).toEqual([]);
  });
});
