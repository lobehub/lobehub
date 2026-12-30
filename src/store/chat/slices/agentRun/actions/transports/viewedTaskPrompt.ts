import { withConversationGoalPrompt } from '@lobechat/builtin-tool-goal';
import {
  buildGoalOverviewPrompt,
  buildTaskDetailPrompt,
  buildTaskListPrompt,
} from '@lobechat/prompts';
import type { ConversationContext } from '@lobechat/types';
import { buildGoalOverviewContext } from '@lobechat/types';

import { getGoalStoreState } from '@/store/goal';
import { getTaskStoreState } from '@/store/task';

/**
 * Task Manager context for the task list or task detail page the Tasks side
 * conversation is opened on, built from the task store the page renders.
 * Returns undefined outside Tasks or before the viewed task has loaded.
 */
export const buildViewedTaskPrompt = (
  context: Pick<ConversationContext, 'defaultTaskAssigneeAgentId' | 'viewedTask'> | undefined,
): string | undefined => {
  const viewedTask = context?.viewedTask;
  if (!viewedTask) return;

  const taskState = getTaskStoreState();
  const defaultAssigneeAgentId = context.defaultTaskAssigneeAgentId;

  if (viewedTask.type === 'list') {
    const viewedList = taskState.activeTaskListKey
      ? taskState.taskListMap[taskState.activeTaskListKey]
      : undefined;
    const tasks = viewedList?.items ?? [];
    return buildTaskListPrompt({
      defaultAssigneeAgentId,
      filtered: taskState.activeTaskListFiltered,
      tasks,
      total: viewedList?.total || tasks.length,
    });
  }

  const task =
    taskState.taskDetailMap[taskState.taskRefIndex[viewedTask.taskId] ?? viewedTask.taskId];
  if (task) return buildTaskDetailPrompt({ defaultAssigneeAgentId, task });
};

/**
 * Goal overview for the Goal page side conversation, from the graph snapshot
 * the page renders. Returns undefined outside a Goal page or before it loads.
 */
export const buildViewedGoalPrompt = (
  context: Pick<ConversationContext, 'viewedGoal'> | undefined,
): string | undefined => {
  const goalId = context?.viewedGoal?.goalId;
  if (!goalId) return;

  const snapshot = getGoalStoreState().goalGraphById[goalId];
  if (snapshot) return buildGoalOverviewPrompt(buildGoalOverviewContext(snapshot));
};

/**
 * Static instructions for a local hetero agent: its own system context, the
 * `/goal` instructions (it plans through `lh` in the same run, not a tool) and
 * the Tasks or Goal page it was asked from.
 */
export const withHeteroContext = (
  agentSystemContext: string | undefined,
  message: string,
  context: Pick<ConversationContext, 'defaultTaskAssigneeAgentId' | 'viewedGoal' | 'viewedTask'>,
): string | undefined => {
  const systemContext =
    [agentSystemContext?.trim(), buildViewedTaskPrompt(context), buildViewedGoalPrompt(context)]
      .filter(Boolean)
      .join('\n\n') || undefined;

  return withConversationGoalPrompt(systemContext, message);
};
