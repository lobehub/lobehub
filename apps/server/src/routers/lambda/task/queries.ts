import { TASK_CALENDAR_MAX_RUNS, type TaskListItem, type TaskParticipant } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { TaskLabelModel } from '@/database/models/taskLabel';
import { UserModel } from '@/database/models/user';
import { router } from '@/libs/trpc/lambda';
import { resolveTaskOrThrow } from '@/server/services/task/utils';

import { resolveRemainingScheduledRuns } from '../_helpers/remainingScheduledRuns';
import { groupListSchema, listSchema, resolveClosedAfter } from '../_helpers/taskListSchemas';
import { idInput, taskProcedure } from './procedures';

export const queriesRouter = router({
  detail: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const task = await resolveTaskOrThrow(ctx.taskModel, input.id);
      const detail = await ctx.taskService.getTaskDetail(task.id, task);
      if (!detail) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
      }

      return { data: detail, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:detail]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get task detail',
      });
    }
  }),
  find: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      return { data: task, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:find]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to find task',
      });
    }
  }),
  getDependencies: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      const deps = await model.getDependencies(task.id);
      const upstreams = await model.findByIds(deps.map((dep) => dep.dependsOnId));
      const byId = new Map(upstreams.map((upstream) => [upstream.id, upstream.identifier]));
      return {
        data: deps.map((dep) => ({ ...dep, dependsOnIdentifier: byId.get(dep.dependsOnId) })),
        success: true,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:getDependencies]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get dependencies',
      });
    }
  }),
  getPinnedDocuments: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      const docs = await model.getPinnedDocuments(task.id);
      return { data: docs, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:getPinnedDocuments]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get documents',
      });
    }
  }),
  getTopics: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      const results = await ctx.taskTopicModel.findWithDetails(task.id);
      return { data: results, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:getTopics]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get task topics',
      });
    }
  }),
  getSubtasks: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      const subtasks = await model.findSubtasks(task.id);
      return { data: subtasks, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:getSubtasks]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get subtasks',
      });
    }
  }),
  getTaskTree: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const task = await resolveTaskOrThrow(model, input.id);
      const tree = await model.getTaskTree(task.id);
      return { data: tree, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:getTaskTree]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get task tree',
      });
    }
  }),
  groupList: taskProcedure.input(groupListSchema).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const { completedWithin, parentIdentifier, scope, ...query } = input;
      if (query.groupBy === 'label') {
        const group = await new TaskLabelModel(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        ).findById(query.labelGroupId!);
        if (!group?.isGroup) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Label group not found' });
        }
      }
      const parentRef = query.parentTaskId !== undefined ? query.parentTaskId : parentIdentifier;
      const parentTaskId =
        typeof parentRef === 'string'
          ? (await resolveTaskOrThrow(model, parentRef)).id
          : query.parentTaskId;
      const groups = await model.groupList({
        ...query,
        parentTaskId,
        closedAfter: resolveClosedAfter(completedWithin),
        ...(scope === 'assigned' ? { assigneeUserId: ctx.userId } : {}),
        ...(scope === 'created' ? { createdByUserId: ctx.userId } : {}),
      });
      return { data: groups, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:groupList]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to fetch grouped tasks',
      });
    }
  }),
  list: taskProcedure.input(listSchema).query(async ({ input, ctx }) => {
    try {
      const model = ctx.taskModel;
      const { completedWithin, parentIdentifier, recentRuns, runsBetween, scope, ...query } = input;
      const parentRef = query.parentTaskId !== undefined ? query.parentTaskId : parentIdentifier;
      const parentTaskId =
        typeof parentRef === 'string'
          ? (await resolveTaskOrThrow(model, parentRef)).id
          : query.parentTaskId;

      const result = await model.list({
        ...query,
        closedAfter: resolveClosedAfter(completedWithin),
        ...(scope === 'assigned' ? { assigneeUserId: ctx.userId } : {}),
        ...(scope === 'created' ? { createdByUserId: ctx.userId } : {}),
        parentTaskId,
      });

      const assigneeIds = [
        ...new Set(result.tasks.map((t) => t.assigneeAgentId).filter((id): id is string => !!id)),
      ];
      const assigneeUserIds = [
        ...new Set(result.tasks.map((t) => t.assigneeUserId).filter((id): id is string => !!id)),
      ];
      const taskIds = result.tasks.map((t) => t.id);
      const [agents, users, runsByTaskId, awaitingHumanTaskIds, rangeRuns, remainingRuns] =
        await Promise.all([
          assigneeIds.length > 0 ? ctx.agentModel.getAgentAvatarsByIds(assigneeIds) : [],
          assigneeUserIds.length > 0
            ? UserModel.getDisplayInfoByIds(ctx.serverDB, assigneeUserIds)
            : [],
          recentRuns ? ctx.taskTopicModel.findRecentRunsByTaskIds(taskIds, recentRuns) : undefined,
          // Same rule the schedule and heartbeat ticks skip on: an urgent brief
          // that is not an error is a question only the user can answer. The
          // calendar needs it too: a held schedule plans no future runs.
          recentRuns || runsBetween
            ? ctx.briefModel.findTaskIdsWithUnresolvedUrgent(taskIds, { excludeTypes: ['error'] })
            : undefined,
          runsBetween
            ? ctx.taskTopicModel.findRunsInRange(taskIds, {
                ...runsBetween,
                limit: TASK_CALENDAR_MAX_RUNS,
              })
            : undefined,
          // The calendar must not plan slots a spent quota will never run.
          runsBetween ? resolveRemainingScheduledRuns(ctx.taskTopicModel, result.tasks) : undefined,
        ]);
      const agentMap = new Map(agents.map((a) => [a.id, a]));
      const userMap = new Map(users.map((u) => [u.id, u]));

      const data: TaskListItem[] = result.tasks.map((task) => {
        const participants: TaskParticipant[] = [];
        if (task.assigneeAgentId) {
          const agent = agentMap.get(task.assigneeAgentId);
          if (agent) {
            participants.push({
              avatar: agent.avatar,
              backgroundColor: agent.backgroundColor,
              id: agent.id,
              title: agent.title ?? '',
              type: 'agent',
            });
          }
        }
        if (task.assigneeUserId) {
          const user = userMap.get(task.assigneeUserId);
          if (user) {
            participants.push({
              avatar: user.avatar,
              backgroundColor: null,
              id: user.id,
              title: user.fullName ?? user.username ?? '',
              type: 'user',
            });
          }
        }
        const item: TaskListItem = { ...task, participants };
        if (awaitingHumanTaskIds) item.awaitingHuman = awaitingHumanTaskIds.has(task.id);
        if (rangeRuns) item.rangeRuns = rangeRuns.runsByTaskId.get(task.id) ?? [];
        const remaining = remainingRuns?.get(task.id);
        if (remaining !== undefined) item.remainingScheduledRuns = remaining;
        if (runsByTaskId) item.recentRuns = runsByTaskId.get(task.id) ?? [];
        return item;
      });

      return {
        data,
        // Only with `runsBetween`: the run cap cut the window, so later runs are missing.
        ...(rangeRuns && { rangeRunsTruncated: rangeRuns.truncated }),
        success: true,
        total: result.total,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:list]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to list tasks',
      });
    }
  }),
  usage: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const task = await resolveTaskOrThrow(ctx.taskModel, input.id);
      const usage = await ctx.taskTopicModel.sumRunCostByTaskIds([task.id]);

      return {
        data: { ...usage, taskId: task.id, taskIdentifier: task.identifier },
        success: true,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[task:usage]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to get task usage',
      });
    }
  }),
});
