import { expect, it, vi } from 'vitest';

import { startQueuePoll } from './cleanupSchedule';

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
    startQueuePoll(drain, warn);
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

it('continues a full queue without accelerating an idle queue and stops after one-time adoption', async () => {
  vi.useFakeTimers();
  try {
    const busy = vi.fn().mockResolvedValueOnce(true).mockResolvedValue('done');
    const idle = vi.fn().mockResolvedValue(false);
    const warn = vi.fn();
    startQueuePoll(busy, warn, 5000);
    startQueuePoll(idle, warn, 5000);
    await vi.advanceTimersByTimeAsync(250);
    expect(busy).toHaveBeenCalledTimes(2);
    expect(idle).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4750);
    expect(busy).toHaveBeenCalledTimes(2);
    expect(idle).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
