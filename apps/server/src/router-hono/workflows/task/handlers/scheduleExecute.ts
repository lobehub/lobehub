import debug from 'debug';
import type { Context } from 'hono';

import { getInsufficientBudgetErrorType } from '@/server/services/taskLifecycle/pauseCause';
import { runScheduleTick } from '@/server/services/taskRunner/scheduleTick';

const log = debug('lobe-server:workflows:task:schedule-execute');

export interface ScheduleExecutePayload {
  /** Present on a delayed delivery: the occurrence (ISO) it was reserved for. */
  occurrence?: string;
  taskId: string;
  userId: string;
}

/**
 * Per-task executor — handler for QStash messages fanned out by
 * `/schedule-dispatch`. Mirrors `heartbeatTick.ts`: thin transport adapter,
 * delegates to `runScheduleTick` which owns DB-state re-validation.
 */
export async function scheduleExecute(c: Context) {
  let body: ScheduleExecutePayload | undefined;
  try {
    body = (await c.req.json()) as ScheduleExecutePayload;
    const { occurrence, taskId, userId } = body;
    if (!taskId || !userId) {
      return c.json({ error: 'Missing required fields: taskId, userId' }, 400);
    }

    log('Received: taskId=%s userId=%s', taskId, userId);
    const outcome = await runScheduleTick(taskId, userId, { occurrence });
    return c.json({ success: true, ...outcome });
  } catch (error) {
    // The owner is out of usage: a redelivery is refused the same way, and
    // QStash redelivers every non-2xx (4xx included), so answer 2xx and let the
    // next scheduled tick try again.
    const reason = getInsufficientBudgetErrorType(error);
    if (reason) {
      console.warn(
        '[task/schedule-execute] Skipped: %s (taskId=%s userId=%s)',
        reason,
        body?.taskId,
        body?.userId,
      );
      return c.json({ ran: false, reason, success: false });
    }
    console.error('[task/schedule-execute] Error:', error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  }
}
