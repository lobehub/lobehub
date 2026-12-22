import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { GoalTraceModel } from '@/database/models/goalTrace';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { FileS3 } from '@/server/modules/S3';
import { operationTiming } from '@/server/services/agentLoop/operationTiming';
import { exportTrace } from '@/server/services/agentLoop/traceArchive/export';
import {
  legacyTraceId,
  legacyTraceOperation,
} from '@/server/services/agentLoop/traceArchive/legacyId';
import { byMessage } from '@/server/services/agentLoop/traceArchive/lookup';
import { publication, traceIndex, traceStep } from '@/server/services/agentLoop/traceArchive/read';
import { archiveSummaries } from '@/server/services/agentLoop/traceArchive/registry';
import { hostPhase } from '@/server/utils/loopHostObservation';

import {
  assertCanViewConversationTargets,
  assertCanViewTopicTargets,
} from './_helpers/conversationResourceGuard';

const guardCtx = (ctx: {
  serverDB: Parameters<typeof assertCanViewTopicTargets>[0]['db'];
  userId: string;
  workspaceId?: string | null;
}) => ({ db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId });

/**
 * Read-only access to the agent execution snapshots uploaded by
 * `S3SnapshotStore`. Exists so `lh trace` can inspect a production run with
 * nothing but a LobeHub login: the two things that previously had to be done
 * by hand — mapping a topic id to an operation id (a SQL query) and reaching
 * the bucket (a per-deployment `TRACING_BASE_URL` pointing at a public
 * domain) — both happen here, behind the caller's own ownership scope.
 */
const agentTraceProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      agentOperationModel: new AgentOperationModel(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
      goalTraceModel: new GoalTraceModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined),
    },
  });
});

const operationInput = z.object({ operationId: z.string().min(1).max(256) });
const traceInput = operationInput.extend({ version: z.number().int().positive().optional() });

const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });
const scopeOperation = (allowLegacyId = false) =>
  agentTraceProcedure.input(operationInput).use(async ({ ctx, input, next }) => {
    const canonical = allowLegacyId ? legacyTraceOperation(input.operationId) : undefined;
    const operation = await ctx.agentOperationModel.findOwnOperationById(
      canonical ?? input.operationId,
    );
    if (!operation || (canonical && !operation.metadata?.loop)) throw notFound();
    const authorize = async () => {
      if (operation.topicId) await assertCanViewTopicTargets(guardCtx(ctx), [operation.topicId]);
      else if (operation.agentId)
        await assertCanViewConversationTargets(guardCtx(ctx), [{ agentId: operation.agentId }]);
    };
    await authorize();
    const result = await next({
      ctx: { operation, legacyId: canonical ? input.operationId : undefined },
    });
    // Blob reads, streaming exports and signing can outlive a deletion or grant.
    // Never hold a database lock across those calls or re-read the entire op.
    if (result.ok) {
      if (ctx.workspaceId) await authorize();
      if (!(await ctx.agentOperationModel.stillReadable([operation]))) throw notFound();
    }
    return result;
  });
const scopedOperation = scopeOperation();

