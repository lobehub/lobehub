import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';

/** Route-preload id of the task detail segments (`/task/:id`, `/agent/:aid/task/:id`). */
export const TASK_DETAIL_PRELOAD_ID = 'task-detail';
export const MOBILE_TASK_DETAIL_PRELOAD_ID = 'mobile-task-detail';

/**
 * Download the task detail chunk ahead of opening a task (a hovered list row),
 * so the click renders the page instead of waiting on the lazy import.
 */
export const preloadTaskDetailRoute = (): Promise<void> =>
  preloadRegisteredRoute(__MOBILE__ ? MOBILE_TASK_DETAIL_PRELOAD_ID : TASK_DETAIL_PRELOAD_ID);
