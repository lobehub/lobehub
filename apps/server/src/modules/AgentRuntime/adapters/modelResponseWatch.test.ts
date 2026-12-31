import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getModelResponseLimits,
  isDocumentRequest,
  isProviderResponseTimeoutError,
  watchModelResponse,
} from './modelResponseWatch';

const limits = { firstChunkMs: 1000, idleMs: 500, slowAfterMs: 10_000 };

const start = (overrides: Partial<Parameters<typeof watchModelResponse>[0]> = {}) =>
  watchModelResponse({
    isDocument: () => false,
    limits,
    outputSize: () => 1_000_000,
    provider: 'nvidia',
    ...overrides,
  });

describe('watchModelResponse', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('stops a call that gets no response', () => {
    const watch = start();

    vi.advanceTimersByTime(999);
    expect(watch.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);

    expect(watch.signal.reason).toBe(watch.error);
    expect(isProviderResponseTimeoutError(watch.error)).toBe(true);
    expect(watch.error).toMatchObject({
      error: { elapsedMs: 1000, stage: 'first_chunk', timeoutMs: 1000 },
      provider: 'nvidia',
    });
  });

  it('stops a stream that falls silent', () => {
    const watch = start();

    vi.advanceTimersByTime(900);
    watch.heard();
    vi.advanceTimersByTime(400);
    watch.heard();
    vi.advanceTimersByTime(499);
    expect(watch.error).toBeUndefined();
    vi.advanceTimersByTime(1);

    expect(watch.error?.error).toMatchObject({
      elapsedMs: 1800,
      stage: 'stream_idle',
      timeoutMs: 500,
    });
  });

  it.each([
    ['shorter', { firstChunkMs: 1000, idleMs: 500 }],
    ['longer', { firstChunkMs: 500, idleMs: 1000 }],
  ])('changes to a %s limit as soon as anything arrives', (_, change) => {
    const watch = start({ limits: { ...limits, ...change } });

    vi.advanceTimersByTime(10);
    watch.heard();
    vi.advanceTimersByTime(change.idleMs - 1);
    expect(watch.error).toBeUndefined();
    vi.advanceTimersByTime(1);

    expect(watch.error?.error).toMatchObject({
      elapsedMs: change.idleMs + 10,
      stage: 'stream_idle',
      timeoutMs: change.idleMs,
    });
  });

  it('does not set a timer for everything that arrives', () => {
    const watch = start();
    const timers = vi.spyOn(globalThis, 'setTimeout');

    // 2 seconds of it, which is 4 times the limit.
    for (let ms = 0; ms < 2000; ms++) {
      for (let line = 0; line < 100; line++) watch.heard();
      vi.advanceTimersByTime(1);
    }
    expect(watch.error).toBeUndefined();
    expect(timers.mock.calls.length).toBeLessThanOrEqual(6);

    // The last of it came at 1999 ms.
    vi.advanceTimersByTime(498);
    expect(watch.error).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(watch.error?.error).toMatchObject({ elapsedMs: 2499, stage: 'stream_idle' });
    timers.mockRestore();
  });

  it('stops a stream that is alive but brings next to nothing', () => {
    const watch = start({ outputSize: () => 9 });
    const alive = setInterval(watch.heard, 100);

    vi.advanceTimersByTime(10_000);
    clearInterval(alive);

    expect(watch.error?.error).toMatchObject({ elapsedMs: 10_000, stage: 'too_slow' });
  });

  it('lets a long answer go on, and looks at its speed again', () => {
    let size = 20;
    const watch = start({ outputSize: () => size });
    const alive = setInterval(watch.heard, 100);

    vi.advanceTimersByTime(10_000);
    size = 100;
    vi.advanceTimersByTime(60_000);
    expect(watch.error).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    clearInterval(alive);

    expect(watch.error?.error).toMatchObject({ elapsedMs: 130_000, stage: 'too_slow' });
  });

  it('gives a request for one document the long limit only', () => {
    const watch = start({ isDocument: () => true, outputSize: () => 0 });

    vi.advanceTimersByTime(9999);
    expect(watch.error).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(watch.error?.error.stage).toBe('too_slow');
  });

  it('stays quiet once disposed, or when something else has stopped the call', () => {
    const done = start();
    done.dispose();
    done.heard();
    const stopped = start({ stopped: AbortSignal.abort() });

    vi.advanceTimersByTime(100_000);

    expect(done.signal.aborted).toBe(false);
    expect(stopped.error).toBeUndefined();
  });

  it('turns a limit off with 0', () => {
    const watch = start({ limits: { firstChunkMs: 0, idleMs: 0, slowAfterMs: 0 } });
    watch.heard();
    vi.advanceTimersByTime(3_600_000);
    expect(watch.error).toBeUndefined();
  });

  it('reads the limits of the deployment and ignores unusable ones', () => {
    vi.stubEnv('MODEL_FIRST_CHUNK_TIMEOUT', '90000');
    vi.stubEnv('MODEL_STREAM_IDLE_TIMEOUT', 'soon');
    vi.stubEnv('MODEL_SLOW_RESPONSE_TIMEOUT', '0');

    expect(getModelResponseLimits()).toEqual({
      firstChunkMs: 90_000,
      idleMs: 300_000,
      slowAfterMs: 0,
    });
  });

  it('knows a request without a stream', () => {
    const sent = (stream: boolean) =>
      ({ providerRequest: { apiMode: 'chat', payload: { stream }, sentAt: 0 } }) as const;

    expect(isDocumentRequest({ model: 'gpt-6', stream: true })).toBe(false);
    expect(isDocumentRequest({ model: 'gpt-6', stream: true }, sent(true))).toBe(false);
    expect(isDocumentRequest({ model: 'gpt-6', stream: false })).toBe(true);
    expect(isDocumentRequest({ model: 'o1-pro', stream: true })).toBe(true);
    expect(isDocumentRequest({ model: 'gpt-6', stream: true }, sent(false))).toBe(true);
  });
});
