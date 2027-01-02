import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { recordTimings, timeFunctions, timePart, type WorkTimings } from './workTimings';

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Runs the work on a clock of its own, and returns what it took. */
const timed = async (work: () => Promise<unknown>) => {
  let took: WorkTimings | undefined;
  const settled = recordTimings(work, (timings) => {
    took = timings;
  }).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await vi.runAllTimersAsync();
  return { ...(await settled), took: took! };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('recordTimings', () => {
  it('tells the time and the number of calls of each part, the longest first', async () => {
    const { took } = await timed(async () => {
      await timePart('short', () => wait(10));
      await Promise.all([
        timePart('long', () => wait(100)),
        timePart('long', () => wait(60)),
        timePart('longest', () => wait(200)),
      ]);
      await wait(50);
    });
    expect(took).toEqual({
      ms: 260,
      parts: { long: { ms: 160, n: 2 }, longest: { ms: 200, n: 1 }, short: { ms: 10, n: 1 } },
    });
    expect(Object.keys(took.parts)).toEqual(['longest', 'long', 'short']);
  });

  it('leaves out what took no time worth a word', async () => {
    const { took } = await timed(async () => {
      timePart('sync', () => 1);
      await timePart('quick', () => wait(4));
    });
    expect(took).toEqual({ ms: 4, parts: {} });
  });

  it('tells it of work that fails, which fails as before', async () => {
    const failure = new Error('boom');
    const { took, ...outcome } = await timed(() =>
      timePart('read', async () => {
        await wait(30);
        throw failure;
      }),
    );
    expect(outcome).toEqual({ error: failure });
    expect(took).toEqual({ ms: 30, parts: { read: { ms: 30, n: 1 } } });
  });

  it('keeps works beside each other apart', async () => {
    const [first, second] = await Promise.all([
      timed(() => timePart('read', () => wait(20))),
      timed(() => timePart('read', () => wait(70))),
    ]);
    expect(first.took.parts).toEqual({ read: { ms: 20, n: 1 } });
    expect(second.took.parts).toEqual({ read: { ms: 70, n: 1 } });
  });
});

describe('timePart', () => {
  it('returns what the work returns, and throws what it throws', async () => {
    const promise = Promise.resolve('value');
    await timed(async () => {
      expect(timePart('promise', () => promise)).toBe(promise);
      expect(timePart('sync', () => 'value')).toBe('value');
      expect(() =>
        timePart('sync', () => {
          throw new Error('boom');
        }),
      ).toThrow('boom');
    });
    expect(timePart('nobody records', () => promise)).toBe(promise);
  });

  it('never runs a query of its own accord', async () => {
    // As the queries of Drizzle: each `then` runs it.
    // eslint-disable-next-line unicorn/no-thenable -- what the test is about
    const query = { then: vi.fn() };
    await timed(async () => {
      expect(timePart('query', () => query)).toBe(query);
    });
    expect(query.then).not.toHaveBeenCalled();
  });
});

describe('timeFunctions', () => {
  it('times each function, with its receiver and arguments, and adds none', async () => {
    const source = {
      base: 2,
      missing: undefined as (() => void) | undefined,
      async times(value: number) {
        await wait(15);
        return this.base * value;
      },
    };
    const { took } = await timed(async () => {
      const wrapped = timeFunctions(source);
      expect(wrapped.base).toBe(2);
      expect(wrapped.missing).toBeUndefined();
      await expect(wrapped.times(3)).resolves.toBe(6);
    });
    expect(took.parts).toEqual({ times: { ms: 15, n: 1 } });
  });

  it('is the very same object when nobody records', () => {
    const source = { read: async () => 1 };
    expect(timeFunctions(source)).toBe(source);
  });
});
