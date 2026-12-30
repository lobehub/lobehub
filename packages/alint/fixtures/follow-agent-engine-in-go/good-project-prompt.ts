// @ts-nocheck — alint calibration fixture, not production code.
import { buildProjectContextPrompt } from '@lobechat/prompts';

import { ProjectModel } from '@/database/models/project';

const MAX_LISTED_TASKS = 20;

/** The project a turn belongs to, as text. Composed once, before the run starts. */
export const buildRunProjectPrompt = async (deps, projectId: string) => {
  const project = await new ProjectModel(deps.db, deps.userId, deps.workspaceId).findById(
    projectId,
  );
  if (!project) return;

  const openTasks = project.tasks.filter((task) => task.status !== 'completed');

  return buildProjectContextPrompt({
    name: project.name,
    tasks: openTasks.slice(0, MAX_LISTED_TASKS),
    totalOpenTasks: openTasks.length,
  });
};
