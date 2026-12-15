import { randomUUID } from 'node:crypto';

import type { TaskContext, TaskSchedulerContext } from '@lobechat/types';

import { createTaskSchedulerModule } from '../taskScheduler';

/**
 * Publish the next one-shot heartbeat tick for a task and persist it in the
 * scheduler context pocket.
 *
 * The previous generation is invalidated (fresh `tickToken`) before
 * publishing, closing the race where an old delivery arrives while the
 * replacement message is being created; the previous tick is cancelled once
 * the replacement is persisted. On failure the newly published message (if
 * any) is cancelled and the previous context restored, so the task is never
 * left `scheduled` with a tick reference that does not exist — restoring
 * any wider state (status, automation columns) is the caller's job.
 */
export const armHeartbeatTick = async (input: {
  heartbeatInterval: number;
  /** Context pocket as it was before this arming, restored on failure. */
  previousContext: unknown;
  taskId: string;
  taskModel: {
    update: (id: string, data: { context: unknown }) => Promise<unknown>;
    updateContext: (id: string, context: Record<string, unknown>) => Promise<unknown>;
  };
  userId: string;
}): Promise<void> => {
  const { heartbeatInterval, previousContext, taskId, taskModel, userId } = input;
  const scheduler = createTaskSchedulerModule();
  const schedulerContext = (previousContext as TaskContext | null)?.scheduler as
    TaskSchedulerContext | undefined;
  const previousTickMessageId = schedulerContext?.tickMessageId;
  const tickToken = randomUUID();
  let tickMessageId: string | undefined;

  try {
    await taskModel.updateContext(taskId, { scheduler: { tickToken } });
    tickMessageId = await scheduler.scheduleNextTopic({
      delay: heartbeatInterval,
      taskId,
      tickToken,
      userId,
    });

    await taskModel.updateContext(taskId, {
      scheduler: {
        consecutiveFailures: schedulerContext?.consecutiveFailures ?? 0,
        scheduledAt: new Date().toISOString(),
        tickMessageId,
        tickToken,
      },
    });
  } catch (error) {
    if (tickMessageId) await scheduler.cancelScheduled(tickMessageId).catch(() => undefined);
    await taskModel.update(taskId, { context: previousContext });
    throw error;
  }

  if (previousTickMessageId) {
    await scheduler.cancelScheduled(previousTickMessageId).catch(() => undefined);
  }
};
