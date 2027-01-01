import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MANAGED_DISCONNECT_BUSY_RECHECK_MS,
  MANAGED_DISCONNECT_EXIT_MS,
  ManagedDisconnectWatchdog,
} from './managedDisconnectWatchdog';

describe('ManagedDisconnectWatchdog', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('exits after staying continuously disconnected while idle', async () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const watchdog = new ManagedDisconnectWatchdog({
      isBusy: () => false,
      onExit,
    });

    watchdog.markDisconnected();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS - 1000);
    expect(onExit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit.mock.calls[0][0]).toContain('180s');
  });

  it('cancels the countdown when the connection recovers before the deadline', async () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const watchdog = new ManagedDisconnectWatchdog({
      isBusy: () => false,
      onExit,
    });

    watchdog.markDisconnected();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS / 2);
    watchdog.markConnected();

    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS * 2);
    expect(onExit).not.toHaveBeenCalled();
  });

  it('defers exit while local work is active and exits once idle', async () => {
    vi.useFakeTimers();
    let busy = true;
    const onExit = vi.fn();
    const watchdog = new ManagedDisconnectWatchdog({
      isBusy: () => busy,
      onExit,
    });

    watchdog.markDisconnected();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS);
    expect(onExit).not.toHaveBeenCalled();

    busy = false;
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_BUSY_RECHECK_MS);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('does not reset the disconnect timer on repeated markDisconnected calls', async () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const watchdog = new ManagedDisconnectWatchdog({
      isBusy: () => false,
      onExit,
    });

    watchdog.markDisconnected();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS / 2);
    watchdog.markDisconnected();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS / 2);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('does not fire after stop()', async () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    const watchdog = new ManagedDisconnectWatchdog({
      isBusy: () => false,
      onExit,
    });

    watchdog.markDisconnected();
    watchdog.stop();
    await vi.advanceTimersByTimeAsync(MANAGED_DISCONNECT_EXIT_MS * 2);
    expect(onExit).not.toHaveBeenCalled();
  });
});
