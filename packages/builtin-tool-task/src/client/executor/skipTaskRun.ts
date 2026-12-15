import type { BuiltinToolContext, BuiltinToolResult } from '@lobechat/types';

import { taskService } from '@/services/task';

import { formatTaskRunSkipped, SKIP_TASK_RUN_NO_RUN } from '../../automation';

/**
 * `skipTaskRun`: the current run of a recurring task reports it had nothing to
 * do. Keyed by this run's operation; the server settles the run as `skipped`
 * once it finishes, so no success notification goes out for it.
 */
export const skipTaskRun = async (ctx?: BuiltinToolContext): Promise<BuiltinToolResult> => {
  const taskId = ctx?.taskId;
  const operationId = ctx?.operationId;
  if (!taskId || !operationId) {
    return {
      content: SKIP_TASK_RUN_NO_RUN,
      error: { message: 'No current task run', type: 'SkipRunFailed' },
      success: false,
    };
  }

  try {
    const { data } = await taskService.skipRun(taskId, operationId);
    return {
      content: formatTaskRunSkipped(data.identifier),
      state: { identifier: data.identifier, success: true, taskId: data.id },
      success: true,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to skip the run';
    return {
      content: `Failed to skip this run: ${message}`,
      error: { message, type: 'SkipRunFailed' },
      success: false,
    };
  }
};
