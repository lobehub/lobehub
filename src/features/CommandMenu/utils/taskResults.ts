import type { TaskStatus } from '@lobechat/types';

import {
  getTaskStatusMeta,
  isScheduledTask,
  STATUS_META,
} from '@/features/AgentTasks/features/taskStatusMeta';

/**
 * The task status label key for a search hit (a scheduled task's `paused`
 * reads as "Paused"). A status this client does not know keeps its raw key,
 * so the caller's `defaultValue` shows the status itself.
 */
export const taskResultStatusKey = (result: {
  automationMode?: string | null;
  status: string;
}): string =>
  Object.hasOwn(STATUS_META, result.status)
    ? `taskDetail.${getTaskStatusMeta(result.status as TaskStatus, isScheduledTask(result)).labelKey}`
    : `taskDetail.status.${result.status}`;
