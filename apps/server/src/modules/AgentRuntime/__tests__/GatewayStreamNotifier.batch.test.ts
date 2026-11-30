import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayStreamNotifier } from '../GatewayStreamNotifier';
import { createMockInner } from '../testUtils';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const ok = () => Promise.resolve({ ok: true, text: () => Promise.resolve('') });

const events = [
  { data: {}, stepIndex: 1, type: 'stream_start' as const },
  { data: { content: 'a' }, stepIndex: 1, type: 'stream_chunk' as const },
  { data: {}, stepIndex: 1, type: 'stream_end' as const },
];

describe('GatewayStreamNotifier.publishStreamEvents', () => {
  let inner: ReturnType<typeof createMockInner>;
  let notifier: GatewayStreamNotifier;
  let pushed: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    pushed = [];
    mockFetch.mockReset().mockImplementation((_url: string, init: { body: string }) => {
      pushed.push(JSON.parse(init.body).event.type);
      return ok();
    });
    inner = createMockInner();
    notifier = new GatewayStreamNotifier(inner, 'https://gateway.test.com', 'test-token');
  });

  it('stores the batch with one inner call and pushes each event in order', async () => {
    inner.publishStreamEvents = vi.fn(async () => ['1-0', '1-1', '1-2']);

    const ids = await notifier.publishStreamEvents('op-1', events);
    await notifier.drainPushes('op-1');

    expect(ids).toEqual(['1-0', '1-1', '1-2']);
    expect(inner.publishStreamEvents).toHaveBeenCalledTimes(1);
    expect(inner.calls.publishStreamEvent).toHaveLength(0);
    expect(pushed).toEqual(['stream_start', 'stream_chunk', 'stream_end']);
  });

  it('pushes nothing when storing the batch fails', async () => {
    inner.publishStreamEvents = vi.fn(async () => {
      throw new Error('redis down');
    });

    await expect(notifier.publishStreamEvents('op-1', events)).rejects.toThrow('redis down');
    await notifier.drainPushes('op-1');

    expect(pushed).toEqual([]);
  });

  it('pushes the events that were stored when a later one failed, then rethrows', async () => {
    inner.publishStreamEvents = vi.fn(async (_op, _events, onStored) => {
      onStored?.(0);
      onStored?.(2);
      throw new Error('xadd failed');
    });

    await expect(notifier.publishStreamEvents('op-1', events)).rejects.toThrow('xadd failed');
    await notifier.drainPushes('op-1');

    expect(pushed).toEqual(['stream_start', 'stream_end']);
  });

  it('falls back to one event at a time when the inner manager has no batch path', async () => {
    const ids = await notifier.publishStreamEvents('op-1', events);
    await notifier.drainPushes('op-1');

    expect(ids).toHaveLength(3);
    expect(inner.calls.publishStreamEvent).toHaveLength(3);
    expect(pushed).toEqual(['stream_start', 'stream_chunk', 'stream_end']);
  });
});
