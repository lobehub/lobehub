import {
  chatTopicCreateMetadataSchema,
  chatTopicMetadataUpdateSchema,
  chatTopicStatusSchema,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { getSandboxStorageAccess } from '@/business/server/sandboxStorageAccess';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import type { TopicModel } from '@/database/models/topic';
import { TopicRepository } from '@/database/repositories/topic';
import { router } from '@/libs/trpc/lambda';
import {
  HarnessChangeError,
  readTopicHarness,
  switchTopicHarness,
} from '@/server/services/goAgentRuntime/harness';
import { GoalTopicHandoffService } from '@/server/services/goal/topicHandoff';
import { TopicArchiveService } from '@/server/services/topicArchive';

import { assertWorkspaceRowManageable } from '../_helpers/assertWorkspaceRowManageable';
import {
  assertCanUseConversationTargets,
  assertCanUseTopicTargets,
} from '../_helpers/conversationResourceGuard';
import { isOperationOwnedByAnotherUser } from '../_helpers/operationReadGuard';
import { resolveContext } from '../_helpers/resolveContext';
import { assertCreatorTopicTargets } from '../_helpers/shareVisitorTargetGuard';
import { guardCtx, topicProcedure } from './procedures';

/** An engine is looked up by the id of its topic alone, and the guards pass an id they cannot see. */
const assertOwnTopic = async (topicModel: TopicModel, id: string) => {
  if (!(await topicModel.findOwnTopicById(id))) throw new HarnessChangeError('not_found');
};

export const updateRouter = router({
  /** The engine of a topic now and for its next round, and whether that round has to wait. */
  getTopicHarness: topicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);
      await assertOwnTopic(ctx.topicModel, input.id);
      return readTopicHarness(ctx.serverDB, input.id);
    }),
  /** Switch a topic between the two engines, from its next round on. */
  switchTopicHarness: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(z.object({ engine: z.enum(['legacy', 'go-v1']), id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);
      await assertOwnTopic(ctx.topicModel, input.id);
      return switchTopicHarness(ctx.serverDB, {
        actor: { by: ctx.userId, source: 'user' },
        engine: input.engine,
        topicId: input.id,
      });
    }),
  updateTopic: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(
      z.object({
        id: z.string(),
        /** The run writing this status; the write is dropped once that run settled the topic. */
        runOperationId: z.string().optional(),
        value: z.object({
          agentId: z.string().optional(),
          completedAt: z.date().nullish(),
          favorite: z.boolean().optional(),
          historySummary: z.string().optional(),
          messages: z.array(z.string()).optional(),
          // The topic's pinned model (top-level columns) — written when the user
          // switches model while the topic is active (see updateTopicModel).
          // Nullish to match `Partial<ChatTopic>` whose model/provider are `string | null`.
          model: z.string().nullish(),
          provider: z.string().nullish(),
          sessionId: z.string().optional(),
          status: chatTopicStatusSchema.nullish(),
          title: z.string().optional(),
        }),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Intentionally no creator/owner gate: shared topics are co-editable by
      // members (title/status/metadata); only delete/transfer is creator-scoped.
      // Co-editing still requires `use`-level General access on the agent —
      // view-only members are read-only.
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);
      // Every archive goes through `TopicArchiveService`, which sets off what
      // archiving a topic does (cleanup of the worktree the app created).
      const archive = new TopicArchiveService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      const { agentId, sessionId, ...restValue } = input.value;
      const options = { runOperationId: input.runOperationId };
      if (!agentId && !sessionId) return archive.updateTopic(input.id, restValue, options);
      const resolved = await resolveContext(
        { agentId, sessionId },
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      await assertCanUseConversationTargets(guardCtx(ctx), [resolved]);
      return archive.updateTopic(
        input.id,
        { ...restValue, agentId: resolved.agentId, sessionId: resolved.sessionId },
        options,
      );
    }),
  /**
   * Clear the unread mark only while the topic is still unread — see
   * `TopicModel.markRead`. Returns the cleared row, or `null` when the status
   * had already moved on. Same co-editing rules as `updateTopic`.
   */
  markTopicRead: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);
      const [cleared] = await ctx.topicModel.markRead(input.id);
      return cleared ?? null;
    }),
  /**
   * Switch the topic's pinned model and its effort pin atomically — see
   * `TopicModel.updateModelPin`. Same co-editing rules as `updateTopic`.
   */
  updateTopicModel: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(
      z.object({
        id: z.string(),
        metadata: chatTopicCreateMetadataSchema.optional(),
        model: z.string(),
        provider: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);

      const { id, ...value } = input;
      return ctx.topicModel.updateModelPin(id, value);
    }),
  updateTopicMetadata: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(
      z.object({
        id: z.string(),
        metadata: chatTopicMetadataUpdateSchema,
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Intentionally no creator/owner gate: metadata follows the same
      // co-editable path as updateTopic (chat/tool flows write fields like
      // runningOperation on shared topics); only delete/transfer is gated.
      // Co-editing still requires `use`-level General access on the agent.
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);

      const { sandboxDrive, sandboxInstanceId, sandboxWorkingDirectory } = input.metadata;
      if (
        (sandboxDrive || sandboxInstanceId || sandboxWorkingDirectory != null) &&
        getSandboxStorageAccess('', ctx.userId)
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'New sandbox drive bindings are closed',
        });
      }
      // How clients switched a topic before they could switch it back. The model leaves the engine
      // alone: it changes in one place, which records who did it.
      const { harness, ...metadata } = input.metadata;
      if (harness) {
        await assertOwnTopic(ctx.topicModel, input.id);
        await switchTopicHarness(ctx.serverDB, {
          actor: { by: ctx.userId, source: 'user' },
          engine: harness,
          topicId: input.id,
        });
      }
      return ctx.topicModel.updateMetadata(input.id, metadata);
    }),
  batchMoveTopics: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(
      z.object({
        targetAgentId: z.string(),
        topicIds: z.array(z.string()),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const rows = await ctx.topicModel.findOwnersByIds(input.topicIds);
      // Admins may re-home teammates' topics (e.g. consolidating a team's
      // topics under one agent); everything else stays creator/owner-only.
      for (const userId of new Set(rows.map((row) => row.userId))) {
        assertWorkspaceRowManageable(ctx, userId, 'topic', { allowAdmin: true });
      }
      // Moving needs `use` on both the source conversations and the target agent.
      await assertCanUseTopicTargets(guardCtx(ctx), input.topicIds);
      await assertCanUseConversationTargets(guardCtx(ctx), [{ agentId: input.targetAgentId }]);
      // Moving a visitor topic re-parents it off the share and strands the
      // visitor outside the senderId scope the share depends on — see
      // `assertCreatorTopicTargets` for why this guard sits at the RPC
      // boundary rather than in the model defaults.
      await assertCreatorTopicTargets(guardCtx(ctx), input.topicIds);
      // A goal supervised from a moved topic follows it to the target agent;
      // left on the previous agent it would keep dispatching there. The move
      // and every handoff commit together, so a failed handoff never leaves a
      // topic moved without its goal. Moving first locks the topic rows, and
      // the goals bound to them are locked and checked after it.
      const workspaceId = ctx.workspaceId ?? undefined;
      return ctx.serverDB.transaction(async (tx) => {
        await new TopicRepository(tx, ctx.userId, workspaceId).batchMoveToAgent(
          input.topicIds,
          input.targetAgentId,
        );
        const goalHandoff = new GoalTopicHandoffService(tx, ctx.userId, workspaceId);
        const goals = await goalHandoff.lockFollowing(input.topicIds, input.targetAgentId);
        for (const goal of goals)
          assertWorkspaceRowManageable(ctx, goal.userId, 'goal', { allowAdmin: true });
        return { movedGoalIds: await goalHandoff.handOver(goals, input.targetAgentId) };
      });
    }),
  cancelRateLimitContinuation: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);
      const result = await ctx.topicModel.cancelRateLimitContinuation(input.id);
      if (result.status === 'busy')
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'The source continuation has already been claimed or started.',
        });
      if (result.status === 'unchanged') return null;
      return { metadata: result.metadata };
    }),
  settleRunningOperation: topicProcedure
    .use(withScopedPermission('topic:update'))
    .input(
      z.object({
        id: z.string(),
        operationId: z.string(),
        status: chatTopicStatusSchema.optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await assertCanUseTopicTargets(guardCtx(ctx), [input.id]);
      // Same visitor guard as `batchMoveTopics`/`cloneTopic` above.
      await assertCreatorTopicTargets(guardCtx(ctx), [input.id]);

      // Only the member who started the run may report its end. A teammate's
      // tab watching the same workspace topic has no stream to learn the end
      // from (the gateway refuses it), so any terminal it reports is a guess;
      // the in-flight check below does not cover `idle` / `waiting_for_human`,
      // where such a guess would drop a live run's marker.
      if (
        await isOperationOwnedByAnotherUser({
          db: ctx.serverDB,
          operationId: input.operationId,
          userId: ctx.userId,
        })
      ) {
        return { activeOperationId: input.operationId, status: 'not_owner' as const };
      }

      // Client-reported end: never clear the marker of a run the server is still
      // driving (an early / mirrored terminal event would otherwise drop the
      // supervisor's topic reservation mid group turn).
      return ctx.topicModel.settleRunningOperation(input.id, input.operationId, input.status, {
        rejectInFlightOperation: true,
      });
    }),
});
