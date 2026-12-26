import type { TaskContext, TaskItem, TaskQueuedRun } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { TaskModel, type TaskRunQueueOwner } from '@/database/models/task';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { getServerDB } from '@/database/server';
import type { LobeChatDatabase } from '@/database/type';
import { createTaskSchedulerModule } from '@/server/services/taskScheduler';

import { runHeartbeatTick } from './heartbeatTick';
import { TaskRunnerService } from './index';
import { isTaskStarting, RUN_QUEUE_POLL_SECONDS } from './runQueue';
import { runScheduleTick } from './scheduleTick';

const log = debug('task-runner:run-queue');

/** Starting a run takes seconds, so one delivery starts a few and hands the rest on. */
const DRAIN_BATCH = 10;

/** `starting`: someone else is starting the task, which takes its waiting run off once recorded. */
type StartOutcome = 'dropped' | 'started' | 'starting' | 'waiting';

/** Starts one waiting run through the path that queued it, so a tick's own checks apply again. */
const startQueuedRun = async (
  db: LobeChatDatabase,
  task: TaskItem,
  run: TaskQueuedRun,
): Promise<StartOutcome> => {
  if (run.trigger === 'schedule' || run.trigger === 'heartbeat') {
    const outcome =
      run.trigger === 'schedule'
        ? await runScheduleTick(task.id, task.createdByUserId)
        : await runHeartbeatTick(
            task.id,
            task.createdByUserId,
            (task.context as TaskContext | null)?.scheduler?.tickToken,
          );
    if (outcome.ran) return 'started';
    if (outcome.reason === 'queued') return 'waiting';
    return outcome.reason === 'in-flight' ? 'starting' : 'dropped';
  }

  // Whoever asked may have left the Workspace while the run waited.
  if (
    task.workspaceId &&
    !(await new WorkspaceMemberModel(db, run.userId).getMember(task.workspaceId, run.userId))
  )
    return 'dropped';

  const { id: queuedRunId, queuedAt: _queuedAt, status: _status, userId, ...params } = run;
  const result = await new TaskRunnerService(
    db,
    userId,
    task.workspaceId ?? undefined,
  ).runOrQueueTask({ ...params, queuedRunId, taskId: task.id });
  return 'queued' in result ? 'waiting' : 'started';
};

/** A run that waited has no caller left to show its error to, so the task carries it. */
const recordFailedStart = async (
  db: LobeChatDatabase,
  task: TaskItem,
  run: TaskQueuedRun,
  error: unknown,
) => {
  // Archived or deleted in the meantime.
  if (error instanceof TRPCError && ['NOT_FOUND', 'PRECONDITION_FAILED'].includes(error.code))
    return;
  console.error('[task-runner] queued run of task %s failed to start:', task.identifier, error);

  if (run.trigger === 'heartbeat' && task.heartbeatInterval) {
    // Its tick is spent and only a finished run arms the next one.
    await createTaskSchedulerModule().scheduleNextTopic({
      delay: task.heartbeatInterval,
      taskId: task.id,
      tickToken: (task.context as TaskContext | null)?.scheduler?.tickToken,
      userId: task.createdByUserId,
    });
  } else if (!task.automationMode) {
    const message = error instanceof Error ? error.message : 'Failed to start task';
    await new TaskModel(db, run.userId, task.workspaceId ?? undefined).updateStatusIfCurrent(
      task.id,
      run.status,
      'paused',
      { error: message },
    );
  }
};

/**
 * Starts the runs waiting under one cap, longest waiting first, until the next
 * one finds every slot taken. While any still waits it looks again shortly: a
 * chat that ends frees a slot without announcing it.
 */
export const drainTaskRunQueue = async (
  owner: TaskRunQueueOwner,
): Promise<{ dropped: number; started: number; waiting: boolean }> => {
  const db = await getServerDB();
  const queued = await TaskModel.listQueuedRuns(db, owner, DRAIN_BATCH);
  const result = { dropped: 0, started: 0, waiting: false };

  for (const { id } of queued) {
    // Several runs ending at once each drain the queue, so by now another drain
    // may have started this one: only what the task says right now counts.
    const task = await TaskModel.findQueuedRun(db, owner, id);
    const run = (task?.context as TaskContext | null)?.queuedRun;
    if (!task || !run) continue;

    // Paused, canceled or completed since: the run is withdrawn.
    let outcome: StartOutcome = isTaskStarting(task) ? 'starting' : 'dropped';
    if (task.status === run.status && !task.archivedAt) {
      try {
        outcome = await startQueuedRun(db, task, run);
      } catch (error) {
        if (error instanceof TRPCError && error.code === 'CONFLICT') outcome = 'starting';
        else
          await recordFailedStart(db, task, run, error).catch((recordError) => {
            console.error('[task-runner] failed to record a queued run failure:', recordError);
          });
      }
    }
    if (outcome === 'waiting') {
      result.waiting = true;
      break;
    }
    // Looked at again, in case that start never gets recorded.
    if (outcome === 'starting') {
      result.waiting = true;
      continue;
    }
    if (outcome === 'dropped') await TaskModel.dropQueuedRun(db, owner, task.id, run.id);
    result[outcome] += 1;
  }

  log('drained %o: %o', owner, result);
  const more = !result.waiting && queued.length === DRAIN_BATCH;
  if (result.waiting || more) {
    await createTaskSchedulerModule().scheduleRunQueueDrain({
      delay: more ? 0 : RUN_QUEUE_POLL_SECONDS,
      userId: owner.userId,
      workspaceId: owner.workspaceId ?? undefined,
    });
  }
  return result;
};
