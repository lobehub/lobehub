import {
  buildScheduleConfigPatch,
  formatTaskRunSkipped,
  SKIP_TASK_RUN_NO_RUN,
} from '@lobechat/builtin-tool-task';
import { formatTaskEdited } from '@lobechat/prompts';
import type { TaskAutomationMode, TaskChannelDeliveryInput } from '@lobechat/types';
import { formatInvalidScheduleMessage, validateScheduleUpdate } from '@lobechat/utils/cronEval';

import { queueTaskDelivery } from '@/server/services/task/channelDelivery';

import type { TaskRuntimeDeps } from './task';
import { taskResult, taskResultLabel } from './taskResults';

/**
 * The task runtime's automation tools: schedule / heartbeat configuration, and
 * a recurring run reporting it had nothing to do.
 * Reads `deps` lazily: the runtime factory swaps its models and workspace in
 * after the first call resolves the owning scope.
 */
export const createTaskAutomationRuntime = (deps: TaskRuntimeDeps) => ({
  setTaskSchedule: async (args: {
    automationMode?: TaskAutomationMode | null;
    channelDelivery?: TaskChannelDeliveryInput | null;
    heartbeatInterval?: number;
    identifier: string;
    maxExecutions?: number | null;
    notifyOnSuccess?: boolean;
    schedulePattern?: string | null;
    scheduleTimezone?: string | null;
  }) => {
    const task = await deps.taskModel.resolve(args.identifier);
    if (!task) return { content: `Task not found: ${args.identifier}`, success: false };

    // Validate the schedule the task will end up with before writing anything,
    // so an unsupported pattern is refused instead of stored and misfired.
    const schedule = validateScheduleUpdate(
      { pattern: task.schedulePattern, timezone: task.scheduleTimezone },
      args,
    );
    if (schedule && !schedule.valid) {
      return {
        content: formatInvalidScheduleMessage(task.identifier, schedule.error),
        success: false,
      };
    }
    const schedulePreview = schedule?.valid ? schedule.preview : undefined;

    const changes: string[] = [];
    const ops: Promise<unknown>[] = [];
    // Checked first, so a refused Channel delivery leaves the schedule untouched too.
    const deliveryError = await queueTaskDelivery(deps, task, args.channelDelivery, ops, changes);
    if (deliveryError) return { content: deliveryError, success: false };

    // Mirrors client executor: schedule columns go through taskCaller.update;
    // maxExecutions / notifyOnSuccess live in `tasks.config.schedule` (JSONB) and
    // route through updateConfig so server-side merge preserves siblings.
    const scheduleUpdate: {
      automationMode?: TaskAutomationMode | null;
      heartbeatInterval?: number;
      schedulePattern?: string | null;
      scheduleTimezone?: string | null;
    } = {};
    if (args.automationMode !== undefined) {
      scheduleUpdate.automationMode = args.automationMode;
      changes.push(
        args.automationMode ? `automation mode → ${args.automationMode}` : 'automation disabled',
      );
    }
    if (args.heartbeatInterval !== undefined) {
      scheduleUpdate.heartbeatInterval = args.heartbeatInterval;
      changes.push(
        args.heartbeatInterval > 0
          ? `heartbeat interval → ${args.heartbeatInterval}s`
          : 'heartbeat interval cleared',
      );
    }
    if (args.schedulePattern !== undefined) {
      scheduleUpdate.schedulePattern = args.schedulePattern;
      changes.push(
        args.schedulePattern
          ? `schedule pattern → "${args.schedulePattern}"`
          : 'schedule pattern cleared',
      );
    }
    if (args.scheduleTimezone !== undefined) {
      scheduleUpdate.scheduleTimezone = args.scheduleTimezone;
      changes.push(
        args.scheduleTimezone
          ? `schedule timezone → ${args.scheduleTimezone}`
          : 'schedule timezone cleared',
      );
    }
    if (Object.keys(scheduleUpdate).length > 0) {
      ops.push(deps.taskCaller.update({ id: task.id, ...scheduleUpdate }));
    }

    const scheduleConfig = buildScheduleConfigPatch(args, changes);
    if (scheduleConfig) {
      ops.push(deps.taskCaller.updateConfig({ config: { schedule: scheduleConfig }, id: task.id }));
    }

    if (ops.length === 0) {
      return { content: 'No schedule fields provided; nothing to update.', success: false };
    }

    await Promise.all(ops);

    if (schedulePreview) changes.push(schedulePreview);

    return taskResult(task, formatTaskEdited(taskResultLabel(task), changes));
  },

  skipTaskRun: async () => {
    // Only the run of an automation task can report on itself: the request is
    // keyed by this run's operation and applied when the run finishes.
    const { operationId, taskId } = deps;
    if (!taskId || !operationId) return { content: SKIP_TASK_RUN_NO_RUN, success: false };

    try {
      const { data } = await deps.taskCaller.skipRun({ id: taskId, operationId });
      return {
        content: formatTaskRunSkipped(data.identifier),
        state: { identifier: data.identifier, success: true, taskId: data.id },
        success: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to skip the run';
      return { content: `Failed to skip this run: ${message}`, success: false };
    }
  },
});
