import { expect, it, vi } from 'vitest';

import { startCleanupPoll } from './cleanupSchedule';

it('keeps one batch in flight, continues a backlog, and backs off on idle or failure', async () => {
  vi.useFakeTimers();
  try {
    const pending = Promise.withResolvers<boolean>(),
      warn = vi.fn();
    const drain = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('database'))
      .mockResolvedValue(false);
    startCleanupPoll(drain, warn);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(drain).toHaveBeenCalledTimes(1);
    pending.resolve(true);
    await vi.advanceTimersByTimeAsync(249);
    expect(drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(drain).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(drain).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(drain).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(drain).toHaveBeenCalledTimes(4);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
