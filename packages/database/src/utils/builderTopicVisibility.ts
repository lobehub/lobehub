import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import type { ChatTopicMetadata, TopicVisibility } from '@lobechat/types';
import { and, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';

import { agents, chatGroups, topics } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';

/**
 * Every member of a workspace shares its builtin builder agents, so a builder conversation about a
 * private agent or group would follow the builder's access and be readable by everyone. Such a
 * topic is stamped `private` instead: only the member who had the conversation may view it.
 *
 * The stamp is kept when the target is published later. What was said while it was private stays
 * with its author.
 */

/** A live virtual (group-owned) agent of a private group is as hidden as the group. */
const inPrivateGroup = (agentId: SQL) =>
  sql`EXISTS (SELECT 1 FROM "chat_groups_agents" "bt_link" JOIN "chat_groups" "bt_group" ON "bt_group"."id" = "bt_link"."chat_group_id" WHERE "bt_link"."agent_id" = ${agentId} AND "bt_group"."visibility" = 'private')`;

const isPrivateAgent = () =>
  or(
    eq(agents.visibility, 'private'),
    and(eq(agents.virtual, true), inPrivateGroup(sql`"agents"."id"`)),
  );

/**
 * The visibility a new topic is written with: `private` when it configures a private agent or
 * group of the workspace, otherwise `undefined`, so it follows its agent.
 */
export const resolveBuilderTopicVisibility = async (
  db: LobeChatDatabase | Transaction,
  metadata: ChatTopicMetadata | null | undefined,
  workspaceId: string | null | undefined,
): Promise<TopicVisibility | undefined> => {
  const { editingAgentId, editingGroupId } = metadata ?? {};
  if (!workspaceId || (!editingAgentId && !editingGroupId)) return undefined;

  if (editingAgentId) {
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(eq(agents.id, editingAgentId), eq(agents.workspaceId, workspaceId), isPrivateAgent()),
      )
      .limit(1);
    if (agent) return 'private';
  }
  if (editingGroupId) {
    const [group] = await db
      .select({ id: chatGroups.id })
      .from(chatGroups)
      .where(
        and(
          eq(chatGroups.id, editingGroupId),
          eq(chatGroups.workspaceId, workspaceId),
          eq(chatGroups.visibility, 'private'),
        ),
      )
      .limit(1);
    if (group) return 'private';
  }
  return undefined;
};

/** Builder topics that still follow the builder although their target is private. */
const unstampedPrivateBuilderTopic = (workspaceId?: string) =>
  and(
    workspaceId ? eq(topics.workspaceId, workspaceId) : isNotNull(topics.workspaceId),
    isNull(topics.visibility),
    sql`${topics.agentId} IN (SELECT "bt_builder"."id" FROM "agents" "bt_builder" WHERE ${
      workspaceId
        ? sql`"bt_builder"."workspace_id" = ${workspaceId}`
        : sql`"bt_builder"."workspace_id" IS NOT NULL`
    } AND "bt_builder"."slug" IN (${BUILTIN_AGENT_SLUGS.agentBuilder}, ${BUILTIN_AGENT_SLUGS.groupAgentBuilder}))`,
    or(
      sql`EXISTS (SELECT 1 FROM "agents" "bt_target" WHERE "bt_target"."id" = ${topics.metadata} ->> 'editingAgentId' AND "bt_target"."workspace_id" = ${topics.workspaceId} AND ("bt_target"."visibility" = 'private' OR ("bt_target"."virtual" = true AND ${inPrivateGroup(sql`"bt_target"."id"`)})))`,
      sql`EXISTS (SELECT 1 FROM "chat_groups" "bt_target_group" WHERE "bt_target_group"."id" = ${topics.metadata} ->> 'editingGroupId' AND "bt_target_group"."workspace_id" = ${topics.workspaceId} AND "bt_target_group"."visibility" = 'private')`,
    ),
  );

/** Ids of the topics {@link stampPrivateBuilderTopics} would change, for a dry run. */
export const listUnstampedPrivateBuilderTopics = async (
  db: LobeChatDatabase | Transaction,
): Promise<string[]> => {
  const rows = await db
    .select({ id: topics.id })
    .from(topics)
    .where(unstampedPrivateBuilderTopic())
    .orderBy(topics.id);
  return rows.map(({ id }) => id);
};

/**
 * Stamp the existing builder topics whose target is private: those of one workspace after an agent
 * or group in it turns private, or the given ids for the backfill. Safe to repeat. The topics keep
 * their `updatedAt`, so lists do not reorder.
 */
export const stampPrivateBuilderTopics = async (
  db: LobeChatDatabase | Transaction,
  {
    ids,
    workspaceId,
  }: { ids: string[]; workspaceId?: string } | { ids?: never; workspaceId: string },
): Promise<number> => {
  const rows = await db
    .update(topics)
    .set({ updatedAt: sql`${topics.updatedAt}`, visibility: 'private' })
    .where(
      and(ids ? inArray(topics.id, ids) : undefined, unstampedPrivateBuilderTopic(workspaceId)),
    )
    .returning({ id: topics.id });
  return rows.length;
};
