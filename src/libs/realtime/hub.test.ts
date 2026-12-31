import {
  type GatewayMuxClient,
  type GatewayMuxStatus,
  LLM_RELAY_CHANNEL_PREFIX,
} from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import { RealtimeHub, RUN_SETTLE_DELAY_MS } from './hub';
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

  it('stays off when resolving the socket throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hub = new RealtimeHub({
      resolve: () => {
        throw new Error('store not ready');
      },
    });
    expect(() => hub.ensure()).not.toThrow();
    expect(hub.status).toBe('off');
    error.mockRestore();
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

describe('RealtimeHub run notices', () => {
  const lifecycle = (operationId: string, status: string, topicId?: string) => ({
    at: 0,
    meta: topicId ? { topicId } : undefined,
    operationId,
    status,
    type: 'op_lifecycle',
  });

  it('routes run transitions by topic and drops repeats of the same status', () => {
    const mux = fakeMux('connected');
    const hub = hubFor(mux);
    hub.ensure();
    const anyRun = vi.fn();
    const onTopic = vi.fn();
    hub.subscribe({ kind: 'operation' }, anyRun);
    hub.subscribe({ kind: 'operation', topicId: 't1' }, onTopic);
    anyRun.mockClear(); // the resync on attach

    mux.emit('lifecycle', lifecycle('op1', 'running', 't1'));
    mux.emit('lifecycle', lifecycle('op1', 'running', 't1'));
    mux.emit('lifecycle', lifecycle('op2', 'running', 't2'));
    mux.emit('lifecycle', lifecycle('op1', 'completed', 't1'));

    expect(anyRun).toHaveBeenCalledTimes(3);
    expect(onTopic.mock.calls.map(([event]) => event.status)).toEqual(['running', 'completed']);
  });

  // Regression: a run's notice can beat its database write; one read on the notice saw stale
  // rows, and with push live the next poll was a minute away.
  it('delivers each run transition again after the settle delay', () => {
    vi.useFakeTimers();
    try {
      const mux = fakeMux('connected');
      const hub = hubFor(mux);
      hub.ensure();
      const handler = vi.fn();
      hub.subscribe({ kind: 'operation', topicId: 't1' }, handler);

      mux.emit('lifecycle', lifecycle('op1', 'running', 't1'));
      expect(handler).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(RUN_SETTLE_DELAY_MS);
      expect(handler).toHaveBeenCalledTimes(2);

      // A reset drops pending follow-ups.
      mux.emit('lifecycle', lifecycle('op1', 'completed', 't1'));
      hub.reset();
      vi.advanceTimersByTime(RUN_SETTLE_DELAY_MS);
      expect(handler).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores one-off LLM relay calls', () => {
    const mux = fakeMux('connected');
    const hub = hubFor(mux);
    hub.ensure();
    const handler = vi.fn();
    hub.subscribe({ kind: 'operation' }, handler);
    handler.mockClear();

    mux.emit('lifecycle', lifecycle(`${LLM_RELAY_CHANNEL_PREFIX}abc`, 'running'));
    expect(handler).not.toHaveBeenCalled();
  });

  it('forgets a run that is gone, so a reused id reports again', () => {
    const mux = fakeMux('connected');
    const hub = hubFor(mux);
    hub.ensure();
    const handler = vi.fn();
    hub.subscribe({ kind: 'operation' }, handler);
    handler.mockClear();

    mux.emit('lifecycle', lifecycle('op1', 'completed'));
    mux.emit('lifecycle', lifecycle('op1', 'gone'));
    mux.emit('lifecycle', lifecycle('op1', 'completed'));
    expect(handler).toHaveBeenCalledTimes(3);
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

describe('RealtimeHub with the gateway of a second engine', () => {
  const views = (hub: RealtimeHub) => {
    const heard = { channel: vi.fn(), run: vi.fn() };
    hub.subscribe({ kind: 'channel' }, heard.channel);
    hub.subscribe({ kind: 'operation', topicId: 't' }, heard.run);
    return heard;
  };
  const running = {
    meta: { topicId: 't' },
    operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
    status: 'running',
  };

  it('has one status for everything while there is no second gateway', () => {
    const mux = fakeMux();
    const hub = hubFor(mux);
    expect(hub.runStatus).toBe(hub.status);
    hub.ensure();
    for (const status of ['connected', 'disconnected', 'connected'] as const) {
      mux.setStatus(status);
      expect(hub.runStatus).toBe(hub.status);
    }
  });

  it('hears of its runs, also without a gateway of the first engine', () => {
    vi.useFakeTimers();
    for (const first of [fakeMux('connected'), undefined]) {
      const second = fakeMux('connected');
      const hub = hubFor(first);
      hub.ensure();
      hub.follow(second as unknown as GatewayMuxClient);
      hub.follow(second as unknown as GatewayMuxClient);
      const { channel, run } = views(hub);

      second.emit('lifecycle', running);
      vi.advanceTimersByTime(RUN_SETTLE_DELAY_MS);

      expect(run.mock.calls.map(([event]) => event.operationId)).toEqual([
        'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
        'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      ]);
      expect(channel).not.toHaveBeenCalled();
    }
    vi.useRealTimers();
  });

  it('asks the views of runs to read again each time it comes up', () => {
    const second = fakeMux('connecting');
    const hub = hubFor(fakeMux('connected'));
    hub.ensure();
    const { channel, run } = views(hub);
    hub.follow(second as unknown as GatewayMuxClient);

    second.setStatus('connected');
    second.setStatus('disconnected');
    second.setStatus('connected');

    expect(run.mock.calls).toEqual([[{ kind: 'resync' }], [{ kind: 'resync' }]]);
    expect(channel).not.toHaveBeenCalled();
  });

  it('lets only the views of runs poll at their own pace while it is down', () => {
    const second = fakeMux('connected');
    const hub = hubFor(fakeMux('connected'));
    hub.ensure();
    const changed = vi.fn();
    hub.subscribeStatus(changed);
    hub.follow(second as unknown as GatewayMuxClient);
    expect([hub.status, hub.runStatus]).toEqual(['live', 'live']);

    changed.mockClear();
    second.setStatus('disconnected');
    expect([hub.status, hub.runStatus]).toEqual(['live', 'connecting']);
    expect(changed).toHaveBeenCalled();
  });

  it('dates the last notice of each topic, heard or not, only while live', () => {
    const now = vi.spyOn(Date, 'now');
    const mux = fakeMux();
    const hub = hubFor(mux);
    hub.ensure();
    const GOALS = { kind: 'user', topic: 'goals' } as const;
    const TASKS = { kind: 'user', topic: 'tasks' } as const;
    expect(hub.noticedAt([GOALS])).toBeUndefined();

    now.mockReturnValue(100);
    mux.setStatus('connected');
    expect(hub.noticedAt([GOALS])).toBe(100);

    // No view listens to `goals`: its notice still dates every copy read before it.
    now.mockReturnValue(200);
    mux.emit('user_changed', { topic: 'goals' });
    expect(hub.noticedAt([GOALS])).toBe(200);
    expect(hub.noticedAt([TASKS])).toBe(100);
    expect(hub.noticedAt([TASKS, GOALS])).toBe(200);

    // A run-only socket coming back says nothing of the user's notices.
    const second = fakeMux('connecting');
    hub.follow(second as unknown as GatewayMuxClient);
    now.mockReturnValue(300);
    second.setStatus('connected');
    expect(hub.noticedAt([TASKS])).toBe(100);
    expect(hub.noticedAt([{ kind: 'operation' }])).toBe(300);

    mux.setStatus('disconnected');
    expect(hub.noticedAt([GOALS])).toBeUndefined();
    now.mockRestore();
  });

  it('forgets it after a reset', () => {
    const second = fakeMux('connected');
    const hub = hubFor(fakeMux('connected'));
    hub.ensure();
    hub.follow(second as unknown as GatewayMuxClient);
    hub.reset();
    hub.ensure();
    const { run } = views(hub);
    second.emit('lifecycle', running);
    second.setStatus('disconnected');
    expect(run).not.toHaveBeenCalled();
    expect(hub.runStatus).toBe('live');
  });
});
