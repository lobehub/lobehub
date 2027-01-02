import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePendingPick } from './usePendingPick';

describe('usePendingPick', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (current = 'normal') => {
    const onPick = vi.fn();
    const hook = renderHook(({ value }) => usePendingPick(value, onPick, 300), {
      initialProps: { value: current },
    });
    return { hook, onPick };
  };

  it('shows every tap at once and saves only the last one', () => {
    const { hook, onPick } = setup();

    act(() => hook.result.current.pick('fast'));
    expect(hook.result.current.value).toBe('fast');
    act(() => hook.result.current.pick('normal'));
    act(() => hook.result.current.pick('fast'));
    act(() => vi.advanceTimersByTime(300));

    expect(onPick.mock.calls).toEqual([['fast']]);
    expect(hook.result.current.value).toBe('fast');
  });

  it('is not pulled back by the echo of an older save', () => {
    const { hook, onPick } = setup();

    act(() => hook.result.current.pick('fast'));
    act(() => vi.advanceTimersByTime(300));
    // Tapped back to Normal before Fast was saved: the host still says Normal,
    // yet Fast is on its way, so Normal must be written too.
    act(() => hook.result.current.pick('normal'));
    act(() => vi.advanceTimersByTime(300));
    expect(onPick.mock.calls).toEqual([['fast'], ['normal']]);

    // The Fast save lands after the Normal one was sent.
    hook.rerender({ value: 'fast' });
    expect(hook.result.current.value).toBe('normal');
    hook.rerender({ value: 'normal' });
    expect(hook.result.current.value).toBe('normal');
  });

  it('writes nothing when taps end where the host already is', () => {
    const { hook, onPick } = setup();

    act(() => hook.result.current.pick('fast'));
    act(() => hook.result.current.pick('normal'));
    act(() => vi.advanceTimersByTime(300));

    expect(onPick).not.toHaveBeenCalled();
    expect(hook.result.current.value).toBe('normal');
  });

  it('falls back to the host value when a save never comes back', () => {
    const { hook } = setup();

    act(() => hook.result.current.pick('fast'));
    act(() => vi.advanceTimersByTime(300));
    act(() => vi.advanceTimersByTime(4000));

    expect(hook.result.current.value).toBe('normal');
  });
});
