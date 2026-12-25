import type { TaskRunTrigger } from '@lobechat/types';
import debug from 'debug';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';

import { tasks } from '@/database/schemas';
import { getServerDB } from '@/database/server';
import { taskRunSettleReason } from '@/server/services/agentRuntime/completionReason';
import { redisService } from '@/server/services/redis';
import { TaskLifecycleService } from '@/server/services/taskLifecycle';
import { isRunAlreadySettled } from '@/server/services/taskLifecycle/reconcile';
import { wakeTaskRunQueue } from '@/server/services/taskRunner/runQueue';

const log = debug('lobe-server:workflows:task:on-topic-complete');

export interface OnTopicCompletePayload {
  /** Normalized error category (e.g. `quota`), spread from the lifecycle event like `errorType`. */
  errorCategory?: string;
  errorMessage?: string;
  /** Structured terminal error type (e.g. `InsufficientBudgetForModel`). Spread
   *  onto the webhook body from the completion lifecycle event (no eventFields
   *  filter), used to pick the error brief's remedy action. */
  errorType?: string;
  hookId?: string;
  hookType?: string;
  lastAssistantContent?: string;
  operationId: string;
  reason?: string;
  // Static body field set by TaskRunnerService — what triggered the run.
  runTrigger?: TaskRunTrigger;
  taskId: string;
  taskIdentifier?: string;
  topicId?: string;
  /** The runner's user, which is not necessarily the Task's creator. */
  userId: string;
  /** The runner's workspace scope. Absent from hooks registered before it was added. */
  workspaceId?: string;
}

export async function onTopicComplete(c: Context) {
  try {
    const body = (await c.req.json()) as OnTopicCompletePayload;
    const {
      errorMessage,
      errorCategory,
      errorType,
      lastAssistantContent,
      operationId,
      reason: runReason,
      runTrigger,
      taskId,
      taskIdentifier,
      topicId,
      userId,
    } = body;
    // A capped run (`max_steps`, `tool_name_unresolved`, …) delivered: settle
    // it as `done`, or it reaches no branch below and is later swept as failed.
    const reason = taskRunSettleReason(runReason);

    if (!taskId || !userId || !operationId) {
      return c.json({ error: 'Missing required fields' }, 400);
    }

    log(
      'Received: taskId=%s topicId=%s reason=%s operationId=%s',
      taskId,
      topicId,
      reason,
      operationId,
    );

    const db = await getServerDB();
    // System-level callback: derive workspace from the task row so the
    // lifecycle service writes briefs / status into the correct workspace.
    //
    // Looked up by id alone. `userId` is whoever ran the Task, and in a
    // workspace that is often not its creator — a teammate, or a bot driving
    // someone else's Task. Requiring the creator here dropped the workspace for
    // those runs, so the lifecycle ran in the runner's personal scope, found
    // neither the Task nor its run row, and acked the delivery without moving
    // either: the Task stayed `running` after its topic had ended. The body's
    // own `workspaceId` covers a Task that is gone by the time the run reports.
    const [taskRow] = await db
      .select({ identifier: tasks.identifier, workspaceId: tasks.workspaceId })
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .limit(1);
    const wsId = (taskRow ? taskRow.workspaceId : body.workspaceId) ?? undefined;

    // A delivery delayed past the orphaned-run grace window can land after the
    // reconciliation sweep already settled this run. Driving the lifecycle again
    // would double-apply it (a second urgent error brief, double fuse counting),
    // so ack and stop — QStash must not retry a delivery that has nothing to do.
    if (
      await isRunAlreadySettled(db, userId, wsId, {
        operationId,
        reason: reason || 'done',
        taskId,
        topicId,
      })
    ) {
      log('Skipped: run %s of task %s was already settled', operationId, taskId);
      return c.json({ skipped: 'already-settled', success: true });
    }

    // Settling a successful run (handoff + brief LLM calls) outlasts the QStash
    // delivery timeout, so the same run is redelivered while it is still being
    // settled — and the lifecycle is not idempotent: each pass emits another
    // brief. Failed runs are fenced above. A delivery that finds the settle in
    // progress answers non-2xx: if the holder dies, a later retry takes over
    // once its lease lapses. Without Redis, settle anyway: a duplicate brief
    // beats a run that never reaches its Task.
    const claim =
      (reason || 'done') === 'done'
        ? await redisService.taskRunDelivery.claim(operationId)
        : undefined;

    if (claim === 'settled') {
      log('Skipped: run %s of task %s was already settled', operationId, taskId);
      return c.json({ skipped: 'already-settled', success: true });
    }
    if (claim === 'in-progress') {
      log('Deferred: run %s of task %s is still settling', operationId, taskId);
      return c.json({ skipped: 'in-progress' }, 409);
    }

    const taskLifecycle = new TaskLifecycleService(db, userId, wsId);

    try {
      await taskLifecycle.onTopicComplete({
        errorCategory,
        errorCode: errorType,
        errorMessage,
        lastAssistantContent,
        operationId,
        reason: reason || 'done',
        runTrigger,
        taskId,
        taskIdentifier: taskRow?.identifier ?? taskIdentifier ?? taskId,
        topicId,
      });
    } catch (error) {
      if (claim === 'claimed') await redisService.taskRunDelivery.release(operationId);
      throw error;
    }

    if (claim === 'claimed') await redisService.taskRunDelivery.markSettled(operationId);
    await wakeTaskRunQueue(db, { userId, workspaceId: wsId });

    return c.json({ success: true });
  } catch (error) {
    console.error('[task/on-topic-complete] Error:', error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  }
}
