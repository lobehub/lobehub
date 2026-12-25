import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { router } from '@/libs/trpc/lambda';
import { resolveTaskOrThrow } from '@/server/services/task/utils';
import { failStuckTasks } from '@/server/services/taskLifecycle/failStuckTasks';
import { TaskRunnerService } from '@/server/services/taskRunner';

import { idInput, taskProcedure, taskProcedureWrite } from './procedures';

/** Internal repair dispatch binds its durable operation pointer before a Task can execute. */
export const createTaskExecutionRouter = (
  onOperationCreated?: (operationId: string) => Promise<void>,
) =>
  router({
    run: taskProcedureWrite
      .input(
        idInput.merge(
          z.object({
            continueTopicId: z.string().optional(),
            deviceId: z.string().optional(),
            model: z.string().optional(),
            prompt: z.string().optional(),
            provider: z.string().optional(),
          }),
        ),
      )
      .mutation(async ({ input, ctx }) => {
        // Tool-calling models fill optional fields with "", which must not read as a choice.
        const model = input.model?.trim() || undefined;
        const provider = input.provider?.trim() || undefined;
        if (provider && !model) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'provider requires model: the Task model may not be served by that provider',
          });
        }

        try {
          const task = await resolveTaskOrThrow(ctx.taskModel, input.id);

          const runner = new TaskRunnerService(
            ctx.serverDB,
            ctx.userId,
            ctx.workspaceId ?? undefined,
          );
          // A repair dispatch waits for its operation, so it is refused rather than queued.
          const start = onOperationCreated ? 'runTask' : 'runOrQueueTask';
          return await runner[start]({
            continueTopicId: input.continueTopicId,
            deviceId: input.deviceId,
            extraPrompt: input.prompt,
            model,
            provider,
            taskId: task.id,
            ...(onOperationCreated ? { onOperationCreated } : {}),
          });
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          console.error('[task:run]', error);
          throw new TRPCError({
            cause: error,
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Failed to run task',
          });
        }
      }),
    heartbeat: taskProcedureWrite.input(idInput).mutation(async ({ input, ctx }) => {
      try {
        const model = ctx.taskModel;
        const task = await resolveTaskOrThrow(model, input.id);
        await model.updateHeartbeat(task.id);
        return {
          data: { id: task.id, identifier: task.identifier },
          message: 'Heartbeat updated',
          success: true,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[task:heartbeat]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to update heartbeat',
        });
      }
    }),
    watchdog: taskProcedureWrite.mutation(async ({ ctx }) => {
      try {
        const { checked, failed } = await failStuckTasks(ctx.serverDB, {
          userId: ctx.userId,
          workspaceId: ctx.workspaceId ?? undefined,
        });

        return {
          checked,
          failed,
          message:
            failed.length > 0
              ? `${failed.length} stuck tasks marked as failed`
              : 'No stuck tasks found',
          success: true,
        };
      } catch (error) {
        console.error('[task:watchdog]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Watchdog check failed',
        });
      }
    }),
    cancelQueuedRun: taskProcedureWrite.input(idInput).mutation(async ({ input, ctx }) => {
      const task = await resolveTaskOrThrow(ctx.taskModel, input.id);
      if (task.automationMode) {
        // A heartbeat's next tick is armed by the run that ends, so dropping the
        // waiting one would end the loop while it still reads as scheduled.
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Turn off the schedule to withdraw the waiting run of a recurring task.',
        });
      }
      return { canceled: await ctx.taskModel.cancelQueuedRun(task.id), success: true };
    }),
    cancelTopic: taskProcedureWrite
      .input(z.object({ topicId: z.string() }))
      .mutation(async ({ input, ctx }) => {
        try {
          await ctx.taskService.cancelTopic(input.topicId);
          return { message: 'Topic canceled', success: true };
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          console.error('[task:cancelTopic]', error);
          throw new TRPCError({
            cause: error,
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Failed to cancel topic',
          });
        }
      }),
    deleteTopic: taskProcedureWrite
      .input(z.object({ topicId: z.string() }))
      .mutation(async ({ input, ctx }) => {
        try {
          await ctx.taskService.deleteTopic(input.topicId);
          return { message: 'Topic deleted', success: true };
        } catch (error) {
          if (error instanceof TRPCError) throw error;
          console.error('[task:deleteTopic]', error);
          throw new TRPCError({
            cause: error,
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Failed to delete topic',
          });
        }
      }),
    previewSubtaskLayers: taskProcedure.input(idInput).query(async ({ input, ctx }) => {
      try {
        const plan = await ctx.taskService.previewSubtaskLayers(
          (await resolveTaskOrThrow(ctx.taskModel, input.id)).id,
        );
        return { data: plan, success: true };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[task:previewSubtaskLayers]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to plan subtask layers',
        });
      }
    }),
    runReadySubtasks: taskProcedureWrite.input(idInput).mutation(async ({ input, ctx }) => {
      try {
        const result = await ctx.taskService.runReadySubtasks(
          (await resolveTaskOrThrow(ctx.taskModel, input.id)).id,
        );
        return { data: result, success: result.failed.length === 0 };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[task:runReadySubtasks]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to run subtasks',
        });
      }
    }),
  });

export const executionRouter = createTaskExecutionRouter();
