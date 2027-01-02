// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { afterTaskStats, runWithRequestScope } from './requestScope';
import {
  after,
  afterUnscoped,
  flushScheduledWork,
  holdUntilSettled,
  runAsLongWork,
  runWithScheduledWorkScope,
  startEarlyAfter,
} from './scheduleAfterResponse';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('failing after() work', () => {
  it('is logged with the call site that scheduled it and counted', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failedBefore = afterTaskStats().failed;

    after(async () => {
      throw new Error('charge failed');
    });
    await sleep(5);

    expect(afterTaskStats().failed).toBe(failedBefore + 1);
    const [message, error] = errorSpy.mock.calls[0];
    expect(message).toMatch(
      /^\[after\] after\(\) task failed \(scheduled at .*scheduleAfterResponse\.test\.ts/,
    );
    expect(error).toEqual(new Error('charge failed'));
    errorSpy.mockRestore();
  });

  it('is logged and counted inside a scheduled work scope too', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failedBefore = afterTaskStats().failed;

    await runWithScheduledWorkScope(async () => {
      after(async () => {
        throw new Error('settle failed');
      });
      await flushScheduledWork();
    });

    expect(afterTaskStats().failed).toBe(failedBefore + 1);
    expect(errorSpy.mock.calls[0][0]).toMatch(/^\[after\] after\(\) task failed/);
    errorSpy.mockRestore();
  });
});

describe('scheduled work scope', () => {
  it('starts deferred work immediately and waits for it on flush', async () => {
    const events: string[] = [];

    await runWithScheduledWorkScope(async () => {
      after(async () => {
        events.push('work started');
        await sleep(20);
        events.push('work finished');
      });
      events.push('scheduled');

      await flushScheduledWork();
      events.push('flushed');
    });

    expect(events).toEqual(['work started', 'scheduled', 'work finished', 'flushed']);
  });

  it('drains work that deferred work schedules in turn', async () => {
    const events: string[] = [];

    await runWithScheduledWorkScope(async () => {
      after(async () => {
        await sleep(5);
        after(async () => {
          await sleep(5);
          events.push('nested finished');
        });
      });

      await flushScheduledWork();
      events.push('flushed');
    });

    expect(events).toEqual(['nested finished', 'flushed']);
  });

  it('stops waiting at the timeout and leaves the work running', async () => {
    let finished = false;

    await runWithScheduledWorkScope(async () => {
      after(async () => {
        await sleep(80);
        finished = true;
      });

      const startedAt = Date.now();
      await expect(flushScheduledWork({ timeoutMs: 10 })).resolves.toBe(false);
      expect(Date.now() - startedAt).toBeLessThan(60);
      expect(finished).toBe(false);
    });

    await sleep(100);
    expect(finished).toBe(true);
  });

  it('does not let a failing task reject the flush', async () => {
    await runWithScheduledWorkScope(async () => {
      after(async () => {
        throw new Error('boom');
      });

      await expect(flushScheduledWork()).resolves.toBe(true);
    });
  });

  it('reports a drained flush within the timeout as settled', async () => {
    await runWithScheduledWorkScope(async () => {
      after(async () => {
        await sleep(5);
      });

      await expect(flushScheduledWork({ timeoutMs: 1000 })).resolves.toBe(true);
    });
  });

  it('does not wait for unfinished work when the scope ends', async () => {
    let finished = false;

    const startedAt = Date.now();
    await runWithScheduledWorkScope(async () => {
      after(async () => {
        await sleep(80);
        finished = true;
      });
    });

    expect(Date.now() - startedAt).toBeLessThan(60);
    expect(finished).toBe(false);
    await sleep(100);
    expect(finished).toBe(true);
  });

  it('captures work deferred from a stream callback created inside the scope', async () => {
    // Model responses settle their budget hold from a TransformStream flush()
    // callback. The fix for inline agent steps depends on that work still being
    // tied to the scope by the time the stream finishes.
    const events: string[] = [];

    await runWithScheduledWorkScope(async () => {
      const stream = new Response('data: 1\n\ndata: 2\n\n').body!.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async flush() {
            after(async () => {
              await sleep(20);
              events.push('settled');
            });
          },
          transform(chunk, controller) {
            controller.enqueue(chunk);
          },
        }),
      );

      const reader = stream.getReader();
      while (!(await reader.read()).done) {
        // drain the stream so flush() runs
      }
      events.push('stream done');

      await flushScheduledWork();
      events.push('flushed');
    });

    expect(events).toEqual(['stream done', 'settled', 'flushed']);
  });

  it('is a no-op outside a scope', async () => {
    await expect(flushScheduledWork()).resolves.toBe(true);
  });

  it('does not capture unscoped work, so a long refresh never holds a step-boundary flush', async () => {
    let finished = false;

    await runWithScheduledWorkScope(async () => {
      afterUnscoped(async () => {
        await sleep(80);
        finished = true;
      });

      const startedAt = Date.now();
      // Settled: the scope has nothing pending, the unscoped work is the host's.
      await expect(flushScheduledWork({ timeoutMs: 10 })).resolves.toBe(true);
      expect(Date.now() - startedAt).toBeLessThan(60);
      expect(finished).toBe(false);
    });

    await sleep(100);
    expect(finished).toBe(true);
  });
});

