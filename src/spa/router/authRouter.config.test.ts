import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { INITIAL_AUTH_PRELOAD_TIMEOUT_MS, scheduleInitialAuthRender } from './authRouter.config';

describe('scheduleInitialAuthRender', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders synchronously when no route preload promise is returned', () => {
    const render = vi.fn();

    scheduleInitialAuthRender(render, undefined);

    expect(render).toHaveBeenCalledTimes(1);
  });

  it('renders immediately once preload resolves before the timeout and cancels the timer', async () => {
    let resolvePreload!: () => void;
    const preload = new Promise<void>((resolve) => {
      resolvePreload = resolve;
    });
    const render = vi.fn();

    scheduleInitialAuthRender(render, preload);
    expect(render).not.toHaveBeenCalled();

    vi.advanceTimersByTime(INITIAL_AUTH_PRELOAD_TIMEOUT_MS - 50);
    expect(render).not.toHaveBeenCalled();

    resolvePreload();
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(INITIAL_AUTH_PRELOAD_TIMEOUT_MS * 2);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('falls back to rendering the auth shell once the preload timeout expires on slow networks', async () => {
    let resolvePreload!: () => void;
    const preload = new Promise<void>((resolve) => {
      resolvePreload = resolve;
    });
    const render = vi.fn();

    scheduleInitialAuthRender(render, preload);
    expect(render).not.toHaveBeenCalled();

    vi.advanceTimersByTime(INITIAL_AUTH_PRELOAD_TIMEOUT_MS);
    expect(render).toHaveBeenCalledTimes(1);

    resolvePreload();
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('still renders once when preload rejects before the timeout', async () => {
    let rejectPreload!: (error: Error) => void;
    const preload = new Promise<void>((_, reject) => {
      rejectPreload = reject;
    });
    const render = vi.fn();

    scheduleInitialAuthRender(render, preload);
    rejectPreload(new Error('chunk failed'));
    await Promise.resolve();
    await Promise.resolve();

    expect(render).toHaveBeenCalledTimes(1);
  });
});
