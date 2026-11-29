import { useCallback, useEffect, useRef } from 'react';

import { preloadTaskDetailRoute } from '@/spa/router/taskDetailPreload';
import { useTaskStore } from '@/store/task';

/**
 * How long the pointer rests on a task row before its detail is prefetched.
 * Sweeping the pointer across a list passes each row faster than this, so
 * only a row the user is about to open sends anything.
 */
export const TASK_HOVER_PREFETCH_DELAY = 100;

/**
 * Hover handlers for a task row: once the pointer rests on it, warm the task's
 * detail (into the replica, deduplicated against fresh data and reads in
 * flight) and the detail route's chunk, so opening it paints at once. Both
 * are best effort — a failure stays silent and the page reads again on open.
 */
export const useTaskHoverPrefetch = (taskId?: string | null) => {
  const prefetchTaskDetail = useTaskStore((s) => s.prefetchTaskDetail);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = useCallback(() => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const onMouseEnter = useCallback(() => {
    if (!taskId) return;
    cancel();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void prefetchTaskDetail(taskId).catch(() => {});
      void preloadTaskDetailRoute().catch(() => {});
    }, TASK_HOVER_PREFETCH_DELAY);
  }, [cancel, prefetchTaskDetail, taskId]);

  useEffect(() => cancel, [cancel]);

  // A press opens the task: from then on the detail page's own sync reads it,
  // and a prefetch firing after the click (the pointer still resting on a row
  // that stays mounted, e.g. in the task sidebar) would be a second request.
  return { onMouseEnter, onMouseLeave: cancel, onPointerDown: cancel };
};