export const agentTraceRouter = router({
  getOperationTiming: scopedOperation
    .input(
      operationInput.extend({
        offset: z.number().int().nonnegative().max(1_000_000).default(0),
        limit: z.number().int().min(1).max(100).default(100),
      }),
    )
    .query(async ({ ctx, input }) => ({
      success: true as const,
      data: await hostPhase('trace.read_timing', () =>
        operationTiming(ctx.serverDB, ctx.operation, input),
      ),
    })),
  getTraceIndex: scopedOperation
    .input(
      traceInput.extend({
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => ({
      success: true as const,
      data: await hostPhase('trace.read_index', () => traceIndex(ctx.serverDB, input)),
    })),
  getTraceStep: scopedOperation
    .input(
      traceInput.extend({
        stepIndex: z.number().int().nonnegative(),
        compareTo: z.number().int().nonnegative().optional(),
      }),
    )
    .query(async ({ ctx, input }) => ({
      success: true as const,
      data: await hostPhase('trace.read_step', () => traceStep(ctx.serverDB, input)),
    })),
  operationsByMessage: agentTraceProcedure
    .input(
      z.object({
        messageId: z.string().min(1).max(256),
        topicId: z.string().optional(),
        cursor: z.string().min(1).max(256).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const scope = guardCtx(ctx);
      const page = await byMessage(scope, input.messageId, input.topicId, input.cursor);
      const rows = page.slice(0, 100);
      const topics = [...new Set(rows.flatMap((row) => (row.topicId ? [row.topicId] : [])))];
      if (topics.length) await assertCanViewTopicTargets(scope, topics);
      const agents = rows.flatMap((row) =>
        !row.topicId && row.agentId ? [{ agentId: row.agentId }] : [],
      );
      if (agents.length) await assertCanViewConversationTargets(scope, agents);
      if (
        ctx.workspaceId &&
        !(await ctx.agentOperationModel.stillReadable(
          rows.map(({ agentId, operationId, topicId }) => ({ agentId, id: operationId, topicId })),
        ))
      )
        throw notFound();
      return {
        success: true as const,
        data: rows,
        nextCursor: page.length > 100 ? rows.at(-1)?.operationId : undefined,
      };
    }),
  /**
   * Pre-signed GET for one operation's snapshot object.
   *
   * The snapshot itself is deliberately NOT returned through TRPC: it is a
   * zstd blob that decompresses 8-9x (see `S3SnapshotStore`), and pushing it
   * through superjson would serialize the whole thing twice on the server.
   * The client downloads and decompresses it directly instead.
   */
  getSnapshotUrl: scopeOperation(true).query(async ({ ctx }) => {
    try {
      const { operation } = ctx;
      let key = operation.id.startsWith('op_go_') ? null : operation.traceS3Key;
      if (operation.metadata?.loop) {
        const version = await publication(ctx.serverDB, { operationId: operation.id });
        if (
          ctx.legacyId &&
          ctx.legacyId !== legacyTraceId(ctx, operation, operation.topicId, version)
        )
          throw notFound();
        if (!version.covered || !['ready', 'recording'].includes(version.state)) {
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: 'Trace archive is not readable yet',
          });
        }
        key = await hostPhase('trace.export', () =>
          exportTrace(ctx.serverDB, operation, version.version),
        );
      }

      if (!key) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message:
            'No trace was recorded for this operation (trace_s3_key is empty). ' +
            'Snapshot upload may have been disabled when it ran.',
        });
      }

      // A direct link can outlive a permission change. Allow a short retry
      // window for existing clients. Streaming downloads can run past expiry.
      const url = await new FileS3().createPreSignedUrlForPreview(key, 60);

      return {
        data: {
          key,
          operationId: operation.id,
          url,
        },
        success: true as const,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[agentTrace:getSnapshotUrl]', error);
      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to sign the trace snapshot URL',
      });
    }
  }),

  /**
   * Pre-signed GET for one goal's trajectory object.
   *
   * A goal trajectory has no derivable key — unlike an operation snapshot,
   * whose id carries its agent and topic — so this is the only way to reach
   * one. Same reasoning as `getSnapshotUrl` for not returning the blob itself:
   * it is zstd and the client decompresses it directly.
   */
  getGoalTrajectoryUrl: agentTraceProcedure
    .input(z.object({ goalId: z.string() }))
    .query(async ({ input, ctx }) => {
      try {
        const trace = await ctx.goalTraceModel.findById(input.goalId);
        if (!trace) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message:
              'No trajectory was recorded for this goal. It may predate goal tracing, ' +
              'or trace upload was disabled when it ran.',
          });
        }

        if (!trace.traceS3Key) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'This goal has an observation row but no trajectory object to download.',
          });
        }

        return {
          data: {
            goalId: trace.goalId,
            key: trace.traceS3Key,
            url: await new FileS3().createPreSignedUrlForPreview(trace.traceS3Key),
          },
          success: true as const,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[agentTrace:getGoalTrajectoryUrl]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to sign the goal trajectory URL',
        });
      }
    }),

  /** Goals that recorded a trajectory, newest run first. */
  listGoalTraces: agentTraceProcedure
    .input(z.object({ limit: z.number().min(1).max(100).default(20) }))
    .query(async ({ input, ctx }) => {
      try {
        const traces = await ctx.goalTraceModel.list(input.limit);

        return {
          // The key is an internal storage detail; callers only need to know
          // whether there is an object to fetch.
          data: traces.map(({ traceS3Key, ...trace }) => ({
            ...trace,
            hasTrace: Boolean(traceS3Key),
          })),
          success: true as const,
        };
      } catch (error) {
        console.error('[agentTrace:listGoalTraces]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to list goal traces',
        });
      }
    }),

  /** Operations recorded for a topic, newest first. */
  listOperations: agentTraceProcedure
    .input(z.object({ limit: z.number().min(1).max(100).default(20), topicId: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanViewTopicTargets(guardCtx(ctx), [input.topicId]);
      try {
        const operations = await ctx.agentOperationModel.listByTopic(input.topicId, input.limit);
        const archived = await archiveSummaries(
          ctx.serverDB,
          operations.filter((op) => op.id.startsWith('op_go_')).map((op) => op.id),
        );

        if (
          archived.size &&
          !(await ctx.agentOperationModel.stillReadable(
            operations.map(({ agentId, id }) => ({ agentId, id, topicId: input.topicId })),
          ))
        )
          throw notFound();
        return {
          // The key itself is an internal storage detail; callers only need to
          // know whether there is a snapshot to fetch.
          data: operations.map(({ traceS3Key, ...operation }) => {
            const trace = archived.get(operation.id);
            if (!trace)
              return {
                ...operation,
                hasTrace: !operation.id.startsWith('op_go_') && Boolean(traceS3Key),
              };
            return {
              ...operation,
              archiveState: trace.state,
              legacyTraceId: trace.exported
                ? legacyTraceId(ctx, operation, input.topicId, trace)
                : undefined,
              coveredSteps: trace.covered,
              traceVersion: trace.version,
              hasTrace: trace.exported,
              stageSnapshot: trace.exported && trace.state === 'recording',
            };
          }),
          success: true as const,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[agentTrace:listOperations]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to list operations',
        });
      }
    }),
});
