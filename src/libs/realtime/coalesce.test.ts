import { describe, expect, it, vi } from 'vitest';

import { coalesceRefresh } from './coalesce';

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
};
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('coalesceRefresh', () => {
  // Regression: every inbox notice in a burst started its own whole-inbox refetch.
  it('folds notices that land during a refresh into one trailing refresh', async () => {
    const calls: ReturnType<typeof deferred>[] = [];
    const run = vi.fn(() => {
      const call = deferred();
      calls.push(call);
      return call.promise;
    });
    const trigger = coalesceRefresh(run);

    trigger();
    trigger();
    trigger();
    trigger();
    expect(run).toHaveBeenCalledTimes(1);

    calls[0].resolve();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);

    calls[1].resolve();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('passes the latest arguments to the trailing refresh', async () => {
    const first = deferred();
    const run = vi.fn((_value: number) =>
      run.mock.calls.length === 1 ? first.promise : undefined,
    );
    const trigger = coalesceRefresh(run);

    trigger(1);
    trigger(2);
    trigger(3);
    first.resolve();
    await flush();
    expect(run.mock.calls).toEqual([[1], [3]]);
  });

  it('keeps going after a failed refresh', async () => {
    const first = deferred();
    const run = vi.fn(() => (run.mock.calls.length === 1 ? first.promise : Promise.resolve()));
    const trigger = coalesceRefresh(run);

    trigger();
    first.reject(new Error('offline'));
    await flush();
    trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('runs a synchronous handler every time', () => {
    const run = vi.fn();
    const trigger = coalesceRefresh(run);
    trigger();
    trigger();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
