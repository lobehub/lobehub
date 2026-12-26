import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScreenLockGuard, type ScreenLockSystem } from '../screenLock';

const RETURN_KEY = 36;

const createSystem = (locked: boolean) => {
  const state = { asleep: false, locked };
  const typed: string[] = [];
  const system = {
    declareUserActivity: vi.fn(),
    isDisplayAsleep: vi.fn(() => state.asleep),
    isLocked: vi.fn(() => state.locked),
    lock: vi.fn(() => {
      state.locked = true;
    }),
    tapKey: vi.fn(),
    typeText: vi.fn((text: string) => typed.push(text)),
  } satisfies ScreenLockSystem;
  return { state, system, typed };
};

describe('ScreenLockGuard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([false, true])(
    'waits for the sleeping display before capture (locked=%s)',
    async (locked) => {
      const { state, system } = createSystem(locked);
      state.asleep = true;
      const guard = new ScreenLockGuard(system, vi.fn());
      const capture = vi.fn();
      const ready = guard.wakeForCapture(new AbortController().signal).then(capture);

      await vi.advanceTimersByTimeAsync(500);
      expect(system.declareUserActivity).toHaveBeenCalledOnce();
      expect(capture).not.toHaveBeenCalled();
      state.asleep = false;
      await vi.advanceTimersByTimeAsync(500);
      await ready;
      expect(capture).toHaveBeenCalledOnce();
      expect(system.tapKey).not.toHaveBeenCalled();
    },
  );

  it('does not declare activity for an awake display', async () => {
    const { system } = createSystem(false);
    await new ScreenLockGuard(system, vi.fn()).wakeForCapture(new AbortController().signal);
    expect(system.declareUserActivity).not.toHaveBeenCalled();
  });

  it('abandons a pending wake when another source is selected', async () => {
    const { state, system } = createSystem(false);
    state.asleep = true;
    const selection = new AbortController();
    const ready = new ScreenLockGuard(system, vi.fn()).wakeForCapture(selection.signal);
    selection.abort();
    const cancelled = expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(500);
    await cancelled;
  });

  it('tells the viewer when the Mac locks and wakes it to its password field', async () => {
    const { state, system } = createSystem(false);
    const send = vi.fn();
    const guard = new ScreenLockGuard(system, send);
    guard.watch();
    expect(send).toHaveBeenLastCalledWith({ locked: false, type: 'screen-lock' });
    expect(system.declareUserActivity).not.toHaveBeenCalled();

    state.locked = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenLastCalledWith({ locked: true, type: 'screen-lock' });
    expect(system.declareUserActivity).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(2);
    guard.close();
  });

  it('types the password one character at a time after waking the Mac, then presses Return', async () => {
    const { state, system, typed } = createSystem(true);
    system.tapKey.mockImplementation(() => {
      state.locked = false;
    });
    const send = vi.fn();
    const guard = new ScreenLockGuard(system, send);

    const done = guard.unlock('pä中');
    expect(system.typeText).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await done;

    expect(system.declareUserActivity).toHaveBeenCalled();
    expect(typed).toEqual(['p', 'ä', '中']);
    expect(system.tapKey).toHaveBeenCalledWith(RETURN_KEY);
    expect(send).toHaveBeenCalledWith({ locked: false, type: 'screen-lock' });
    expect(send).toHaveBeenLastCalledWith({ outcome: 'unlocked', type: 'unlock-result' });
  });

  it('locks the Mac again when the session ends, only if it unlocked it', async () => {
    const { state, system } = createSystem(true);
    system.tapKey.mockImplementation(() => {
      state.locked = false;
    });
    const guard = new ScreenLockGuard(system, vi.fn());
    const done = guard.unlock('secret');
    await vi.runAllTimersAsync();
    await done;

    guard.close();
    expect(system.lock).toHaveBeenCalledTimes(1);

    const untouched = createSystem(false).system;
    new ScreenLockGuard(untouched, vi.fn()).close();
    expect(untouched.lock).not.toHaveBeenCalled();
  });

  it('leaves the Mac alone at the end once it was locked and unlocked again by someone else', async () => {
    const { state, system } = createSystem(true);
    system.tapKey.mockImplementation(() => {
      state.locked = false;
    });
    const guard = new ScreenLockGuard(system, vi.fn());
    guard.watch();
    const done = guard.unlock('secret');
    await vi.advanceTimersByTimeAsync(5000);
    await done;

    state.locked = true;
    await vi.advanceTimersByTimeAsync(1000);
    state.locked = false;
    await vi.advanceTimersByTimeAsync(1000);
    guard.close();
    expect(system.lock).not.toHaveBeenCalled();
  });

  it('reports a password that leaves the Mac locked, and does not lock it at the end', async () => {
    const { system } = createSystem(true);
    const send = vi.fn();
    const guard = new ScreenLockGuard(system, send);
    const done = guard.unlock('wrong');
    await vi.runAllTimersAsync();
    await done;

    expect(send).toHaveBeenLastCalledWith({ outcome: 'still_locked', type: 'unlock-result' });
    guard.close();
    expect(system.lock).not.toHaveBeenCalled();
  });

  it('types nothing into a Mac that is not locked', async () => {
    const { system } = createSystem(false);
    const send = vi.fn();
    const guard = new ScreenLockGuard(system, send);
    await guard.unlock('secret');
    expect(system.typeText).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith({ outcome: 'unlocked', type: 'unlock-result' });
  });

  it('ignores a second password while one is being typed', async () => {
    const { system, typed } = createSystem(true);
    const guard = new ScreenLockGuard(system, vi.fn());
    const first = guard.unlock('ab');
    const second = guard.unlock('cd');
    await vi.runAllTimersAsync();
    await Promise.all([first, second]);
    expect(typed).toEqual(['a', 'b']);
  });
});
