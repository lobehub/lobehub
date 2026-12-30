import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from './hub';
import { createWaitForNotice } from './waitForNotice';

const RUN: RealtimeTopic = { kind: 'operation', topicId: 'tpc_1' };

const setup = (status: RealtimeStatus) => {
  const handlers = new Set<(event: RealtimeEvent) => void>();
  const statusListeners = new Set<() => void>();
  const state = { status };
  const waitForNotice = createWaitForNotice({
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
  const notify = () => [...handlers].forEach((handler) => handler({ kind: 'resync' }));
  const setStatus = (next: RealtimeStatus) => {
    state.status = next;
    [...statusListeners].forEach((listener) => listener());
  };
  return { handlers, notify, setStatus, statusListeners, waitForNotice };
};

const settledAfter = async (promise: Promise<void>, ms: number) => {
  let settled = false;
  void promise.then(() => (settled = true));
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
};

describe('waitForNotice', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits the fallback interval while push is off', async () => {
    const { waitForNotice } = setup('off');
    const wait = waitForNotice({ fallbackMs: 3000, liveMs: 10_000, topics: [RUN] });
    expect(await settledAfter(wait, 2999)).toBe(false);
    expect(await settledAfter(wait, 1)).toBe(true);
  });

  it('waits the live interval while push is live', async () => {
    const { waitForNotice } = setup('live');
    const wait = waitForNotice({ fallbackMs: 3000, liveMs: 10_000, topics: [RUN] });
    expect(await settledAfter(wait, 9999)).toBe(false);
    expect(await settledAfter(wait, 1)).toBe(true);
  });

  it('ends early on a notice and stops listening', async () => {
    const { handlers, notify, statusListeners, waitForNotice } = setup('live');
    const wait = waitForNotice({ fallbackMs: 3000, liveMs: 10_000, topics: [RUN] });
    await vi.advanceTimersByTimeAsync(100);
    notify();
    expect(await settledAfter(wait, 0)).toBe(true);
    expect(handlers.size).toBe(0);
    expect(statusListeners.size).toBe(0);
  });

  it('falls back to the short interval at once when push drops, counting time waited', async () => {
    const { setStatus, waitForNotice } = setup('live');
    const wait = waitForNotice({ fallbackMs: 3000, liveMs: 10_000, topics: [RUN] });
    await vi.advanceTimersByTimeAsync(2000);
    setStatus('connecting');
    expect(await settledAfter(wait, 999)).toBe(false);
    expect(await settledAfter(wait, 1)).toBe(true);
  });

  it('resolves on abort, and at once when already aborted', async () => {
    const { waitForNotice } = setup('off');
    const controller = new AbortController();
    const wait = waitForNotice({ fallbackMs: 3000, signal: controller.signal, topics: [RUN] });
    controller.abort();
    expect(await settledAfter(wait, 0)).toBe(true);
    expect(
      await settledAfter(
        waitForNotice({ fallbackMs: 3000, signal: controller.signal, topics: [RUN] }),
        0,
      ),
    ).toBe(true);
  });
});
