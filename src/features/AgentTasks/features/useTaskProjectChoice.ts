import { useEffect, useState } from 'react';

import { useLoadedProjectList, useProjectStore } from '@/store/project';

/**
 * The project a task composer will file its task under.
 *
 * `defaultProjectId` is the page's own project, prefilled and kept when nothing
 * is shown to change it. `active: false` is for a composer without a picker (a
 * subtask takes its parent's project on the server).
 */
export const useTaskProjectChoice = (defaultProjectId?: string, active = true) => {
  const { error, isValidating } = useProjectStore((s) => s.useFetchProjectList)(active);
  const projects = useLoadedProjectList();
  const [projectChoice, setProjectChoice] = useState<string | null>(defaultProjectId ?? null);

  // A restored draft can name a project deleted since. Creating with it would
  // fail on the server, and the chip could not name it either, so let it go once
  // a fresh list proves it is gone. The page's own project is the server's call.
  const isStale =
    active &&
    !!projectChoice &&
    projectChoice !== defaultProjectId &&
    !!projects &&
    !isValidating &&
    !error &&
    !projects.some((project) => project.id === projectChoice);
  useEffect(() => {
    if (isStale) setProjectChoice(defaultProjectId ?? null);
  }, [defaultProjectId, isStale]);

  return {
    /** What to send on create. Without a picker, a draft's choice must not apply unseen. */
    createProjectId: active ? (projectChoice ?? undefined) : defaultProjectId,
    projectChoice,
    setProjectChoice,
  };
};
