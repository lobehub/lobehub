import { REALTIME_USER_TOPICS } from '@lobechat/const';
import type { FavoriteItem } from '@lobechat/types';
import { useEffect, useRef } from 'react';

import {
  liveRefreshInterval,
  type RealtimeTopic,
  RUN_LIVE_REFRESH_MS,
  useRealtimeTopics,
  useRealtimeTopicsStatus,
} from '@/libs/realtime';
import { useHomeStore } from '@/store/home';
import { favoriteSelectors } from '@/store/home/selectors';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';

/** How often favorites are re-read while a favorited task runs, until push is live. */
export const RUNNING_TASK_REFRESH_MS = 30_000;

const TASKS_TOPIC: RealtimeTopic = { kind: 'user', topic: REALTIME_USER_TOPICS.tasks };
const RUN_TOPIC: RealtimeTopic = { kind: 'operation' };

const hasRunningTask = (items?: FavoriteItem[]) =>
  items?.some((item) => item.type === 'task' && item.status === 'running') ?? false;

const hasTaskFavorite = (items?: FavoriteItem[]) =>
  items?.some((item) => item.type === 'task') ?? false;

const refresh = (refreshFavorites: () => Promise<void>) => {
  refreshFavorites().catch((error) => {
    console.error('[favorite] failed to refresh task statuses', error);
  });
};

export const useTaskFavoritesRefresh = () => {
  const activeTaskId = useTaskStore(taskDetailSelectors.activeTaskDatabaseId);
  const refreshFavorites = useHomeStore((s) => s.refreshFavorites);
  const favoriteList = useHomeStore((s) => favoriteSelectors.favoriteList(s));
  const running = hasRunningTask(favoriteList);
  const previous = useRef(activeTaskId);

  const topics: RealtimeTopic[] = [];
  if (hasTaskFavorite(favoriteList)) topics.push(TASKS_TOPIC);
  if (running) topics.push(RUN_TOPIC);
  const status = useRealtimeTopicsStatus(topics);
  useRealtimeTopics(topics, () => refreshFavorites().catch(() => undefined));
  const interval = liveRefreshInterval(status, RUNNING_TASK_REFRESH_MS, RUN_LIVE_REFRESH_MS);

  useEffect(() => {
    const left = previous.current;
    previous.current = activeTaskId;
    if (!left || left === activeTaskId) return;
    if (!favoriteSelectors.isFavorite('task', left)(useHomeStore.getState())) return;

    refresh(refreshFavorites);
  }, [activeTaskId, refreshFavorites]);

  useEffect(() => {
    if (!running || interval <= 0) return;

    const timer = setInterval(() => {
      // A hidden tab refetches on focus anyway.
      if (document.visibilityState === 'visible') refresh(refreshFavorites);
    }, interval);

    return () => clearInterval(timer);
  }, [interval, refreshFavorites, running]);
};
