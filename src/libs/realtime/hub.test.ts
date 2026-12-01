import type { GatewayMuxClient, GatewayMuxStatus } from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { RealtimeHub } from './hub';
import { liveRefreshInterval, REALTIME_SAFETY_REFRESH_MS } from './policy';

const fakeMux = (status: GatewayMuxStatus = 'connecting') => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const mux = {
    connect: vi.fn(async () => {}),
    emit: (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((l) => l(...args)),
    isUnavailable: false,
    on: (event: string, listener: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return () => listeners.get(event)!.delete(listener);
    },
    setStatus: (next: GatewayMuxStatus) => {
      mux.status = next;
      mux.emit('status_changed', next);
    },
    status,
  };
  return mux;
};

const hubFor = (mux: ReturnType<typeof fakeMux> | undefined, onUnavailable = vi.fn()) =>
  new RealtimeHub({ onUnavailable, resolve: () => mux as unknown as GatewayMuxClient });

describe('RealtimeHub', () => {
  it('is off without a socket', () => {
    const hub = hubFor(undefined);
    hub.ensure();
    expect(hub.status).toBe('off');
  });

  it('follows the socket status and dials it once', () => {
    const mux = fakeMux();
    const hub = hubFor(mux);
    hub.ensure();
    hub.ensure();
    expect(mux.connect).toHaveBeenCalledTimes(1);
    expect(hub.status).toBe('connecting');

    mux.setStatus('connected');
    expect(hub.status).toBe('live');
    mux.setStatus('disconnected');
    expect(hub.status).toBe('connecting');
  });

  it('routes channel and user notices to matching subscribers only', () => {
    const mux = fakeMux('connected');
    const hub = hubFor(mux);
    hub.ensure();
    const anyChannel = vi.fn();
    const one = vi.fn();
    const contacts = vi.fn();
    hub.subscribe({ kind: 'channel' }, anyChannel);
    hub.subscribe({ channelId: 'a', kind: 'channel' }, one);
    hub.subscribe({ kind: 'user', topic: 'contacts' }, contacts);

    mux.emit('channel_changed', { channelId: 'b', type: 'channel_changed' });
    mux.emit('user_changed', { topic: 'contacts', type: 'user_changed' });
    mux.emit('user_changed', { topic: 'other', type: 'user_changed' });

    expect(anyChannel).toHaveBeenCalledTimes(1);
    expect(one).not.toHaveBeenCalled();
    expect(contacts).toHaveBeenCalledTimes(1);
  });

  // Regression: a view that fetched while the socket was still dialing missed notices sent
  // before it was up, and live mode then pushed its next read out by minutes.
  it('asks every subscriber to resync each time the socket comes up, the first time included', () => {
    const mux = fakeMux();
    const hub = hubFor(mux);
    hub.ensure();
    const handler = vi.fn();
    hub.subscribe({ kind: 'user', topic: 'contacts' }, handler);

    mux.setStatus('connected');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ kind: 'resync' });

    mux.setStatus('disconnected');
    mux.setStatus('connected');
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('re-attaches when the socket it was given is replaced', () => {
    const first = fakeMux('connected');
    let current = first;
    const hub = new RealtimeHub({ resolve: () => current as unknown as GatewayMuxClient });
    hub.ensure();
    const handler = vi.fn();
    hub.subscribe({ kind: 'channel' }, handler);

    hub.reset();
    expect(hub.status).toBe('off');
    current = fakeMux('connected');
    hub.ensure();
    expect(hub.status).toBe('live');

    first.emit('channel_changed', { channelId: 'a', type: 'channel_changed' });
    current.emit('channel_changed', { channelId: 'a', type: 'channel_changed' });
    expect(handler).toHaveBeenCalledTimes(2); // the resync on attach, then the new socket's notice
  });

  it('turns off and reports when the socket cannot serve push', () => {
    const mux = fakeMux('connected');
    const onUnavailable = vi.fn();
    const hub = hubFor(mux, onUnavailable);
    hub.ensure();
    const handler = vi.fn();
    hub.subscribe({ kind: 'channel' }, handler);

    mux.emit('unavailable', 'no v2');
    expect(hub.status).toBe('off');
    expect(onUnavailable).toHaveBeenCalledWith(mux);

    mux.emit('channel_changed', { channelId: 'a', type: 'channel_changed' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('notifies status listeners on change only', () => {
    const mux = fakeMux();
    const hub = hubFor(mux);
    const listener = vi.fn();
    hub.subscribeStatus(listener);
    hub.ensure();
    mux.setStatus('connected');
    mux.setStatus('connected');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('liveRefreshInterval', () => {
  it('keeps the fallback cadence until push is live', () => {
    expect(liveRefreshInterval('off', 3000)).toBe(3000);
    expect(liveRefreshInterval('connecting', 3000)).toBe(3000);
    expect(liveRefreshInterval('live', 3000)).toBe(REALTIME_SAFETY_REFRESH_MS);
    expect(liveRefreshInterval('live', 3000, 30_000)).toBe(30_000);
  });

  it('never polls faster than the fallback and never starts a poll that was off', () => {
    expect(liveRefreshInterval('live', 10 * 60_000, 30_000)).toBe(10 * 60_000);
    expect(liveRefreshInterval('off', 0)).toBe(0);
    expect(liveRefreshInterval('live', 0)).toBe(0);
  });
});
