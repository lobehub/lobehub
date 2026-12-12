import type { TaskRunTrigger } from '@lobechat/types';
import { z } from 'zod';

const taskRun = z.object({
  taskId: z.string().min(1),
  trigger: z.enum(['goal', 'heartbeat', 'manual', 'schedule']),
});

/**
 * What started a Task run, recorded on the operation before it is dispatched
 * (`agent_operations.metadata.taskRun`). The runner is the only writer, so a
 * tool can rely on it where the run's own state only says "a Task run".
 */
export const taskRunMetadata = (taskId: string, trigger: TaskRunTrigger) => ({
  taskRun: { taskId, trigger },
});

export const readTaskRun = (
  metadata: Record<string, unknown> | null | undefined,
): { taskId: string; trigger: TaskRunTrigger } | undefined => {
  const parsed = taskRun.safeParse(metadata?.taskRun);
  return parsed.success ? parsed.data : undefined;
};
