import type { LoaderFunctionArgs } from 'react-router';

/**
 * Route-table entry for the task detail's pre-paint hydrate. The route tables
 * sit in the entry chunk's static graph; resolving the real loader on first
 * use keeps the task store in the task routes' lazy chunks.
 */
export const taskDetailLoader = (args: LoaderFunctionArgs) =>
  import('@/routes/(main)/task/[taskId]/taskDetailLoader').then((module) =>
    module.taskDetailLoader(args),
  );
