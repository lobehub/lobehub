import debug from 'debug';

import { onTaskSettled } from '@/business/server/task/onTaskSettled';
import type { TaskModel } from '@/database/models/task';

const log = debug('lobe-server:task-lifecycle');

type OwnRunRequest = 'cancellation' | 'completion' | 'skip';

/**
 * Whether `task` holds a request made by the run `operationId` itself.
 * An agent cannot cancel or complete its own task while it runs (leaving
 * `running` interrupts that very run), so the request is recorded on
 * `task.context` and applied by the lifecycle once the run has ended. A skip
 * (the automation tick had nothing to do) is recorded the same way and only
 * changes how the run row settles.
 */
export const hasRequest = (
  task: { context?: unknown } | null | undefined,
  operationId: string,
  request: OwnRunRequest = 'completion',
): boolean =>
  (
    task?.context as Partial<
      Record<OwnRunRequest, { requestedByOperationId?: string | null }>
    > | null
  )?.[request]?.requestedByOperationId === operationId;

interface LifecycleScope {
  taskModel: TaskModel;
  userId: string;
  workspaceId?: string;
}

/**
 * Applies a cancellation the finished run asked for on its own task, consuming
 * the request in the same write, then runs the settled follow-up the immediate
 * cancel path runs. The follow-up never fails the lifecycle.
 *
 * @returns whether the task was canceled, so the caller skips the steps meant
 * for a delivered run (handoff, brief, post-run transition).
 */
export const cancelOnOwnRunEnd = async (
  scope: LifecycleScope,
  task: { context?: unknown; id: string; identifier: string } | null | undefined,
  operationId: string,
): Promise<boolean> => {
  if (!task || !hasRequest(task, operationId, 'cancellation')) return false;
  if (!(await scope.taskModel.cancelIfCancellationRequested(task.id, operationId))) return false;

  log('task=%s canceled by its own run op=%s', task.identifier, operationId);
  await onTaskSettled({
    status: 'canceled',
    taskIds: [task.id],
    userId: scope.userId,
    workspaceId: scope.workspaceId,
  }).catch((error) =>
    console.error('[TaskLifecycle] task-settled follow-up failed (non-fatal):', error),
  );
  return true;
};
