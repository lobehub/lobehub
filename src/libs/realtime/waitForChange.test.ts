import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from './hub';
import { createWaitForChange } from './waitForChange';

const RUN: RealtimeTopic = { kind: 'operation' };

const setup = (status: RealtimeStatus = 'off') => {
  const handlers = new Set<(event: RealtimeEvent) => void>();
  const statusListeners = new Set<() => void>();
  const state = { status };
  const waitForChange = createWaitForChange({
    getStatus: () => state.status,
    subscribe: (_topic, handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    subscribeStatus: (_topics, listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  });
  const notify = () => handlers.forEach((handler) => handler({ kind: 'resync' }));
  const setStatus = (next: RealtimeStatus) => {
    state.status = next;
    statusListeners.forEach((listener) => listener());
  };
  return { handlers, notify, setStatus, state, statusListeners, waitForChange };
};

describe('waitForChange', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves at once when the first check already has a result', async () => {
    const { handlers, waitForChange } = setup();
    await expect(
      waitForChange({
        check: async () => 'done',
        fallbackMs: 3000,
        timeoutMs: 10_000,
        topics: [RUN],
      }),
    ).resolves.toBe('done');
    expect(handlers.size).toBe(0);
  });

  it('checks again on a notice, without waiting for the fallback tick', async () => {
    const { notify, waitForChange } = setup('live');
    let done = false;
    const check = vi.fn(async () => (done ? 'done' : undefined));
    const result = waitForChange({ check, fallbackMs: 3000, timeoutMs: 600_000, topics: [RUN] });
    await vi.advanceTimersByTimeAsync(0);
    done = true;
    notify();
    await expect(result).resolves.toBe('done');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('polls at the fallback without push and at the safety net with it', async () => {
    const off = setup('off');
    const checkOff = vi.fn(async () => undefined);
    void off
      .waitForChange({ check: checkOff, fallbackMs: 3000, timeoutMs: 60_000, topics: [RUN] })
      .catch(() => {});
    await vi.advanceTimersByTimeAsync(9000);
    expect(checkOff).toHaveBeenCalledTimes(4);

    const live = setup('live');
    const checkLive = vi.fn(async () => undefined);
    void live
      .waitForChange({ check: checkLive, fallbackMs: 3000, timeoutMs: 600_000, topics: [RUN] })
      .catch(() => {});
    await vi.advanceTimersByTimeAsync(59_000);
    expect(checkLive).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(checkLive).toHaveBeenCalledTimes(2);
  });

  it('hears a notice that lands while the first check is still reading', async () => {
    const { notify, waitForChange } = setup('live');
    let release!: (value: undefined) => void;
    let calls = 0;
    const check = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Promise<undefined>((resolve) => (release = resolve));
      return 'done';
    });
    const result = waitForChange({ check, fallbackMs: 3000, timeoutMs: 600_000, topics: [RUN] });
    await vi.advanceTimersByTimeAsync(0);
    notify();
    release(undefined);
    await vi.advanceTimersByTimeAsync(0);
    await expect(result).resolves.toBe('done');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('falls back to the fallback interval as soon as push drops, not after the long tick', async () => {
    const { setStatus, waitForChange } = setup('live');
    const check = vi.fn(async () => undefined);
    void waitForChange({ check, fallbackMs: 3000, timeoutMs: 600_000, topics: [RUN] }).catch(
      () => {},
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(check).toHaveBeenCalledTimes(1);
    setStatus('off');
    await vi.advanceTimersByTimeAsync(3000);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('rejects on timeout and on abort, and stops listening', async () => {
    const { handlers, statusListeners, waitForChange } = setup();
    const timedOut = waitForChange({
      check: async () => undefined,
      fallbackMs: 1000,
      timeoutMs: 2500,
      topics: [RUN],
    });
    const assertion = expect(timedOut).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(2500);
    await assertion;
    expect(handlers.size).toBe(0);
    expect(statusListeners.size).toBe(0);

    const ac = new AbortController();
    const aborted = waitForChange({
      check: async () => undefined,
      fallbackMs: 1000,
      signal: ac.signal,
      timeoutMs: 60_000,
      topics: [RUN],
    });
    const abortAssertion = expect(aborted).rejects.toThrow(/abort/i);
    await vi.advanceTimersByTimeAsync(0);
    ac.abort();
    await abortAssertion;
    expect(handlers.size).toBe(0);
  });

  it('never runs two checks at once; a notice during a check folds into one rerun', async () => {
    const { notify, waitForChange } = setup('live');
    let release!: () => void;
    let calls = 0;
    const check = vi.fn(async () => {
      calls += 1;
      if (calls === 2) await new Promise<void>((resolve) => (release = resolve));
      return calls >= 3 ? 'done' : undefined;
    });
    const result = waitForChange({ check, fallbackMs: 3000, timeoutMs: 600_000, topics: [RUN] });
    await vi.advanceTimersByTimeAsync(0);
    notify();
    await vi.advanceTimersByTimeAsync(0);
    notify();
    notify();
    release();
    await expect(result).resolves.toBe('done');
    expect(check).toHaveBeenCalledTimes(3);
  });
});
