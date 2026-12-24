import { isCronOccurrence } from '@lobechat/utils/cronEval';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { and, eq } from 'drizzle-orm';

import { BriefModel } from '@/database/models/brief';
import { TaskModel } from '@/database/models/task';
import { TaskTopicModel } from '@/database/models/taskTopic';
import { tasks } from '@/database/schemas';
import { getServerDB } from '@/database/server';
import { notTrashed } from '@/database/utils/softDelete';

import { TaskRunnerService } from './index';

const log = debug('task-runner:schedule-tick');

const TERMINAL_STATUSES = new Set(['canceled', 'completed', 'failed']);
const isTerminal = (status: string) => TERMINAL_STATUSES.has(status);

/** `AiAgentService` rejects a run whose agent cannot be resolved with this error. */
const isAgentMissingError = (error: unknown): error is TRPCError =>
  error instanceof TRPCError &&
  error.code === 'NOT_FOUND' &&
  error.message.startsWith('Agent not found');

export type ScheduleTickOutcome =
  { ran: true; taskIdentifier: string } | { ran: false; reason: ScheduleTickSkipReason };

export type ScheduleTickSkipReason =
  | 'agent-missing'
  | 'archived'
  | 'human-waiting'
  | 'in-flight'
  | 'max-executions-reached'
  | 'mode-changed'
  | 'no-pattern'
  | 'not-found'
  | 'paused'
  | 'schedule-changed'
  | 'terminal';

/**
 * Run a schedule tick — invoked by the QStash `/schedule-execute` HTTP handler
 * after the central `/schedule-dispatch` decided this task is due.
 *
 * DB is the authority: re-checks task state because the dispatch message may
 * arrive after the user paused, canceled, or changed the automation mode.
 */
export async function runScheduleTick(
  taskId: string,
  userId: string,
  options: {
    /** Names the occurrence to the Go engine only, which runs it once. Checks nothing. */
    automationOccurrence?: string;
    occurrence?: string;
  } = {},
): Promise<ScheduleTickOutcome> {
  const db = await getServerDB();

  // System-level dispatch: we don't have the workspace context here. Read the
  // task row directly (creator-scoped, workspace-agnostic) to learn
  // `task.workspaceId`, then use it to instantiate downstream models so brief
  // writes / lifecycle hits land in the right workspace.
  const [task] = await db
    .select()
    .from(tasks)
    .where(
      and(eq(tasks.id, taskId), eq(tasks.createdByUserId, userId), notTrashed(tasks.isDeleted)),
    )
    .limit(1);
  if (!task) {
    log('skip task=%s reason=not-found', taskId);
    return { ran: false, reason: 'not-found' };
  }
  // Archived tasks are hidden from every list; never run them out of sight.
  if (task.archivedAt) {
    log('skip task=%s reason=archived', taskId);
    return { ran: false, reason: 'archived' };
  }
  const wsId = task.workspaceId ?? undefined;
  if (task.automationMode !== 'schedule') {
    log('skip task=%s reason=mode-changed (mode=%s)', taskId, task.automationMode);
    return { ran: false, reason: 'mode-changed' };
  }
  if (!task.schedulePattern) {
    log('skip task=%s reason=no-pattern', taskId);
    return { ran: false, reason: 'no-pattern' };
  }
  // A delayed delivery was reserved before it fires; the user may have moved the
  // schedule since, and the new time is dispatched on its own.
  if (
    options.occurrence &&
    !isCronOccurrence(task.schedulePattern, task.scheduleTimezone, new Date(options.occurrence))
  ) {
    log('skip task=%s reason=schedule-changed (occurrence=%s)', taskId, options.occurrence);
    return { ran: false, reason: 'schedule-changed' };
  }
  if (isTerminal(task.status)) {
    log('skip task=%s reason=terminal (status=%s)', taskId, task.status);
    return { ran: false, reason: 'terminal' };
  }
  if (task.status === 'paused') {
    log('skip task=%s reason=paused', taskId);
    return { ran: false, reason: 'paused' };
  }

  const briefModel = new BriefModel(db, userId, wsId);
  if (await briefModel.hasUnresolvedUrgentByTask(taskId, { excludeTypes: ['error'] })) {
    log('skip task=%s reason=human-waiting', taskId);
    return { ran: false, reason: 'human-waiting' };
  }

  // Defense-in-depth cap check.
  //
  // `TaskLifecycleService.onTopicComplete` is the primary stopper — it parks
  // a schedule-mode task at `completed` (instead of `scheduled`) the instant
  // it consumes its final allowed run, so the UI reflects the cap immediately
  // even on low-frequency crons (e.g. daily, maxExecutions=1).
  //
  // This pre-tick recheck catches the residual edge cases the lifecycle
  // hook can miss: a crashed tick that never reached onTopicComplete; a
  // user editing maxExecutions downward after the cap is already exceeded;
  // or stale `scheduled` rows from older code paths.
  const scheduleConfig =
    ((task.config as { schedule?: { maxExecutions?: number | null } } | null) ?? {}).schedule ?? {};
  const maxExecutions = scheduleConfig.maxExecutions ?? null;
  if (maxExecutions != null && maxExecutions > 0) {
    const scheduler =
      ((task.context as { scheduler?: { scheduleStartedAt?: string } } | null) ?? {}).scheduler ??
      {};
    const startedAtIso = scheduler.scheduleStartedAt;
    if (startedAtIso) {
      const startedAt = new Date(startedAtIso);
      const topicModel = new TaskTopicModel(db, userId, wsId);
      // Only automation ticks count against the quota — ad-hoc manual runs must
      // not consume scheduled executions, nor do ticks that found nothing to do.
      const runCount = await topicModel.countByTask(taskId, {
        excludeSkipped: true,
        since: startedAt,
        triggers: ['schedule'],
      });
      if (runCount >= maxExecutions) {
        log(
          'skip task=%s reason=max-executions-reached (%d/%d) — marking completed',
          taskId,
          runCount,
          maxExecutions,
        );
        const taskModel = new TaskModel(db, userId, wsId);
        await taskModel.updateStatus(taskId, 'completed', { completedAt: new Date() });
        return { ran: false, reason: 'max-executions-reached' };
      }
    }
  }

  const runner = new TaskRunnerService(db, userId, wsId);
  const automationOccurrence = options.occurrence ?? options.automationOccurrence;
  try {
    await runner.runTask({
      taskId,
      trigger: 'schedule',
      ...(automationOccurrence && {
        automationOccurrence: new Date(automationOccurrence).toISOString(),
      }),
    });
  } catch (e) {
    // Concurrent tick / manual run already running this task — graceful skip.
    if (e instanceof TRPCError && e.code === 'CONFLICT') {
      log('skip task=%s reason=in-flight', taskId);
      return { ran: false, reason: 'in-flight' };
    }
    // The assigned agent was trashed or is no longer visible to the owner. Every
    // later tick (and every QStash redelivery) would fail the same way, and
    // `runTask` has just restored `scheduled`, so park the task as `paused` with
    // the error: dispatch stops picking it up until the owner reassigns it.
    if (isAgentMissingError(e)) {
      console.warn('[task/schedule-tick] Paused task=%s: %s', taskId, e.message);
      await new TaskModel(db, userId, wsId).updateStatus(taskId, 'paused', { error: e.message });
      return { ran: false, reason: 'agent-missing' };
    }
    throw e;
  }
  log('ran task=%s identifier=%s', taskId, task.identifier);
  return { ran: true, taskIdentifier: task.identifier };
}
