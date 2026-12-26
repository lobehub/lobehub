import { isManagedCredentialEnvName } from '@lobechat/local-file-shell/managed-credential-env';
import {
  MAX_TASK_CREDENTIAL_KEYS,
  type TaskCredentialAllowanceView,
  type TaskItem,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { BriefModel } from '@/database/models/brief';
import type { TaskModel } from '@/database/models/task';
import { router } from '@/libs/trpc/lambda';
import { resolveTaskOrThrow } from '@/server/services/task/utils';
import {
  hashTaskContent,
  taskCredentialAllowanceStatus,
  taskCredentialOwnerId,
  type TaskPromptContext,
} from '@/server/services/taskRunner/credentialAllowance';

import { isPersonSession } from '../_helpers/personSession';
import { idInput, taskProcedure, taskProcedureWrite } from './procedures';

const keysInput = z
  .array(z.string().min(1).max(128).refine(isManagedCredentialEnvName, 'Not a credential name'))
  .max(MAX_TASK_CREDENTIAL_KEYS);

/** The same reads a run's prompt is built from. */
const readPromptContext = async (
  ctx: { briefModel: BriefModel; taskModel: TaskModel },
  task: TaskItem,
): Promise<TaskPromptContext> => {
  const [briefs, comments, parent] = await Promise.all([
    ctx.briefModel.findByTaskId(task.id),
    ctx.taskModel.getComments(task.id),
    task.parentTaskId ? ctx.taskModel.findById(task.parentTaskId) : null,
  ]);
  return { briefs, comments, parent };
};

export const credentialRouter = router({
  /** The keys allowed on a Task, whether they reach its runs as it is now, and who may change them. */
  getCredentialAllowance: taskProcedure
    .input(idInput)
    .query(async ({ ctx, input }): Promise<TaskCredentialAllowanceView> => {
      const task = await resolveTaskOrThrow(ctx.taskModel, input.id);
      const canEdit = taskCredentialOwnerId(task) === ctx.userId;
      const allowance = task.credentialAllowance;
      if (!allowance?.keys?.length) return { canEdit, keys: [] };
      return {
        allowedAt: allowance.allowedAt,
        canEdit,
        keys: allowance.keys,
        status: taskCredentialAllowanceStatus(task, await readPromptContext(ctx, task)),
      };
    }),

  /**
   * Allow saved credentials for the Task's own scheduled and heartbeat runs, from the caller's
   * vault, or clear them with an empty list. Only the Task's responsible person (its assigned
   * member, or in a personal space its creator), in their own LobeHub session: never an API key, a
   * run's token or the `lh` login an Agent's shell can reach, so an Agent can never allow itself
   * keys. The allowance is bound to what the Task says, its Agent and its responsible person now.
   */
  setCredentialAllowance: taskProcedureWrite
    .input(idInput.merge(z.object({ keys: keysInput })))
    .mutation(async ({ ctx, input }) => {
      if (!isPersonSession(ctx))
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: "Only the Task's responsible person can allow credentials on it, in LobeHub",
        });
      const task = await resolveTaskOrThrow(ctx.taskModel, input.id);
      if (taskCredentialOwnerId(task) !== ctx.userId)
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: "Only the Task's responsible person can allow credentials on it",
        });

      const keys = [...new Set(input.keys)];
      if (keys.length === 0) {
        await ctx.taskModel.setCredentialAllowance(task.id, null);
        return { keys: [], success: true };
      }
      if (!task.assigneeAgentId)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Assign an Agent to this Task before allowing credentials on it',
        });

      const updated = await ctx.taskModel.setCredentialAllowance(task.id, {
        agentId: task.assigneeAgentId,
        allowedAt: new Date().toISOString(),
        allowedBy: ctx.userId,
        contentHash: hashTaskContent(task, await readPromptContext(ctx, task)),
        keys,
      });
      if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: 'Task not found' });
      return { keys, success: true };
    }),
});
