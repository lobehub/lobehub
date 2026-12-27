import type { TaskItem } from '@lobechat/types';

import type { TaskTopicModel } from '@/database/models/taskTopic';

interface QuotaFields {
  automationMode?: TaskItem['automationMode'];
  config?: unknown;
  context?: unknown;
  id: string;
}

/**
 * Scheduled runs left under each schedule's `maxExecutions`, counted exactly
 * as the schedule dispatcher counts them: `schedule`-triggered runs since the
 * schedule window opened (`context.scheduler.scheduleStartedAt`). Schedules
 * without a quota, or without an opened window (which the dispatcher does not
 * cap either), are left out of the map.
 */
export const resolveRemainingScheduledRuns = async (
  topicModel: Pick<TaskTopicModel, 'countScheduleRunsSince'>,
  tasks: readonly QuotaFields[],
): Promise<Map<string, number>> => {
  const quotas = tasks.flatMap((task) => {
    if (task.automationMode !== 'schedule') return [];
    const maxExecutions = (task.config as { schedule?: { maxExecutions?: number | null } } | null)
      ?.schedule?.maxExecutions;
    const startedAt = (task.context as { scheduler?: { scheduleStartedAt?: string } } | null)
      ?.scheduler?.scheduleStartedAt;
    if (maxExecutions == null || maxExecutions <= 0 || !startedAt) return [];
    return [{ id: task.id, maxExecutions, since: new Date(startedAt) }];
  });

  const counts = await topicModel.countScheduleRunsSince(
    quotas.map(({ id, since }) => ({ since, taskId: id })),
  );
  return new Map(
    quotas.map(({ id, maxExecutions }) => [id, Math.max(0, maxExecutions - (counts.get(id) ?? 0))]),
  );
};
