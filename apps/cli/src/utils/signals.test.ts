import { describe, expect, it } from 'vitest';

import { runWithSignalAbort } from './signals';

describe('runWithSignalAbort', () => {
  it('returns the resolved value and removes signal listeners on normal completion', async () => {
    const beforeInt = process.listenerCount('SIGINT');
    const beforeTerm = process.listenerCount('SIGTERM');

    const result = await runWithSignalAbort(async (signal) => {
      expect(signal.aborted).toBe(false);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
      expect(process.listenerCount('SIGTERM')).toBe(beforeTerm + 1);
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
  });

  it('aborts the signal with the signal name on SIGTERM and cleans up all listeners', async () => {
    const beforeInt = process.listenerCount('SIGINT');
    const beforeTerm = process.listenerCount('SIGTERM');

    let observedReason: unknown;

    await runWithSignalAbort(async (signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            observedReason = signal.reason;
            resolve();
          },
          { once: true },
        );
        process.emit('SIGTERM');
      });
      expect(signal.aborted).toBe(true);
    });

    expect(observedReason).toBe('SIGTERM');
    expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
  });

  it('aborts the signal on SIGINT', async () => {
    let observedReason: unknown;

    await runWithSignalAbort(async (signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            observedReason = signal.reason;
            resolve();
          },
          { once: true },
        );
        process.emit('SIGINT');
      });
    });

    expect(observedReason).toBe('SIGINT');
  });

  it('removes listeners even when the callback rejects', async () => {
    const beforeInt = process.listenerCount('SIGINT');
    const beforeTerm = process.listenerCount('SIGTERM');

    await expect(
      runWithSignalAbort(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
  });

  it('supports custom signal lists', async () => {
    const beforeInt = process.listenerCount('SIGINT');
    const beforeHup = process.listenerCount('SIGHUP');

    let observedReason: unknown;

    await runWithSignalAbort(
      async (signal) => {
        expect(process.listenerCount('SIGINT')).toBe(beforeInt);
        expect(process.listenerCount('SIGHUP')).toBe(beforeHup + 1);

        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              observedReason = signal.reason;
              resolve();
            },
            { once: true },
          );
          process.emit('SIGHUP');
        });
      },
      ['SIGHUP'],
    );

    expect(observedReason).toBe('SIGHUP');
    expect(process.listenerCount('SIGHUP')).toBe(beforeHup);
  });
});
