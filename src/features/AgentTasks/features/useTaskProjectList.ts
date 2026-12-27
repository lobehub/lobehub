import { useLoadedProjectList, useProjectStore } from '@/store/project';

/**
 * The project list a task surface maps ids through. Callers share one cached
 * request; `projects` stays `undefined` until it first loads.
 */
export const useTaskProjectList = () => {
  const { error, revalidate } = useProjectStore((s) => s.useFetchProjectList)();
  const projects = useLoadedProjectList();

  return { error, projects, retry: revalidate };
};
