import type { ChatTopicMetadata } from '@lobechat/types';
import { runTimedSinkStage as runTimedStage } from '@lobechat/utils';
import { and, eq, sql } from 'drizzle-orm';

import { agents, topics } from '../../schemas';
import {
  bindsToGo,
  lacksGo,
  newTopicRollout,
  servesGo,
  takesPartInRollout,
} from '../../utils/agentEngine';
import { resolveBuilderTopicVisibility } from '../../utils/builderTopicVisibility';
import { joinTopicAgentsToProjects } from '../../utils/projectTopicAgents';
import { withoutBranch } from '../../utils/turnBranch';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import type { TopicModelContext } from './context';
import { withOwnedWorktreeClaim } from './ownedWorktree';
import type { CreateTopicParams, ModelTimingContext } from './types';
import { withCurrentReasoningPin } from './update';

/** Read the visible Agent's default in the INSERT snapshot. Every caller gets
 * one binding per new topic, including mixed-agent batches, without another
 * round trip. A missing default leaves legacy metadata (including NULL) alone.
 * Only server-owned topic fields may be supplied as the seed.
 *
 * Without `followAgentEngine` the topic stays on the previous engine: a topic is only
 * bound to the Go engine by a caller that can run it there. */
export function newTopicMetadata(
  scope: Pick<TopicModelContext, 'userId' | 'workspaceId'>,
  {
    agentId,
    followAgentEngine,
    groupId,
    id,
  }: Pick<CreateTopicParams, 'agentId' | 'followAgentEngine' | 'groupId'> & { id: string },
  metadata?: ChatTopicMetadata,
) {
  if (lacksGo() && metadata?.harness) {
    const { harness: _harness, harnessUpgrade, ...rest } = metadata;
    // Without the engine nobody brought it anywhere.
    return harnessUpgrade?.source === 'rollout' || !harnessUpgrade
      ? rest
      : { ...rest, harnessUpgrade };
  }
  if (!agentId || !servesGo() || metadata?.harness === 'go-v1') return metadata;
  // A group is run by its supervisor, which only the previous engine has.
  if (!followAgentEngine || groupId) return metadata;
  const rollout = newTopicRollout(followAgentEngine, id);
  const binding = sql<ChatTopicMetadata | null>`(
    select ${
      rollout
        ? sql`case when ${bindsToGo} then '{"harness":"go-v1"}'::jsonb else ${JSON.stringify(rollout)}::jsonb end`
        : sql`'{"harness":"go-v1"}'::jsonb`
    } from ${agents}
    where ${and(eq(agents.id, agentId), buildWorkspaceWhere(scope, agents))}
      and ${rollout ? sql`(${bindsToGo} or ${takesPartInRollout})` : bindsToGo}
  )`;
  return metadata
    ? sql<ChatTopicMetadata>`${JSON.stringify(metadata)}::jsonb || coalesce(${binding}, '{}'::jsonb)`
    : binding;
}

/**
 * Inserts one topic row. Re-parenting existing messages onto the new topic is
 * a cross-aggregate write owned by `TopicRepository.create`, which composes
 * this insert inside its transaction.
 */
export const create = async (
  ctx: TopicModelContext,
  topicParams: Omit<CreateTopicParams, 'messages'>,
  id: string = ctx.genId(),
  timing?: ModelTimingContext,
) => {
  // The type rejects a literal `messages` key; this also catches a widened
  // `CreateTopicParams` value so a missed caller fails instead of silently
  // dropping the re-parenting.
  const { followAgentEngine, messages: messageIds, ...params } = topicParams as CreateTopicParams;
  if (messageIds && messageIds.length > 0) {
    throw new Error(
      'TopicModel.create does not re-parent messages; use TopicRepository.create instead',
    );
  }

  const metadata =
    params.metadata &&
    withOwnedWorktreeClaim(withCurrentReasoningPin(withoutBranch(params.metadata), params));
  const visibility = await resolveBuilderTopicVisibility(ctx.db, params.metadata, ctx.workspaceId);

  const insertData = buildWorkspacePayload(
    { userId: ctx.userId, workspaceId: ctx.workspaceId },
    {
      ...params,
      metadata: newTopicMetadata(ctx, { ...params, followAgentEngine, id }, metadata),
      agentId: params.agentId || null,
      groupId: params.groupId || null,
      id,
      sessionId: params.sessionId || null,
      ...(visibility && { visibility }),
    },
  );

  const [topic] = await runTimedStage(
    timing,
    'db.topic.create.topics.insert',
    () => ctx.db.insert(topics).values(insertData).returning(),
    {
      hasAgentId: !!params.agentId,
      hasGroupId: !!params.groupId,
      hasSessionId: !!params.sessionId,
    },
  );

  if (topic?.projectId && topic.agentId)
    await joinTopicAgentsToProjects(ctx.db, { topicIds: [topic.id] });

  return topic;
};

/**
 * Batch-inserts topic rows, preserving input order in the returned rows.
 * Re-parenting messages onto them is owned by `TopicRepository.batchCreate`.
 */
export const batchInsert = async (
  ctx: TopicModelContext,
  topicParams: (Omit<CreateTopicParams, 'messages'> & { id?: string })[],
) =>
  ctx.db
    .insert(topics)
    .values(
      topicParams.map((params) => {
        const id = params.id || ctx.genId();
        return buildWorkspacePayload(
          { userId: ctx.userId, workspaceId: ctx.workspaceId },
          {
            agentId: params.agentId || null,
            favorite: params.favorite,
            groupId: params.sessionId ? null : params.groupId,
            id,
            metadata: newTopicMetadata(ctx, { ...params, id }),
            sessionId: params.groupId ? null : params.sessionId,
            title: params.title,
            trigger: params.trigger,
          },
        );
      }),
    )
    .returning();
