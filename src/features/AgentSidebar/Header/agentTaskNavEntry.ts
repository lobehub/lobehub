/**
 * Which agent sidebar entry owns the current route: "Tasks and goals" or
 * "Scheduled tasks". Scheduled tasks stay a collection of the tasks route
 * (`/tasks?collection=scheduled`) so existing links keep resolving. Task and
 * goal details stay under "Tasks and goals".
 */
export const resolveAgentTaskNavEntry = ({
  pathname,
  search,
}: {
  pathname: string;
  search: string;
}): 'goalsAndTasks' | 'scheduled' | undefined => {
  if (pathname.endsWith('/tasks')) {
    return new URLSearchParams(search).get('collection') === 'scheduled'
      ? 'scheduled'
      : 'goalsAndTasks';
  }

  if (pathname.includes('/task/') || pathname.endsWith('/goals') || pathname.includes('/goal/')) {
    return 'goalsAndTasks';
  }

  return undefined;
};
