/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RealtimeModule from '@/libs/realtime';
import { RUN_LIVE_REFRESH_MS } from '@/libs/realtime';

import { RUNNING_TASK_REFRESH_MS, useTaskFavoritesRefresh } from './useTaskFavoritesRefresh';

const state = vi.hoisted(() => ({
  activeTaskId: undefined as string | undefined,
  favoriteTaskIds: new Set<string>(),
  list: [] as { status?: string; type: string }[],
  refreshFavorites: vi.fn(async () => {}),
  runHandler: undefined as (() => unknown) | undefined,
  runTopics: [] as unknown[],
  status: 'off' as 'connecting' | 'live' | 'off',
}));

vi.mock('@/libs/realtime', async (importOriginal) => ({
  ...(await importOriginal<typeof RealtimeModule>()),
  useRealtimeTopics: (topics: unknown[], handler: () => unknown) => {
    state.runTopics = topics;
    state.runHandler = topics.length > 0 ? handler : undefined;
  },
  useRealtimeTopicsStatus: () => state.status,
}));

vi.mock('@/store/task', () => ({
  useTaskStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/task/selectors', () => ({
  taskDetailSelectors: { activeTaskDatabaseId: () => state.activeTaskId },
}));
vi.mock('@/store/home', () => {
  const useHomeStore = (selector: (s: unknown) => unknown) =>
    selector({ refreshFavorites: state.refreshFavorites });
  useHomeStore.getState = () => ({});
  return { useHomeStore };
});
vi.mock('@/store/home/selectors', () => ({
  favoriteSelectors: {
    favoriteList: () => state.list,
    isFavorite: (_type: string, id: string) => () => state.favoriteTaskIds.has(id),
  },
}));

describe('useTaskFavoritesRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.activeTaskId = undefined;
    state.favoriteTaskIds = new Set(['task_fav']);
    state.list = [{ status: 'paused', type: 'task' }];
    state.refreshFavorites.mockClear();
    state.status = 'off';
    state.runTopics = [];
    state.runHandler = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes the favorites when a favorited task page closes', () => {
    state.activeTaskId = 'task_fav';
    const { rerender } = renderHook(() => useTaskFavoritesRefresh());
    expect(state.refreshFavorites).not.toHaveBeenCalled();

    state.activeTaskId = undefined;
    rerender();

    expect(state.refreshFavorites).toHaveBeenCalledTimes(1);
  });

  it('leaves the favorites alone for a task that is not favorited', () => {
    state.activeTaskId = 'task_other';
    const { rerender } = renderHook(() => useTaskFavoritesRefresh());

    state.activeTaskId = undefined;
    rerender();

    expect(state.refreshFavorites).not.toHaveBeenCalled();
  });

  it('polls only while a favorited task is running', () => {
    const { rerender } = renderHook(() => useTaskFavoritesRefresh());
    vi.advanceTimersByTime(RUNNING_TASK_REFRESH_MS * 2);
    expect(state.refreshFavorites).not.toHaveBeenCalled();

    state.list = [{ status: 'running', type: 'task' }];
    rerender();
    vi.advanceTimersByTime(RUNNING_TASK_REFRESH_MS * 2);
    expect(state.refreshFavorites).toHaveBeenCalledTimes(2);

    state.list = [{ status: 'completed', type: 'task' }];
    rerender();
    vi.advanceTimersByTime(RUNNING_TASK_REFRESH_MS * 2);
    expect(state.refreshFavorites).toHaveBeenCalledTimes(2);
  });

  it('refreshes on a task or run notice while a favorited task exists', () => {
    state.list = [{ status: 'running', type: 'task' }];
    renderHook(() => useTaskFavoritesRefresh());
    expect(state.runTopics).toEqual([{ kind: 'user', topic: 'tasks' }, { kind: 'operation' }]);
    state.runHandler?.();
    expect(state.refreshFavorites).toHaveBeenCalledTimes(1);
  });

  it('keeps listening for task notices but not run notices once the task settles', () => {
    state.list = [{ status: 'completed', type: 'task' }];
    renderHook(() => useTaskFavoritesRefresh());
    expect(state.runTopics).toEqual([{ kind: 'user', topic: 'tasks' }]);
  });

  it('does not listen for runs when no task is favorited', () => {
    state.list = [{ type: 'page' }];
    renderHook(() => useTaskFavoritesRefresh());
    expect(state.runTopics).toEqual([]);
    expect(state.runHandler).toBeUndefined();
  });

  it('relaxes the running poll while push is live: status changes are announced', () => {
    state.list = [{ status: 'running', type: 'task' }];
    state.status = 'live';
    renderHook(() => useTaskFavoritesRefresh());
    vi.advanceTimersByTime(RUNNING_TASK_REFRESH_MS);
    expect(state.refreshFavorites).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RUN_LIVE_REFRESH_MS - RUNNING_TASK_REFRESH_MS);
    expect(state.refreshFavorites).toHaveBeenCalledTimes(1);
    expect(RUNNING_TASK_REFRESH_MS).toBeLessThan(RUN_LIVE_REFRESH_MS);
  });
});
