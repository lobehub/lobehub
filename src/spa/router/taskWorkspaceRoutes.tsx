import type { RouteObject } from 'react-router';

import { goalDetailRouteMeta, goalsRouteMeta } from '@/features/AgentGoals/routeMeta';
import { taskRouteMeta, tasksRouteMeta } from '@/features/AgentTasks/routeMeta';
import { taskDetailLoader } from '@/spa/router/taskDetailLoader';
import { TASK_DETAIL_PRELOAD_ID } from '@/spa/router/taskDetailPreload';
import { taskListLoader } from '@/spa/router/taskListLoader';
import { dynamicElement, ErrorBoundary } from '@/utils/router';

interface TaskWorkspaceOptions {
  /** Route-preload id the task detail registers under; hovering a task row warms it. */
  detailPreloadId: string;
  /** Debug-name prefix of the lazy segments (`Desktop`, `Mobile`). */
  label: string;
  /** Route-preload task the task list warms (each platform has its own list). */
  preloadId: string;
}

/**
 * The cross-agent task workspace: `/tasks` and `/goals`, and the bare
 * `/task/:taskId` and `/goal/:goalId` details they open. Desktop mounts it
 * under the workspace layout in `desktopRouter.shared.tsx`; mobile mounts the
 * same tree from `mobileWorkspaceRoutes.tsx`.
 */
export const createTaskWorkspaceChildren = ({
  detailPreloadId,
  label,
  preloadId,
}: TaskWorkspaceOptions): RouteObject[] => [
  {
    children: [
      {
        element: dynamicElement(() => import('@/routes/(main)/tasks'), `${label} > Tasks`, {
          preloadId,
        }),
        handle: { meta: tasksRouteMeta },
        index: true,
        loader: taskListLoader,
      },
    ],
    errorElement: <ErrorBoundary resetPath=".." />,
    path: 'tasks',
  },
  {
    children: [
      {
        element: dynamicElement(() => import('@/routes/(main)/goals'), `${label} > Goals`),
        handle: { meta: goalsRouteMeta },
        index: true,
      },
    ],
    errorElement: <ErrorBoundary resetPath=".." />,
    path: 'goals',
  },
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/task/[taskId]'),
          `${label} > Task Detail`,
          { preloadId: detailPreloadId },
        ),
        handle: { meta: taskRouteMeta },
        loader: taskDetailLoader,
        // Optional readable title tail — see the agent-scoped `task/:taskId/:slug?`
        // route in `desktopRouter.shared.tsx`.
        path: ':taskId/:slug?',
      },
    ],
    errorElement: <ErrorBoundary resetPath="../tasks" />,
    path: 'task',
  },
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/goal/[goalId]'),
          `${label} > Goal Detail`,
        ),
        handle: { meta: goalDetailRouteMeta },
        path: ':goalId',
      },
    ],
    errorElement: <ErrorBoundary resetPath="../goals" />,
    path: 'goal',
  },
];

export const taskWorkspaceChildren = createTaskWorkspaceChildren({
  detailPreloadId: TASK_DETAIL_PRELOAD_ID,
  label: 'Desktop',
  preloadId: 'tasks',
});
