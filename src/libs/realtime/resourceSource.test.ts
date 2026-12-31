import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeEvent } from './hub';
import { ResourceEventSource, type ResourceStreamHandlers } from './resourceSource';

interface FakeStream {
  closed: boolean;
  handlers: ResourceStreamHandlers;
  url: string;
}

const setup = () => {
  const streams: FakeStream[] = [];
  const source = new ResourceEventSource({
    open: (url, handlers) => {
      const stream: FakeStream = { closed: false, handlers, url };
      streams.push(stream);
      return () => {
        stream.closed = true;
      };
    },
    retryDelay: (attempt) => 1000 * 2 ** attempt,
  });
  return { source, streams };
};

const ref = { id: 'doc-1', kind: 'resource' as const, type: 'document' };

describe('ResourceEventSource', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens one stream per resource and closes it with the last subscriber', () => {
    const { source, streams } = setup();
    const a = source.subscribe(ref, vi.fn());
    const b = source.subscribe(ref, vi.fn());
    expect(streams).toHaveLength(1);
    expect(streams[0].url).toBe('/webapi/resource/events?type=document&id=doc-1');
    a();
    expect(streams[0].closed).toBe(false);
    b();
    expect(streams[0].closed).toBe(true);
    expect(source.statusOf(ref)).toBe('off');
  });

  it('is live only once a reliable stream is ready, and resyncs every subscriber on each ready', () => {
    const { source, streams } = setup();
    const events: RealtimeEvent[] = [];
    source.subscribe(ref, (event) => events.push(event));
    expect(source.statusOf(ref)).toBe('connecting');

    streams[0].handlers.onReady({ reliable: false });
    expect(source.statusOf(ref)).toBe('connecting');
    streams[0].handlers.onReady({ reliable: true });
    expect(source.statusOf(ref)).toBe('live');
    expect(events.filter((e) => e.kind === 'resync')).toHaveLength(2);
  });

  it('delivers events, filtered by the names a subscriber asked for', () => {
    const { source, streams } = setup();
    const all = vi.fn();
    const locks = vi.fn();
    source.subscribe(ref, all);
    source.subscribe({ ...ref, events: ['lock.changed'] }, locks);
    streams[0].handlers.onEvent('doc.updated', { actorId: 'u2' });
    streams[0].handlers.onEvent('lock.changed', { actorId: 'u2', data: { holderId: 'u2' } });

    expect(all).toHaveBeenCalledTimes(2);
    expect(locks).toHaveBeenCalledTimes(1);
    expect(locks).toHaveBeenCalledWith({
      actorId: 'u2',
      data: { holderId: 'u2' },
      event: 'lock.changed',
      id: 'doc-1',
      kind: 'resource',
      type: 'document',
    });
  });

  it('reopens with backoff after a drop or a server error, and stops on a 4xx', () => {
    const { source, streams } = setup();
    source.subscribe(ref, vi.fn());
    streams[0].handlers.onReady({ reliable: true });

    streams[0].handlers.onEnd();
    expect(source.statusOf(ref)).toBe('connecting');
    vi.advanceTimersByTime(999);
    expect(streams).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(streams).toHaveLength(2);

    streams[1].handlers.onEnd(503);
    vi.advanceTimersByTime(2000);
    expect(streams).toHaveLength(3);

    streams[2].handlers.onReady({ reliable: true });
    streams[2].handlers.onEnd();
    vi.advanceTimersByTime(1000);
    expect(streams).toHaveLength(4);

    streams[3].handlers.onEnd(404);
    expect(source.statusOf(ref)).toBe('off');
    vi.advanceTimersByTime(60_000);
    expect(streams).toHaveLength(4);
  });

  it('does not reopen after the last subscriber left during a backoff', () => {
    const { source, streams } = setup();
    const off = source.subscribe(ref, vi.fn());
    streams[0].handlers.onEnd(500);
    off();
    vi.advanceTimersByTime(60_000);
    expect(streams).toHaveLength(1);
  });

  it('tells status listeners when a resource status changes', () => {
    const { source, streams } = setup();
    const listener = vi.fn();
    source.subscribeStatus(listener);
    source.subscribe(ref, vi.fn());
    listener.mockClear();
    streams[0].handlers.onReady({ reliable: true });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
