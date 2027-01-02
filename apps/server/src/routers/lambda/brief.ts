import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { normalizeBriefActions, normalizeBriefDecisionMetadata } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { BriefModel } from '@/database/models/brief';
import { TaskModel } from '@/database/models/task';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AgentSignalSelfReviewBriefService } from '@/server/services/agentSignal/services/briefs/selfReview';
import { NIGHTLY_REVIEW_BRIEF_TRIGGER } from '@/server/services/agentSignal/services/selfIteration/review/brief';
import { BriefService } from '@/server/services/brief';
import {
  briefSurfaceMetadata,
  isNoChangeBrief,
  validateBriefSurface,
} from '@/server/services/brief/surface';
import { resolveTaskOrThrow } from '@/server/services/task/utils';
import { notifyUsers } from '@/server/services/user/notify';

import { applyGoalBriefAction } from './_helpers/goalBriefAction';

const briefProcedure = wsCompatProcedure.use(serverDatabase);

/**
 * Every brief mutation, gated on the writable-role permission.
 *
 * `workspace_viewer` is read-only by product decision, and a brief write is not
 * the inert per-user bookkeeping it looks like: `resolve`, `resolveManyAsRead`
 * and `delete` all clear the `hasUnresolvedUrgentByTask` predicate that parks a
 * task between automated runs (`taskLifecycle`, `heartbeatTick`,
 * `scheduleTick`). Dismissing a brief therefore lets the agent resume and spend
 * workspace budget — an action, not a read. `markRead` alone has no lifecycle
 * effect, but a read-only role gets no brief writes at all; one rule beats a
 * carve-out nobody will remember.
 *
 * `agent:update` is the permission every writable built-in role holds
 * (`:all` for Owner, `:owner` for Admin/Member) and Viewer does not. It is NOT
 * `task:update` — that is not an RBAC action at all and is rejected for every
 * role including Owner, which is what broke this router before (lobehub#17507).
 *
 * Every write also tells the user's open clients: `lh brief` and other devices
 * change briefs that a sidebar or Home already shows.
 */
const briefWriteProcedure = briefProcedure
  .use(withScopedPermission('agent:update'))
  .use(async (opts) => {
    const result = await opts.next();
    if (result.ok) await notifyUsers(REALTIME_USER_TOPICS.briefs, [opts.ctx.userId]);
    return result;
  });

const idInput = z.object({ id: z.string() });

const createSchema = z.object({
  actions: z.array(z.record(z.string(), z.unknown())).optional(),
  agentId: z.string().optional(),
  artifacts: z.array(z.string()).optional(),
  cronJobId: z.string().optional(),
  /** `metadata.decision`, cleaned by `normalizeBriefDecisionMetadata`; ignored on other types. */
  decision: z.record(z.string(), z.unknown()).optional(),
  /** A report with nothing new; ignored on other types. */
  noChange: z.boolean().optional(),
  priority: z.enum(['urgent', 'normal', 'info']).default('info'),
  summary: z.string().min(1),
  /** The brief's card: the A2UI messages of one surface, checked by `validateBriefSurface`. */
  surface: z.object({ operations: z.array(z.record(z.string(), z.unknown())).min(1) }).optional(),
  taskId: z.string().optional(),
  title: z.string().min(1),
  topicId: z.string().optional(),
  type: z.enum(['decision', 'result', 'insight', 'error']),
});

const listSchema = z.object({
  limit: z.number().min(1).max(100).default(50),
  offset: z.number().min(0).default(0),
  type: z.string().optional(),
});

