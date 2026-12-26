import type {
  TaskContext,
  TaskItem,
  TaskQueuedRun,
  TaskRunTrigger,
  TaskStatus,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';

import { TaskModel, type TaskRunQueueOwner } from '@/database/models/task';
import type { LobeChatDatabase } from '@/database/type';
import { createTaskSchedulerModule } from '@/server/services/taskScheduler';

import type { RunTaskParams } from './index';

/** How often a queue whose slots are all taken is looked at again. */
export const RUN_QUEUE_POLL_SECONDS = 30;

/** A run that found every concurrent-run slot taken and starts once one is free. */
export interface QueuedTaskRun {
  message: string;
  queued: true;
  queuedAt: string;
  status: 'queued';
  success: true;
  taskId: string;
  taskIdentifier: string;
}

/** The run a task has waiting; one the task's status has moved past no longer counts. */
export const readQueuedRun = (
  task: Pick<TaskItem, 'context' | 'status'>,
): TaskQueuedRun | undefined => {
  const run = (task.context as TaskContext | null)?.queuedRun;
  return run && run.status === task.status ? run : undefined;
};

const isTick = (trigger: TaskRunTrigger) => trigger === 'schedule' || trigger === 'heartbeat';

/** Well past what a start takes; a task `running` for longer has lost its starter. */
const START_GRACE_MS = 2 * 60_000;

/** Whether some caller moved the task to `running` moments ago, its run maybe not recorded yet. */
export const isTaskStarting = (task: Pick<TaskItem, 'startedAt' | 'status'>): boolean =>
  task.status === 'running' &&
  !!task.startedAt &&
  Date.now() - new Date(task.startedAt).getTime() < START_GRACE_MS;

/**
 * The waiting run a new request adds nothing to: what a person asked for is not
 * to be used up by an automation tick or a plain start, which would drop it.
 */
export const readRunToJoin = (
  task: Pick<TaskItem, 'archivedAt' | 'context' | 'status'>,
  { taskId: _taskId, trigger = 'manual', ...request }: RunTaskParams,
): TaskQueuedRun | undefined => {
  const waiting = task.archivedAt ? undefined : readQueuedRun(task);
  if (!waiting || isTick(waiting.trigger)) return;
  return isTick(trigger) || Object.values(request).every((value) => value === undefined)
    ? waiting
    : undefined;
};

interface RunQueueScope {
  taskModel: TaskModel;
  userId: string;
  workspaceId?: string;
}

const scheduleDrain = async ({ userId, workspaceId }: RunQueueScope, delay: number) => {
  const scheduler = createTaskSchedulerModule();
  for (let attempt = 1; ; attempt++) {
    try {
      return await scheduler.scheduleRunQueueDrain({ delay, userId, workspaceId });
    } catch (error) {
      if (attempt < 3) continue;
      // The next run of this cap to end, or to start waiting, looks at the queue too.
      console.error('[task-runner] failed to schedule the run queue drain:', error);
      return;
    }
  }
};

const toQueuedTaskRun = (
  task: Pick<TaskItem, 'id' | 'identifier'>,
  { queuedAt }: TaskQueuedRun,
): QueuedTaskRun => ({
  message: 'Every concurrent-run slot is taken. The run starts once one is free.',
  queued: true,
  queuedAt,
  status: 'queued',
  success: true,
  taskId: task.id,
  taskIdentifier: task.identifier,
});

/** Leaves the waiting run as it is and has the queue looked at right away. */
export const joinQueuedRun = async (
  scope: RunQueueScope,
  task: TaskItem,
  waiting: TaskQueuedRun,
): Promise<QueuedTaskRun> => {
  await scheduleDrain(scope, 0);
  return toQueuedTaskRun(task, waiting);
};

/**
 * Leaves a run on its task to wait for a slot. A task holds one waiting run: an
 * automation tick joins the one already there, a person's request replaces what
 * it will do, and either way it keeps its place.
 *
 * @param task as the start that found no slot read it, so one that moved on
 *   since (somebody started it) is not taken back into the queue
 */
export const queueTaskRun = async (
  scope: RunQueueScope,
  task: TaskItem,
  {
    onOperationCreated: _onOperationCreated,
    queuedRunId,
    taskId: _taskId,
    trigger = 'manual',
    ...params
  }: RunTaskParams,
): Promise<QueuedTaskRun> => {
  const waiting = readQueuedRun(task);
  if (waiting && (isTick(trigger) || waiting.id === queuedRunId)) {
    await scheduleDrain(scope, RUN_QUEUE_POLL_SECONDS);
    return toQueuedTaskRun(task, waiting);
  }

  // `running` with no run behind it (a caller that marks the task first) would
  // read as started, so it goes back to where a waiting task rests.
  const status: TaskStatus =
    task.status !== 'running'
      ? (task.status as TaskStatus)
      : task.automationMode
        ? 'scheduled'
        : 'backlog';
  const run: TaskQueuedRun = {
    ...params,
    id: nanoid(),
    queuedAt: waiting?.queuedAt ?? new Date().toISOString(),
    status,
    trigger,
    userId: scope.userId,
  };
  const replacedRunId = (task.context as TaskContext | null)?.queuedRun?.id;
  if (
    !(await scope.taskModel.queueRun(
      task.id,
      { queuedRunId: replacedRunId, status: task.status },
      run,
    ))
  ) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'The task changed or was deleted before its run could start.',
    });
  }
  await scheduleDrain(scope, RUN_QUEUE_POLL_SECONDS);
  return toQueuedTaskRun(task, run);
};

/** A task's run ended and freed its slot: hand it to the run waiting longest. Never throws. */
export const wakeTaskRunQueue = async (
  db: LobeChatDatabase,
  owner: TaskRunQueueOwner,
): Promise<void> => {
  try {
    if ((await TaskModel.listQueuedRuns(db, owner, 1)).length === 0) return;
    await createTaskSchedulerModule().scheduleRunQueueDrain({
      delay: 0,
      userId: owner.userId,
      workspaceId: owner.workspaceId ?? undefined,
    });
  } catch (error) {
    console.error('[task-runner] failed to wake the run queue:', error);
  }
};
