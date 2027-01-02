import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayStreamNotifier } from '../GatewayStreamNotifier';
import type { StreamChunkData } from '../StreamEventManager';
import { createMockInner } from '../testUtils';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const ok = () => Promise.resolve({ ok: true, text: () => Promise.resolve('') });

/**
 * Records the order pushes reach the gateway. A push whose type is listed in
 * `held` stays in flight until `release(type)` is called.
 */
const recordPushes = (held: string[] = []) => {
  const order: string[] = [];
  const releases = new Map<string, () => void>();
  mockFetch.mockImplementation((_url: string, init: { body: string }) => {
    const { type } = JSON.parse(init.body).event;
    if (!held.includes(type)) {
      order.push(type);
      return ok();
    }
    return new Promise((resolve) => {
      releases.set(type, () => {
        order.push(type);
        resolve({ ok: true, text: () => Promise.resolve('') });
      });
    });
  });
  return { order, release: (type: string) => releases.get(type)?.() };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('GatewayStreamNotifier stream_start ordering', () => {
  let inner: ReturnType<typeof createMockInner>;
  let notifier: GatewayStreamNotifier;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset().mockImplementation(ok);
    inner = createMockInner();
    notifier = new GatewayStreamNotifier(inner, 'https://gateway.test.com', 'test-token');
  });

  // A heterogeneous batch publishes a step's `stream_start` and its first
  // output back to back; the output rendered on the previous message when it
  // reached the gateway first.
  it('does not let the output after a stream_start reach the gateway first', async () => {
    const { order, release } = recordPushes(['stream_start']);

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 1, type: 'stream_start' });
    await notifier.publishStreamEvent('op-1', {
      data: { chunkType: 'text', content: 'Hello' },
      stepIndex: 1,
      type: 'stream_chunk',
    });
    await notifier.publishStreamChunk('op-1', 1, { chunkType: 'text' } as StreamChunkData);

    await flush();
    expect(order).toEqual([]);

    release('stream_start');
    await notifier.drainPushes('op-1');

    expect(order).toEqual(['stream_start', 'stream_chunk', 'stream_chunk']);
  });

  it('stays behind the pushes issued before it', async () => {
    const { order, release } = recordPushes(['tool_end']);

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 0, type: 'tool_end' });
    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 1, type: 'stream_start' });

    await flush();
    expect(order).toEqual([]);

    release('tool_end');
    await notifier.drainPushes('op-1');

    expect(order).toEqual(['tool_end', 'stream_start']);
  });

  it('keeps a step boundary in order: stream_end, stream_start, then the output', async () => {
    const { order, release } = recordPushes(['stream_start']);

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 0, type: 'stream_end' });
    await notifier.publishStreamEvent('op-1', {
      data: { newStep: true },
      stepIndex: 1,
      type: 'stream_start',
    });
    await notifier.publishStreamEvent('op-1', {
      data: { chunkType: 'text', content: 'After the tool' },
      stepIndex: 1,
      type: 'stream_chunk',
    });

    await flush();
    expect(order).toEqual(['stream_end']);

    release('stream_start');
    await notifier.drainPushes('op-1');

    expect(order).toEqual(['stream_end', 'stream_start', 'stream_chunk']);
  });

  // Ordering must not put a gateway round trip on the step: the caller moves on.
  it('returns without waiting for its push', async () => {
    const { release } = recordPushes(['stream_start']);

    await expect(
      notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 1, type: 'stream_start' }),
    ).resolves.toBe('publishStreamEvent-result');

    release('stream_start');
    await notifier.drainPushes('op-1');
  });

  it('does not hold later pushes once a stream_start push fails', async () => {
    const order: string[] = [];
    mockFetch.mockImplementation((_url: string, init: { body: string }) => {
      const { type } = JSON.parse(init.body).event;
      if (type === 'stream_start') return Promise.reject(new Error('gateway down'));
      order.push(type);
      return ok();
    });

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 1, type: 'stream_start' });
    await notifier.publishStreamEvent('op-1', {
      data: { chunkType: 'text', content: 'Hello' },
      stepIndex: 1,
      type: 'stream_chunk',
    });
    await notifier.drainPushes('op-1');

    expect(order).toEqual(['stream_chunk']);
  });

  it('orders stream_retry after failed-attempt chunks and before replacement-attempt chunks', async () => {
    const { order, release } = recordPushes(['stream_chunk', 'stream_retry']);

    await notifier.publishStreamChunk('op-1', 0, {
      chunkType: 'text',
      content: 'partial',
    } as StreamChunkData);
    await notifier.publishStreamEvent('op-1', {
      data: { attempt: 2, errorType: 'ProviderStreamInterrupted', kind: 'retry' },
      stepIndex: 0,
      type: 'stream_retry',
    });
    await notifier.publishStreamChunk('op-1', 0, {
      chunkType: 'text',
      content: 'fresh',
    } as StreamChunkData);

    await flush();
    expect(order).toEqual([]);

    // Releasing the failed-attempt chunk allows stream_retry to dispatch, but
    // the replacement chunk must stay behind stream_retry.
    release('stream_chunk');
    await flush();
    expect(order).toEqual(['stream_chunk']);

    release('stream_retry');
    await flush();
    expect(order).toEqual(['stream_chunk', 'stream_retry']);

    release('stream_chunk');
    await notifier.drainPushes('op-1');
    expect(order).toEqual(['stream_chunk', 'stream_retry', 'stream_chunk']);
  });
});