export const briefRouter = router({
  create: briefWriteProcedure.input(createSchema).mutation(async ({ input, ctx }) => {
    try {
      const { artifacts, decision: details, noChange: unchanged, surface, ...rest } = input;
      const noChange = isNoChangeBrief(rest.type, unchanged);
      const card =
        surface && !noChange ? await validateBriefSurface(surface.operations) : undefined;
      if (card && !card.ok)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `The card cannot go on a brief:\n${card.errors.map((line) => `- ${line}`).join('\n')}`,
        });
      const actions = rest.actions && normalizeBriefActions(rest.actions);
      const decision =
        rest.type === 'decision'
          ? normalizeBriefDecisionMetadata(
              details,
              (actions ?? []).map(({ key }) => String(key)),
            )
          : undefined;
      const metadata = {
        ...(decision && { decision }),
        ...briefSurfaceMetadata(noChange, card?.surface),
      };
      // Legacy clients pass artifacts as a flat doc-id list; the storage shape
      // is the structured `BriefArtifacts` object. Adapt at the boundary.
      const createData: Parameters<BriefModel['create']>[0] = {
        ...rest,
        ...(actions && { actions }),
        artifacts: artifacts?.length
          ? { documents: artifacts.map((id) => ({ id, kind: null, title: null })) }
          : undefined,
        ...(Object.keys(metadata).length > 0 && { metadata }),
        ...(noChange && { priority: 'info' }),
      };

      // Resolve taskId if it's an identifier
      if (createData.taskId) {
        const taskModel = new TaskModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const task = await resolveTaskOrThrow(taskModel, createData.taskId);
        createData.taskId = task.id;
      }

      const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const brief = await model.create(createData);
      return { data: brief, message: 'Brief created', success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[brief:create]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to create brief',
      });
    }
  }),

  delete: briefWriteProcedure.input(idInput).mutation(async ({ input, ctx }) => {
    try {
      const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const deleted = await model.delete(input.id);
      if (!deleted) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });
      return { message: 'Brief deleted', success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[brief:delete]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to delete brief',
      });
    }
  }),

  find: briefProcedure.input(idInput).query(async ({ input, ctx }) => {
    try {
      const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const brief = await model.findById(input.id);
      if (!brief) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });
      return { data: brief, success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[brief:find]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to find brief',
      });
    }
  }),

  findByTaskId: briefProcedure
    .input(z.object({ taskId: z.string() }))
    .query(async ({ input, ctx }) => {
      try {
        const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const taskModel = new TaskModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const task = await resolveTaskOrThrow(taskModel, input.taskId);
        const items = await model.findByTaskId(task.id);
        return { data: items, success: true };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[brief:findByTaskId]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to find briefs',
        });
      }
    }),

  list: briefProcedure.input(listSchema).query(async ({ input, ctx }) => {
    try {
      const service = new BriefService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const result = await service.list(input);

      return { data: result.briefs, success: true, total: result.total };
    } catch (error) {
      console.error('[brief:list]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to list briefs',
      });
    }
  }),

  // Day-scoped news digest for the home inbox. The client computes the local
  // [startAt, endAt) day boundaries — the server has no per-user timezone on
  // this path, and absolute instants keep the query timezone-agnostic.
  // `excludeNoChange` is opt-in: the mobile app folds those reports itself.
  listNewsByDay: briefProcedure
    .input(
      z.object({
        endAt: z.coerce.date(),
        excludeNoChange: z.boolean().optional(),
        startAt: z.coerce.date(),
      }),
    )
    .query(async ({ input, ctx }) => {
      try {
        const service = new BriefService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const { data, hasEarlier } = await service.listNewsByDay(input);
        return { data, hasEarlier, success: true };
      } catch (error) {
        console.error('[brief:listNewsByDay]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to list news briefs',
        });
      }
    }),

  listUnresolved: briefProcedure.query(async ({ ctx }) => {
    try {
      const service = new BriefService(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const data = await service.listUnresolved();
      return { data, success: true };
    } catch (error) {
      console.error('[brief:listUnresolved]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to list unresolved briefs',
      });
    }
  }),

  markRead: briefWriteProcedure.input(idInput).mutation(async ({ input, ctx }) => {
    try {
      const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const brief = await model.markRead(input.id);
      if (!brief) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });
      return { data: brief, message: 'Brief marked as read', success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[brief:markRead]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to mark brief as read',
      });
    }
  }),

  resolve: briefWriteProcedure
    .input(
      idInput.merge(
        z.object({
          action: z.string().optional(),
          comment: z.string().optional(),
        }),
      ),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const currentBrief = await model.findById(input.id);
        if (!currentBrief) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });

        // A goal brief carries a question the goal owns: answering it here
        // answers the goal, and that write settles the brief.
        if (await applyGoalBriefAction(ctx, currentBrief, input.action, input.comment)) {
          const settled = await model.findById(input.id);
          if (!settled) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });
          return { data: settled, message: 'Brief resolved', success: true };
        }

        const resolveOptions = {
          action: input.action,
          comment: input.comment,
        };
        const wsId = ctx.workspaceId ?? undefined;
        const brief =
          currentBrief.trigger === NIGHTLY_REVIEW_BRIEF_TRIGGER
            ? await new AgentSignalSelfReviewBriefService(ctx.serverDB, ctx.userId, wsId).resolve(
                currentBrief,
                resolveOptions,
              )
            : await new BriefService(ctx.serverDB, ctx.userId, wsId).resolve(
                input.id,
                resolveOptions,
              );

        if (!brief) throw new TRPCError({ code: 'NOT_FOUND', message: 'Brief not found' });
        return { data: brief, message: 'Brief resolved', success: true };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[brief:resolve]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to resolve brief',
        });
      }
    }),

  // Bulk "mark all read" from the home inbox news section. Always resolves
  // with the neutral `read` action — never `approve` — so clearing a pile of
  // reports can't complete their tasks as a side effect.
  resolveManyAsRead: briefWriteProcedure
    .input(z.object({ ids: z.array(z.string()).min(1).max(100) }))
    .mutation(async ({ input, ctx }) => {
      try {
        const model = new BriefModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
        const resolvedIds = await model.resolveManyAsRead(input.ids);
        return { data: resolvedIds, success: true };
      } catch (error) {
        console.error('[brief:resolveManyAsRead]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to resolve briefs',
        });
      }
    }),
});
