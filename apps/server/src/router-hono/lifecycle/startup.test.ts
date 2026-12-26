import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectGarbage, loadRouteModules, waitForEventLoopIdle } from './startup';

describe('loadRouteModules', () => {
  it('loads every route module in order', async () => {
    const loaded: string[] = [];
    const loader = (route: string) => async () => {
      loaded.push(route);
    };

    await loadRouteModules({ '/a': loader('/a'), '/b': loader('/b') });

    expect(loaded).toEqual(['/a', '/b']);
  });

  it('fails the start with the route that threw', async () => {
    const boom = new Error('boom');

    await expect(
      loadRouteModules({
        '/ok': async () => {},
        '/broken': async () => {
          throw boom;
        },
      }),
    ).rejects.toMatchObject({ cause: boom, message: '[startup] /broken failed to load' });
  });
});

describe('collectGarbage', () => {
  it('runs a full collection without --expose-gc on the command line', async () => {
    const garbage = new WeakRef({ rows: Array.from({ length: 1000 }, (_, i) => ({ i })) });
    // A WeakRef target survives the job that created it.
    await new Promise((resolve) => setTimeout(resolve, 0));

    collectGarbage();

    expect(garbage.deref()).toBeUndefined();
  });
});

describe('waitForEventLoopIdle', () => {
  let lag = 0;
  const now = () => Date.now() + lag;
  const settled = (promise: Promise<boolean>) => {
    const state: { value?: boolean } = {};
    void promise.then((value) => (state.value = value));
    return state;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    lag = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves once timers have run on time for the quiet period', async () => {
    const idle = settled(waitForEventLoopIdle({ now, quietMs: 100 }));

    await vi.advanceTimersByTimeAsync(90);
    expect(idle.value).toBeUndefined();

    await vi.advanceTimersByTimeAsync(20);
    expect(idle.value).toBe(true);
  });

  it('starts the quiet period over after a late timer', async () => {
    const idle = settled(waitForEventLoopIdle({ now, quietMs: 100 }));

    await vi.advanceTimersByTimeAsync(50);
    lag = 200;
    await vi.advanceTimersByTimeAsync(80);
    expect(idle.value).toBeUndefined();

    await vi.advanceTimersByTimeAsync(40);
    expect(idle.value).toBe(true);
  });

  it('gives up after the timeout when the loop never settles', async () => {
    const busy = setInterval(() => (lag += 80), 5);
    const idle = settled(waitForEventLoopIdle({ now, quietMs: 200, timeoutMs: 300 }));

    await vi.advanceTimersByTimeAsync(400);
    clearInterval(busy);

    expect(idle.value).toBe(false);
  });
});
