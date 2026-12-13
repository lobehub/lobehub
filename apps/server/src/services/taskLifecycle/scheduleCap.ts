import type { TaskItem } from '@lobechat/types';

import type { TaskTopicModel } from '@/database/models/taskTopic';

/**
 * Has the task already consumed every allowed scheduled execution?
 *
 * Counts `task_topics` rows created since `context.scheduler.scheduleStartedAt`
 * (stamped by `TaskService.updateStatus` on user-initiated start/restart) and
 * compares against `config.schedule.maxExecutions`. Returns false when:
 *   - the task isn't in schedule mode
 *   - no cap is configured (null / 0)
 *   - no `scheduleStartedAt` is stamped (pre-PR tasks fall through; enforcement
 *     begins only after the user pauses + restarts)
 *
 * Mirrors the pre-tick check in `runScheduleTick` so a daily cron with
 * `maxExecutions=1` doesn't sit in `scheduled` for 24h after consuming
 * its single allowed run.
 */
export const scheduleCapReached = async (
  taskTopicModel: TaskTopicModel,
  task: TaskItem,
): Promise<boolean> => {
  if (task.automationMode !== 'schedule') return false;
  const scheduleConfig =
    ((task.config as { schedule?: { maxExecutions?: number | null } } | null) ?? {}).schedule ?? {};
  const maxExecutions = scheduleConfig.maxExecutions ?? null;
  if (maxExecutions == null || maxExecutions <= 0) return false;

  const scheduler =
    ((task.context as { scheduler?: { scheduleStartedAt?: string } } | null) ?? {}).scheduler ?? {};
  const startedAtIso = scheduler.scheduleStartedAt;
  if (!startedAtIso) return false;

  const runCount = await taskTopicModel.countByTask(task.id, {
    // A tick that found nothing to do (settled `skipped`) is not charged.
    excludeSkipped: true,
    since: new Date(startedAtIso),
    // Only scheduled ticks consume the quota — manual "run now" invocations
    // are ad-hoc and must not push the task toward its cap.
    triggers: ['schedule'],
  });
  return runCount >= maxExecutions;
};
