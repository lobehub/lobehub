import { afterEach, describe, expect, it } from 'vitest';

import { collectGarbage, waitForEventLoopIdle, warmUpRoutes } from './warmup';

const quietLogger = () => {
  const lines: string[] = [];
  const push = (line: string) => lines.push(line);
  return { lines, logger: { info: push, warn: push } };
};

const events: string[] = [];
afterEach(() => {
  events.splice(0);
});

describe('warmUpRoutes', () => {
  it('loads every route, yielding after each, then collects garbage', async () => {
    const { logger } = quietLogger();

    const result = await warmUpRoutes(
      {
        a: async () => events.push('load a'),
        b: async () => events.push('load b'),
      },
      {
        collectGarbage: () => events.push('gc'),
        logger,
        yieldToEventLoop: async () => {
          events.push('yield');
        },
      },
    );

    expect(events).toEqual(['load a', 'yield', 'load b', 'yield', 'gc']);
    expect(result).toMatchObject({ failed: [], loaded: 2 });
  });

  it('logs a route that fails to load and still loads the others', async () => {
    const { lines, logger } = quietLogger();

    const result = await warmUpRoutes(
      {
        broken: async () => {
          throw new Error('boom at module scope');
        },
        ok: async () => events.push('load ok'),
      },
      { collectGarbage: () => {}, logger },
    );

    expect(result).toMatchObject({ failed: ['broken'], loaded: 1 });
    expect(events).toEqual(['load ok']);
    expect(lines.some((line) => line.includes('[warmup] broken failed to load: Error: boom'))).toBe(
      true,
    );
    expect(lines.at(-1)).toMatch(/^\[warmup\] loaded 1 of 2 routes in \d+ ms; 1 failed$/);
  });

  it('moves on from a route that does not settle in time', async () => {
    const { lines, logger } = quietLogger();

    const result = await warmUpRoutes(
      { stuck: () => new Promise(() => {}), ok: async () => {} },
      { collectGarbage: () => {}, entryTimeoutMs: 50, logger },
    );

    expect(result).toMatchObject({ failed: ['stuck'], loaded: 1 });
    expect(lines.some((line) => line.includes('did not settle within 50 ms'))).toBe(true);
  });

  it('still reports what it loaded when the garbage collection fails', async () => {
    const { lines, logger } = quietLogger();

    const result = await warmUpRoutes(
      { ok: async () => {} },
      {
        collectGarbage: () => {
          throw new Error('no gc');
        },
        logger,
      },
    );

    expect(result.loaded).toBe(1);
    expect(lines.some((line) => line.startsWith('[warmup] garbage collection failed'))).toBe(true);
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

/** Blocks the event loop for `ms`, as a synchronous module load does. */
const blockFor = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

describe('waitForEventLoopIdle', () => {
  it('resolves once timers have run on time for the quiet period', async () => {
    const startedAt = performance.now();

    await expect(waitForEventLoopIdle({ quietMs: 100 })).resolves.toBe(true);

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(100);
  });

  it('starts the quiet period over after the loop was blocked', async () => {
    const startedAt = performance.now();
    const idle = waitForEventLoopIdle({ quietMs: 100 });
    setTimeout(() => blockFor(200), 50);

    await expect(idle).resolves.toBe(true);

    // 50 ms before the block, 200 ms blocked, then a full 100 ms quiet period.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(350);
  });

  it('gives up after the timeout when the loop never settles', async () => {
    const busy = setInterval(() => blockFor(80), 5);
    try {
      await expect(waitForEventLoopIdle({ quietMs: 200, timeoutMs: 300 })).resolves.toBe(false);
    } finally {
      clearInterval(busy);
    }
  });
});
