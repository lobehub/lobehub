import type { TaskItem } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { TaskServiceDeps } from './deps';
import { findTaskOrThrow } from './utils';

/**
 * Record that the running automation tick `operationId` found nothing to do.
 *
 * Only the run itself may report this, and only on an automation task
 * (`schedule` / `heartbeat`): it is the agent saying "this tick had no work",
 * not a way to stop the loop. Nothing changes while the run is going — the
 * request sits on `task.context.skip` and `TaskLifecycleService.onTopicComplete`
 * settles the run as `skipped` once it finishes cleanly (a run that then fails
 * still settles as failed and notifies).
 */
export async function requestRunSkip(
  deps: TaskServiceDeps,
  input: { id: string; operationId: string },
): Promise<TaskItem> {
  const task = await findTaskOrThrow(deps.taskModel, input.id);

  if (!task.automationMode) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        'Only a recurring (schedule / heartbeat) task can skip a run; this task has no automation.',
    });
  }

  const topics = await deps.taskTopicModel.findByTaskId(task.id);
  const ownRun = topics.some((t) => t.status === 'running' && t.operationId === input.operationId);
  if (!ownRun) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'A run can only be skipped from inside that run, while it is still running.',
    });
  }

  const updated = await deps.taskModel.updateContext(task.id, {
    skip: { requestedByOperationId: input.operationId },
  });
  if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
  return updated;
}