describe('runAsLongWork', () => {
  const endless = <T>(work: () => T) => runWithRequestScope(new Request('http://127.0.0.1/'), work);

  it('starts at once what asks for it, although the request goes on', async () => {
    const done = Promise.withResolvers<void>();
    const nested = vi.fn(() => done.promise);
    const { running } = afterTaskStats();

    await endless(() =>
      runAsLongWork(() =>
        runWithScheduledWorkScope(async () => {
          afterUnscoped(() => after(nested), { startEarly: true });
          await sleep(5);

          // What it defers itself belongs to no step and to no request either.
          expect(nested).toHaveBeenCalledOnce();
          await expect(flushScheduledWork({ timeoutMs: 10 })).resolves.toBe(true);
          // The process waits for it before it ends.
          expect(afterTaskStats().running).toBe(running + 1);
        }),
      ),
    );
    done.resolve();
  });

  it('waits for what startEarlyAfter does first, also when that fails', async () => {
    const seen: string[] = [];
    const start = (name: string) => afterUnscoped(() => seen.push(name), { startEarly: true });

    await endless(() =>
      runAsLongWork(async () => {
        await startEarlyAfter(async () => {
          await startEarlyAfter(async () => start('first'));
          start('second');
          await sleep(5);
          seen.push('recorded');
        });
        await sleep(5);
        expect(seen).toEqual(['recorded', 'first', 'second']);

        const failed = startEarlyAfter(async () => {
          start('third');
          throw new Error('not recorded');
        });
        await expect(failed).rejects.toThrow('not recorded');
        await sleep(5);
        expect(seen.at(-1)).toBe('third');
      }),
    );
  });

  it('waits for the response everywhere else', async () => {
    const work = vi.fn();

    await endless(async () => {
      await runAsLongWork(async () => afterUnscoped(work));
      // The same request, after the long work and in a scope of something else.
      afterUnscoped(work, { startEarly: true });
      await runWithScheduledWorkScope(async () => afterUnscoped(work, { startEarly: true }));
      await startEarlyAfter(async () => afterUnscoped(work, { startEarly: true }));
      await sleep(5);
    });

    expect(work).not.toHaveBeenCalled();
  });
});

describe('holdUntilSettled', () => {
  it('leaves the promise alone where no host can hold it', async () => {
    const work = Promise.resolve('done');

    expect(() => holdUntilSettled(work)).not.toThrow();
    await expect(work).resolves.toBe('done');
  });

  it('does not turn a rejection into an unhandled one', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const work = Promise.reject(new Error('step failed'));
      holdUntilSettled(work);
      // The caller still sees the rejection.
      await expect(work).rejects.toThrow('step failed');
      await sleep(10);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
