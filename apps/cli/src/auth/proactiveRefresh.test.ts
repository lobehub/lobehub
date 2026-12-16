import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleProactiveRefresh } from './proactiveRefresh';

const makeJwt = (expSec: number) =>
  [
    'eyJhbGciOiJIUzI1NiJ9',
    Buffer.from(JSON.stringify({ exp: expSec })).toString('base64url'),
    'sig',
  ].join('.');

describe('scheduleProactiveRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null for non-jwt tokens or tokens without exp', () => {
    const refresh = vi.fn(async () => 'new-token');
    expect(scheduleProactiveRefresh('api-key', 'apiKey', refresh, vi.fn(), vi.fn())).toBeNull();
    expect(scheduleProactiveRefresh('not-a-jwt', 'jwt', refresh, vi.fn(), vi.fn())).toBeNull();
  });

  it('reschedules with bounded exponential backoff on transient failures and stops at exp', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // 2h lifetime -> proactive refresh fires at 1h (3600s before exp)
    const token = makeJwt(nowSec + 7200);
    const refresh = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined) // initial attempt fails
      .mockRejectedValueOnce(new Error('network')) // +30s retry throws
      .mockResolvedValueOnce(undefined) // +60s retry returns undefined
      .mockResolvedValueOnce(makeJwt(nowSec + 14_400)); // +120s retry succeeds

    const info = vi.fn();
    const error = vi.fn();

    const cancel = scheduleProactiveRefresh(token, 'jwt', refresh, info, error);
    expect(cancel).not.toBeNull();

    // Initial refresh fires at 1h
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    // 1st retry at +30s
    await vi.advanceTimersByTimeAsync(29_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);

    // 2nd retry at +60s
    await vi.advanceTimersByTimeAsync(59_999);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(3);

    // 3rd retry at +120s succeeds
    await vi.advanceTimersByTimeAsync(119_999);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(4);
    expect(info).toHaveBeenCalledWith('Proactively refreshed token.');

    // No further retries after success
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refresh).toHaveBeenCalledTimes(4);

    cancel?.();
  });

  it('caps retry backoff at 5 minutes and never retries past exp', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    // 20m lifetime -> buffer is half-life (10m), so initial refresh fires at 10m with 10m left
    const token = makeJwt(nowSec + 20 * 60);
    const refresh = vi.fn(async () => undefined);
    const cancel = scheduleProactiveRefresh(token, 'jwt', refresh, vi.fn(), vi.fn());

    // Initial fire at 10m
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    // Retries: +30s, +60s, +120s, +240s, +150s (clamped to remaining time until exp) = 600s total
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(refresh).toHaveBeenCalledTimes(5);
    // Only 150s left until exp (< 300s cap), so final retry fires at exp and then stops
    await vi.advanceTimersByTimeAsync(150_000);
    expect(refresh).toHaveBeenCalledTimes(6);

    // Past exp: no more retries
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(refresh).toHaveBeenCalledTimes(6);

    cancel?.();
  });

  it('cancels pending retries and supports cancellation on already-expired tokens', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expiredToken = makeJwt(nowSec - 10);
    const refresh = vi.fn(async () => 'refreshed');

    const cancelExpired = scheduleProactiveRefresh(expiredToken, 'jwt', refresh, vi.fn(), vi.fn());
    expect(cancelExpired).not.toBeNull();
    cancelExpired!();

    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();

    // Also cancels in-flight retry backoff on a live token
    const liveToken = makeJwt(nowSec + 7200);
    const failingRefresh = vi.fn(async () => undefined);
    const cancelLive = scheduleProactiveRefresh(liveToken, 'jwt', failingRefresh, vi.fn(), vi.fn());

    await vi.advanceTimersByTimeAsync(3600_000);
    expect(failingRefresh).toHaveBeenCalledTimes(1);

    cancelLive!();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(failingRefresh).toHaveBeenCalledTimes(1);
  });
});
