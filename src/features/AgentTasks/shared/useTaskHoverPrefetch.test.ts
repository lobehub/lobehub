/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TASK_HOVER_PREFETCH_DELAY, useTaskHoverPrefetch } from './useTaskHoverPrefetch';

const mocks = vi.hoisted(() => ({
  prefetchTaskDetail: vi.fn(),
  preloadTaskDetailRoute: vi.fn(),
}));

vi.mock('@/store/task', () => ({
  useTaskStore: (selector: (state: unknown) => unknown) =>
    selector({ prefetchTaskDetail: mocks.prefetchTaskDetail }),
}));
vi.mock('@/spa/router/taskDetailPreload', () => ({
  preloadTaskDetailRoute: mocks.preloadTaskDetailRoute,
}));

describe('useTaskHoverPrefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.prefetchTaskDetail.mockResolvedValue(undefined);
    mocks.preloadTaskDetailRoute.mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('prefetches the detail and the route chunk once the pointer rests on the row', () => {
    const { result } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => result.current.onMouseEnter());
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY - 1);
    expect(mocks.prefetchTaskDetail).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(mocks.prefetchTaskDetail).toHaveBeenCalledTimes(1);
    expect(mocks.prefetchTaskDetail).toHaveBeenCalledWith('task_1');
    expect(mocks.preloadTaskDetailRoute).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the pointer only sweeps across the row', () => {
    const { result } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => result.current.onMouseEnter());
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY / 2);
    act(() => result.current.onMouseLeave());
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY * 2);

    expect(mocks.prefetchTaskDetail).not.toHaveBeenCalled();
    expect(mocks.preloadTaskDetailRoute).not.toHaveBeenCalled();
  });

  it('schedules one prefetch per hover, however often the enter event repeats', () => {
    const { result } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => {
      result.current.onMouseEnter();
      result.current.onMouseEnter();
    });
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY);

    expect(mocks.prefetchTaskDetail).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending prefetch when the row is pressed to open it', () => {
    // The page opened by the click reads the detail itself; a timer firing
    // after the click (pointer still on a row that stays mounted) would send
    // a duplicate request.
    const { result } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => result.current.onMouseEnter());
    vi.advanceTimersByTime(20);
    act(() => result.current.onPointerDown());
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY * 2);

    expect(mocks.prefetchTaskDetail).not.toHaveBeenCalled();
  });

  it('cancels a pending prefetch on unmount', () => {
    const { result, unmount } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => result.current.onMouseEnter());
    unmount();
    vi.advanceTimersByTime(TASK_HOVER_PREFETCH_DELAY);

    expect(mocks.prefetchTaskDetail).not.toHaveBeenCalled();
  });

  it('swallows a failed prefetch', async () => {
    mocks.prefetchTaskDetail.mockRejectedValue(new Error('offline'));
    mocks.preloadTaskDetailRoute.mockRejectedValue(new Error('chunk'));
    const { result } = renderHook(() => useTaskHoverPrefetch('task_1'));

    act(() => result.current.onMouseEnter());
    await vi.advanceTimersByTimeAsync(TASK_HOVER_PREFETCH_DELAY);

    expect(mocks.prefetchTaskDetail).toHaveBeenCalledTimes(1);
  });
});
